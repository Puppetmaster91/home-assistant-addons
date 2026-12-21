// Automatisk backup: databasen (online-kopi), uploads, medarbejderdokumenter og hjemmesidens billeder pakkes i én .tar.gz
// health() siger, om backuppen er for gammel eller fejler (banner, mail og webhook), og test() prøver en gendannelse
// i en midlertidig mappe uden at røre de rigtige data.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { Worker } = require('worker_threads');
const { db, DATA_DIR, getSettings, setSetting } = require('./db');

const DIR = path.join(DATA_DIR, 'backups');
fs.mkdirSync(DIR, { recursive: true });
const DEF = { backup_enabled: '1', backup_time: '03:00', backup_keep: '14', backup_copy_dir: '',
  backup_warn: '1', backup_max_hours: '36', backup_test_auto: '1', backup_since: new Date().toISOString() }; // backup_since: alderen regnes herfra, til den første backup er taget
for (const [k, v] of Object.entries(DEF)) db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES (?,?)').run(k, v);

const FOLDERS = ['uploads', 'user-docs', 'site'];
const NAME = /^msp-portal-\d{4}-\d{2}-\d{2}-\d{4}\.tar\.gz$/;
let running = null;
const local = () => new Date().toLocaleString('sv-SE', { timeZone: process.env.TZ || 'Europe/Copenhagen' });
const stamp = () => { const n = local(); return n.slice(0, 10) + '-' + n.slice(11, 13) + n.slice(14, 16); };
const tar = (args, cwd) => new Promise((ok, bad) => execFile('tar', args, { cwd, maxBuffer: 256 << 20 }, (e, so, se) => (e ? bad(new Error(se || e.message)) : ok(so))));
const parse = (k) => { try { return JSON.parse(getSettings()[k] || 'null'); } catch { return null; } };

function list() {
  return fs.readdirSync(DIR).filter((f) => NAME.test(f)).sort().reverse().map((f) => { const st = fs.statSync(path.join(DIR, f)); return { file: f, size: st.size, at: st.mtime }; });
}
async function run(reason = 'manuel') {
  if (running) return running;
  running = (async () => {
    const s = getSettings(), name = `msp-portal-${stamp()}.tar.gz`, tmp = path.join(DIR, '.tmp-' + process.pid);
    fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp);
    try {
      await db.backup(path.join(tmp, 'portal.db')); // konsistent kopi, mens portalen kører
      fs.writeFileSync(path.join(tmp, 'LAES-MIG.txt'), `Backup af MSP-portalen ${new Date().toISOString()} (${reason}).\nGendan: stop add-on'et, pak filen ud i /data (portal.db og mapperne), og start igen.\nFilen indeholder integrationsnøgler og persondata. Opbevar den sikkert.\n`);
      const have = FOLDERS.filter((f) => fs.existsSync(path.join(DATA_DIR, f)));
      await tar(['-czf', path.join(DIR, name), '-C', tmp, 'portal.db', 'LAES-MIG.txt', ...have.flatMap((f) => ['-C', DATA_DIR, f])], DATA_DIR);
      // Kopi til en anden mappe, fx /share på Home Assistant eller et netværksdrev
      let copied = null;
      const dest = String(s.backup_copy_dir || '').trim();
      if (dest) {
        try { fs.mkdirSync(dest, { recursive: true }); fs.copyFileSync(path.join(DIR, name), path.join(dest, name)); copied = dest; prune(dest, s); } catch (e) { copied = 'fejl: ' + e.message; }
      }
      prune(DIR, s);
      const res = { file: name, size: fs.statSync(path.join(DIR, name)).size, copied };
      db.prepare("INSERT INTO settings(key,value) VALUES ('backup_last',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify({ ...res, at: new Date().toISOString(), ok: true }));
      return res;
    } catch (e) {
      db.prepare("INSERT INTO settings(key,value) VALUES ('backup_last',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(JSON.stringify({ at: new Date().toISOString(), ok: false, error: e.message }));
      throw e;
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); running = null; }
  })();
  return running;
}
// Behold de nyeste N backups
function prune(dir, s) {
  const keep = Math.max(1, Number(s.backup_keep) || 14);
  fs.readdirSync(dir).filter((f) => NAME.test(f)).sort().reverse().slice(keep).forEach((f) => fs.rmSync(path.join(dir, f), { force: true }));
}
const last = () => parse('backup_last');
const lastTest = () => parse('backup_test');

// ---------- Er backuppen i orden? ----------
const maxHours = (s = getSettings()) => Math.min(720, Math.max(1, Number(s.backup_max_hours) || 36));
function health() {
  const s = getSettings(), l = last(), t = lastTest(), max = maxHours(s);
  const file = fs.readdirSync(DIR).filter((f) => NAME.test(f)).sort().pop() || null;
  const at = file ? fs.statSync(path.join(DIR, file)).mtime : null;
  const hours = Math.max(0, Math.floor((Date.now() - (at || new Date(s.backup_since))) / 3600e3));
  const problems = []; // [kode, tekst]
  if (hours >= max) problems.push(['old', at ? `Seneste backup er ${hours} timer gammel (grænsen er ${max} timer).` : 'Der er aldrig taget en backup.']);
  if (l && !l.ok) problems.push(['failed', `Seneste forsøg på backup fejlede: ${l.error}`]);
  if (l?.ok && String(l.copied || '').startsWith('fejl')) problems.push(['copy', `Kopien til den anden mappe fejlede: ${l.copied.slice(6)}`]);
  if (t && !t.ok) problems.push(['test', `Seneste test af gendannelse fejlede: ${t.error}`]);
  return { file, at, hours, max, problems, warn: s.backup_warn !== '0', state: problems.length ? 'bad' : at ? 'ok' : 'none' };
}

// ---------- Test af gendannelse ----------
// Læser hele arkivet, pakker databasen ud i en midlertidig mappe, åbner og kontrollerer den (backupcheck.js i egen tråd)
// og ser efter, at de filer, databasen henviser til, er med.
let testing = null;
const inspect = (file) => new Promise((ok, bad) => {
  const w = new Worker(path.join(__dirname, 'backupcheck.js'), { workerData: { file } });
  w.once('message', (m) => (m.error ? bad(new Error(m.error)) : ok(m))); w.once('error', bad); w.once('exit', (c) => bad(new Error('Kontrollen stoppede (' + c + ').')));
});
async function test(name, by = 'automatisk') {
  if (testing) return testing;
  testing = (async () => {
    const tmp = path.join(DIR, '.test-' + process.pid), started = Date.now();
    const done = (r) => { const res = { file: name, by, at: new Date().toISOString(), sec: Math.round((Date.now() - started) / 100) / 10, ...r }; setSetting('backup_test', JSON.stringify(res)); return res; };
    try {
      const src = path.join(DIR, name);
      if (!NAME.test(name) || !fs.existsSync(src)) throw new Error('Backuppen findes ikke længere.');
      fs.rmSync(tmp, { recursive: true, force: true }); fs.mkdirSync(tmp);
      const inside = new Set((await tar(['-tzf', src], DIR).catch(() => { throw new Error('Arkivet er beskadiget og kan ikke læses.'); })).split('\n').map((x) => x.replace(/^\.\//, '')).filter((x) => x && !x.endsWith('/')));
      if (!inside.has('portal.db')) throw new Error('Databasen mangler i backuppen.');
      await tar(['-xzf', src, '-C', tmp, 'portal.db'], DIR);
      const r = await inspect(path.join(tmp, 'portal.db'));
      // En fil, der også mangler i portalen, er ikke backuppens fejl
      const missing = r.files.filter((f) => !inside.has(f) && fs.existsSync(path.join(DATA_DIR, f)));
      if (missing.length) throw new Error(`${missing.length} filer mangler i backuppen, fx ${missing[0]}.`);
      return done({ ok: true, counts: r.counts, files: inside.size - 1 - (inside.has('LAES-MIG.txt') ? 1 : 0) });
    } catch (e) { return done({ ok: false, error: String(e.message).trim().slice(0, 300) }); }
    finally { fs.rmSync(tmp, { recursive: true, force: true }); testing = null; }
  })();
  return testing;
}

// Mail til dem med rettigheden Indstillinger og webhook: når et nyt problem opstår, og derefter én gang i døgnet
async function warn(h) {
  const s = getSettings(), was = parse('backup_warned');
  if (!h.warn || !h.problems.length) { if (was) setSetting('backup_warned', ''); return; }
  const codes = h.problems.map((p) => p[0]).join(',');
  if (was && was.codes === codes && Date.now() - was.at < 24 * 3600e3) return;
  setSetting('backup_warned', JSON.stringify({ codes, at: Date.now() }));
  const text = h.problems.map((p) => p[1]).join('\n'), url = require('./config').cfg('alert_webhook_url');
  if (url) { const line = `Backup af portalen: ${text}`; fetch(url, { method: 'POST', signal: AbortSignal.timeout(10000), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: line, content: line }) }).catch(() => {}); }
  const mail = require('./mail'), U = require('./users');
  if (!mail.on()) return;
  const base = String(s.public_url || process.env.PUBLIC_URL || '').replace(/\/$/, '');
  await mail.send({ to: require('./rbac').usersWith({ perm: 'settings' }).filter((u) => U.canLogin(u)).map((u) => u.email), subject: 'Backup af portalen kræver opmærksomhed',
    text: `${text}\n\nTag en backup, og test den under Indstillinger → Sikkerhed og backup${base ? `:\n${base}/settings#backup` : '.'}\n\n--\n${s.company_name || ''}` });
}

// Kaldes hvert minut: tag dagens backup på det valgte klokkeslæt, test den nyeste én gang om ugen, og advar ved problemer
const TEST_EVERY = 7 * 86400e3 - 3600e3;
async function tick() {
  try {
    if (running || testing) return;
    const s = getSettings(), now = local(), today = now.slice(0, 10), hm = now.slice(11, 16);
    if (s.backup_enabled === '1' && hm >= (s.backup_time || '03:00') && s.backup_auto_date !== today) {
      setSetting('backup_auto_date', today);
      const r = await run('automatisk').catch((e) => { console.error('Backup-fejl:', e.message); return null; });
      const t = lastTest();
      if (r && s.backup_test_auto === '1' && (!t || !t.ok || Date.now() - new Date(t.at) > TEST_EVERY)) await test(r.file);
    }
    await warn(health());
  } catch (e) { console.error('Backup-tjek:', e.message); }
}

module.exports = { DIR, NAME, list, run, tick, last, health, test, lastTest };
