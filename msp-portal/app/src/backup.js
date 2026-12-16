// Automatisk backup: databasen (online-kopi), uploads, medarbejderdokumenter og hjemmesidens billeder pakkes i én .tar.gz
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { db, DATA_DIR, getSettings } = require('./db');

const DIR = path.join(DATA_DIR, 'backups');
fs.mkdirSync(DIR, { recursive: true });
const DEF = { backup_enabled: '1', backup_time: '03:00', backup_keep: '14', backup_copy_dir: '' };
for (const [k, v] of Object.entries(DEF)) db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES (?,?)').run(k, v);

const FOLDERS = ['uploads', 'user-docs', 'site'];
const NAME = /^msp-portal-\d{4}-\d{2}-\d{2}-\d{4}\.tar\.gz$/;
let running = null;
const local = () => new Date().toLocaleString('sv-SE', { timeZone: process.env.TZ || 'Europe/Copenhagen' });
const stamp = () => { const n = local(); return n.slice(0, 10) + '-' + n.slice(11, 13) + n.slice(14, 16); };
const tar = (args, cwd) => new Promise((ok, bad) => execFile('tar', args, { cwd, maxBuffer: 1 << 20 }, (e, so, se) => (e ? bad(new Error(se || e.message)) : ok())));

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
// Kaldes hvert minut: tag dagens backup på det valgte klokkeslæt
async function tick() {
  const s = getSettings();
  if (s.backup_enabled !== '1') return;
  const now = local(), today = now.slice(0, 10), hm = now.slice(11, 16);
  if (hm < (s.backup_time || '03:00') || s.backup_auto_date === today || running) return;
  db.prepare("INSERT INTO settings(key,value) VALUES ('backup_auto_date',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(today);
  await run('automatisk').catch((e) => console.error('Backup-fejl:', e.message));
}
const last = () => { try { return JSON.parse(getSettings().backup_last || 'null'); } catch { return null; } };

module.exports = { DIR, NAME, list, run, tick, last };
