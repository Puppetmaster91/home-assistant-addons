// Notifikationer direkte i appen (Web Push): nye sager og alarmer til support og ledelse på de telefoner, der har slået det til.
// Beskeden krypteres til telefonen og sendes via Google, Apple, Mozilla eller Microsoft, så den kommer frem uden for netværket og uden VPN.
// Uafhængig af notify.js (SMS/ntfy/Pushover ved kritiske incidents). Hver bruger vælger selv, hvad der giver besked.
const crypto = require('crypto');
const wp = require('web-push');
const { db, audit, getSettings, setSetting } = require('./db');
const K = require('./cases');
require('./alarms'); // alerts.ticket_id og cause_device_id

db.exec(`CREATE TABLE IF NOT EXISTS push_devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL, name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1, -- 0 efter log ud; tændes igen, når samme bruger åbner appen
  sid TEXT, sv INTEGER NOT NULL DEFAULT 1, created_at TEXT DEFAULT (datetime('now')), sent_at TEXT, error TEXT);
CREATE TABLE IF NOT EXISTS push_prefs (user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  cases INTEGER NOT NULL DEFAULT 1, alarms INTEGER NOT NULL DEFAULT 1, up INTEGER NOT NULL DEFAULT 0, hours TEXT NOT NULL DEFAULT 'always')`);
// pushed: 0 = ikke set på endnu, 1 = behandlet, 2 = også "oppe igen" behandlet. Alt fra før regnes som behandlet.
for (const t of ['tickets', 'alerts']) {
  if (!db.prepare(`PRAGMA table_info(${t})`).all().some((c) => c.name === 'pushed')) { db.exec(`ALTER TABLE ${t} ADD COLUMN pushed INTEGER NOT NULL DEFAULT 0`); db.exec(`UPDATE ${t} SET pushed=2`); }
}
db.exec('CREATE INDEX IF NOT EXISTS idx_tickets_pushed ON tickets(id) WHERE pushed=0; CREATE INDEX IF NOT EXISTS idx_alerts_pushed ON alerts(id) WHERE pushed<2');

const HOURS = { always: 'Altid', office: 'Kun i kontortiden', office_oncall: 'I kontortiden, og når jeg har vagt', oncall: 'Kun når jeg har vagt' };
const MAX_DEVICES = 10;
const prefs = (uid) => db.prepare('SELECT * FROM push_prefs WHERE user_id=?').get(uid) || { user_id: uid, cases: 1, alarms: 1, up: 0, hours: 'always' };
function savePrefs(uid, b) {
  db.prepare(`INSERT INTO push_prefs(user_id,cases,alarms,up,hours) VALUES (?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET cases=excluded.cases, alarms=excluded.alarms, up=excluded.up, hours=excluded.hours`)
    .run(uid, b.cases ? 1 : 0, b.alarms ? 1 : 0, b.up ? 1 : 0, Object.hasOwn(HOURS, b.hours || '') ? b.hours : 'always');
}

// Portalens nøglepar (VAPID). Laves første gang og ligger i databasen; skiftes det, skal alle telefoner slås til igen.
function vapid() {
  try { const v = JSON.parse(getSettings()['push.vapid']); if (v.publicKey && v.privateKey) return v; } catch { /* ingen endnu */ }
  const v = wp.generateVAPIDKeys(); setSetting('push.vapid', JSON.stringify(v)); return v;
}
// Kun de kendte push-tjenester, så adressen fra browseren ikke kan pege på noget i netværket. PUSH_HOSTS: ekstra vært til test (også http)
const HOSTS = /^(fcm\.googleapis\.com|([\w-]+\.)*push\.services\.mozilla\.com|([\w-]+\.)*push\.apple\.com|([\w-]+\.)*notify\.windows\.com)$/;
const testHosts = () => String(process.env.PUSH_HOSTS || '').split(',').filter(Boolean);
function validEndpoint(e) {
  let u; try { u = new URL(String(e)); } catch { return false; }
  if (testHosts().includes(u.host)) return true;
  return String(e).length < 1000 && u.protocol === 'https:' && !u.port && !u.username && HOSTS.test(u.hostname);
}
const sidOf = (req) => crypto.createHash('sha256').update(req.sessionID).digest('hex');
const nameOf = (ua) => { const s = String(ua || ''), os = /iPhone/.test(s) ? 'iPhone' : /iPad/.test(s) ? 'iPad' : /Android/.test(s) ? 'Android' : /Windows/.test(s) ? 'Windows' : /Mac OS/.test(s) ? 'Mac' : /Linux/.test(s) ? 'Linux' : 'Enhed';
  const b = /Edg/.test(s) ? 'Edge' : /SamsungBrowser/.test(s) ? 'Samsung Internet' : /Firefox/.test(s) ? 'Firefox' : /Chrome/.test(s) ? 'Chrome' : /Safari/.test(s) ? 'Safari' : ''; return [os, b].filter(Boolean).join(' · '); };

function subscribe(req, { endpoint, keys }) {
  const raw = (v, n) => { const b = Buffer.from(String(v || ''), 'base64url'); return b.length === n; };
  if (!validEndpoint(endpoint) || !raw(keys?.p256dh, 65) || !raw(keys?.auth, 16)) return false;
  const u = req.user;
  db.prepare(`INSERT INTO push_devices(user_id,endpoint,p256dh,auth,name,sid,sv) VALUES (@u,@endpoint,@p,@a,@name,@sid,@sv)
    ON CONFLICT(endpoint) DO UPDATE SET user_id=@u, p256dh=@p, auth=@a, name=@name, sid=@sid, sv=@sv, active=1, error=NULL`)
    .run({ u: u.id, endpoint, p: keys.p256dh, a: keys.auth, name: nameOf(req.get('user-agent')), sid: sidOf(req), sv: u.session_version });
  db.prepare('DELETE FROM push_devices WHERE user_id=? AND id NOT IN (SELECT id FROM push_devices WHERE user_id=? ORDER BY id DESC LIMIT ?)').run(u.id, u.id, MAX_DEVICES);
  audit(u.id, 'push.enabled', null, nameOf(req.get('user-agent')));
  return true;
}
// Appen melder sig, når den åbnes: hold enheden aktiv for samme bruger. false = slået fra her eller en anden brugers telefon
const seen = (req, endpoint) => db.prepare('UPDATE push_devices SET active=1, sid=?, sv=? WHERE endpoint=? AND user_id=?').run(sidOf(req), req.user.session_version, String(endpoint || ''), req.user.id).changes > 0;
const loggedOut = (req) => db.prepare('UPDATE push_devices SET active=0 WHERE sid=?').run(sidOf(req));
const devices = (uid) => db.prepare('SELECT * FROM push_devices WHERE user_id=? ORDER BY id').all(uid);
function remove(uid, { id, endpoint }) {
  const n = db.prepare('DELETE FROM push_devices WHERE user_id=? AND (id=? OR endpoint=?)').run(uid, Number(id) || 0, String(endpoint || '')).changes;
  if (n) audit(uid, 'push.disabled', null, '');
  return n;
}

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
// Sender til én enhed. Afmeldte enheder (404/410) slettes; travle tjenester prøves igen to gange
async function deliver(d, m) {
  let err = '';
  for (const pause of [0, 5e3, 30e3]) {
    if (pause) await wait(pause);
    try {
      const q = wp.generateRequestDetails({ endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } }, JSON.stringify(m), {
        TTL: 12 * 3600, urgency: 'high', topic: m.tag, vapidDetails: { subject: subject(), ...vapid() } });
      const r = await fetch(q.endpoint, { method: 'POST', headers: q.headers, body: q.body, redirect: 'error', signal: AbortSignal.timeout(15000) });
      if (r.ok) { db.prepare("UPDATE push_devices SET sent_at=datetime('now'), error=NULL WHERE id=?").run(d.id); return true; }
      if (r.status === 404 || r.status === 410) { db.prepare('DELETE FROM push_devices WHERE id=?').run(d.id); return false; }
      err = `${new URL(d.endpoint).host} svarede ${r.status}`;
      if (r.status !== 429 && r.status < 500) break;
    } catch (e) { err = `${new URL(d.endpoint).host}: ${e.cause?.code || e.message}`; }
  }
  db.prepare('UPDATE push_devices SET error=? WHERE id=?').run(err.slice(0, 200), d.id);
  console.error('Push-fejl:', err);
  return false;
}
// Push-tjenesterne kræver en kontaktadresse på afsenderen
const subject = () => { const u = getSettings().public_url || process.env.PUBLIC_URL || ''; return /^https:\/\//.test(u) ? u : 'https://github.com/Puppetmaster91/home-assistant-addons'; };
const live = (u) => db.prepare('SELECT * FROM push_devices WHERE user_id=? AND active=1 AND sv=?').all(u.id, u.session_version);
const toUser = (u, m) => Promise.all(live(u).map((d) => deliver(d, m)));

// Modtagere lige nu: må se sager og alarmer, må logge ind, og har valgt denne slags besked på dette tidspunkt
function receivers(kind) {
  const R = require('./rbac'), U = require('./users'), N = require('./notify');
  const staff = [...new Map([...R.usersWith({ area: 'support' }), ...R.usersWith({ area: 'director' })].map((u) => [u.id, u])).values()];
  let duty = null; const onDuty = (id) => (duty ||= new Set(require('./hr').onCallNow().map((s) => s.user_id))).has(id);
  return staff.filter((u) => {
    const p = prefs(u.id);
    if (!p[kind] || !U.canLogin(u) || !live(u).length) return false;
    return p.hours === 'always' || (p.hours !== 'oncall' && N.officeHours()) || (p.hours !== 'office' && onDuty(u.id));
  });
}
// Sker der meget på én gang, sendes én samlet besked
function notifyAll(kind, items, group) {
  if (!items.length) return;
  for (const u of receivers(kind)) {
    const mine = items.filter((x) => x.by !== u.id);
    for (const m of mine.length > 3 ? [group(mine)] : mine) toUser(u, { title: m.title.slice(0, 120), body: m.body.slice(0, 300), url: m.url, tag: m.tag }).catch((e) => console.error('Push-fejl:', e.message));
  }
}
const names = (l) => { const n = [...new Set(l.map((x) => x.cname))]; return n.slice(0, 4).join(', ') + (n.length > 4 ? ` og ${n.length - 4} mere` : ''); };

function tick() {
  // Nye sager. Alarmsager meldes som alarmer nedenfor. Ældre end en time (portalen har været slukket): ingen besked
  const cases = db.prepare("SELECT t.*, c.name cname, t.created_at >= datetime('now','-1 hour') fresh FROM tickets t JOIN customers c ON c.id=t.customer_id WHERE t.pushed=0 ORDER BY t.id").all();
  for (const t of cases) db.prepare('UPDATE tickets SET pushed=1 WHERE id=?').run(t.id);
  const PR = { critical: 'Kritisk sag', high: 'Vigtig sag' };
  notifyAll('cases', cases.filter((t) => t.fresh && !K.isClosed(t) && !(t.source === 'alarm' && t.kind === 'incident'))
    .map((t) => ({ cname: t.cname, by: t.created_by, title: `${PR[t.priority] || 'Ny sag'}: ${K.ref(t)}`, body: `${t.cname}: ${t.subject}`, url: `/tickets/${t.id}`, tag: `t${t.id}` })),
  (l) => ({ title: `${l.length} nye sager`, body: names(l), url: '/tickets', tag: 'tickets' }));

  // Nye alarmer. Venter på sagen (højst 2 minutter), så enheder bag en nedlagt switch og udstyr i PME ikke giver hver sin besked
  const down = db.prepare(`SELECT a.*, c.name cname, t.subject, a.created_at >= datetime('now','-1 hour') fresh FROM alerts a JOIN customers c ON c.id=a.customer_id LEFT JOIN tickets t ON t.id=a.ticket_id
    WHERE a.pushed=0 AND (a.ticket_id IS NOT NULL OR a.resolved_at IS NOT NULL OR a.created_at <= datetime('now','-2 minutes')) ORDER BY a.id`).all();
  const tell = down.filter((a) => a.fresh && !a.resolved_at && !a.maint && !a.cause_device_id);
  for (const a of down) db.prepare('UPDATE alerts SET pushed=? WHERE id=?').run(tell.includes(a) ? 1 : 2, a.id);
  notifyAll('alarms', tell.map((a) => ({ cname: a.cname, title: `Alarm: ${a.cname}`, body: a.message + (String(a.subject || '').match(/ \(\+\d+ enhed(er)? bag\)$/)?.[0] || ''), url: a.ticket_id ? `/tickets/${a.ticket_id}` : '/alarms', tag: `a${a.id}` })),
    (l) => ({ title: `${l.length} nye alarmer`, body: names(l), url: '/alarms', tag: 'alerts' }));

  // Oppe igen: erstatter alarmen på telefonen (samme tag)
  const up = db.prepare(`SELECT a.*, c.name cname, d.name dname, a.resolved_at >= datetime('now','-10 minutes') fresh FROM alerts a JOIN customers c ON c.id=a.customer_id LEFT JOIN devices d ON d.id=a.device_id
    WHERE a.pushed=1 AND a.resolved_at IS NOT NULL ORDER BY a.id`).all();
  for (const a of up) db.prepare('UPDATE alerts SET pushed=2 WHERE id=?').run(a.id);
  notifyAll('up', up.filter((a) => a.fresh && !a.maint).map((a) => ({ cname: a.cname, title: `Løst: ${a.cname}`, body: a.type === 'offline' && a.dname ? `${a.dname} er online igen` : `Alarmen er væk: ${a.message}`, url: a.ticket_id ? `/tickets/${a.ticket_id}` : '/alarms', tag: `a${a.id}` })),
    (l) => ({ title: `${l.length} alarmer er løst`, body: names(l), url: '/alarms', tag: 'alerts' }));
}

async function test(u) {
  const r = await toUser(u, { title: `Test fra ${getSettings().company_name || 'MSP-portalen'}`, body: 'Sådan ser en notifikation ud.', url: '/app', tag: 'test' });
  return { ok: r.filter(Boolean).length, all: r.length };
}

module.exports = { HOURS, prefs, savePrefs, publicKey: () => vapid().publicKey, validEndpoint, subscribe, seen, loggedOut, devices, remove, tick, test };
