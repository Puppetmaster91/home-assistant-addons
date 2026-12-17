// Statusside: statusbeskeder (driftsforstyrrelser) til én, flere eller alle kunder, og en statusside pr. kunde,
// som kunden ser i portalen og kan dele med et hemmeligt link.
const crypto = require('crypto');
const { db, getSettings } = require('./db');
const lib = require('./lib');

db.exec(`
CREATE TABLE IF NOT EXISTS status_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, level TEXT NOT NULL DEFAULT 'minor',
  all_customers INTEGER NOT NULL DEFAULT 0, created_by INTEGER, created_at TEXT DEFAULT (datetime('now')), resolved_at TEXT
);
CREATE TABLE IF NOT EXISTS status_post_customers (post_id INTEGER NOT NULL REFERENCES status_posts(id) ON DELETE CASCADE, customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE, PRIMARY KEY (post_id, customer_id));
CREATE TABLE IF NOT EXISTS status_updates (
  id INTEGER PRIMARY KEY AUTOINCREMENT, post_id INTEGER NOT NULL REFERENCES status_posts(id) ON DELETE CASCADE,
  state TEXT NOT NULL, body TEXT, mailed INTEGER NOT NULL DEFAULT 0, created_by INTEGER, created_at TEXT DEFAULT (datetime('now'))
);
`);
{ const cc = db.prepare('PRAGMA table_info(customers)').all().map((c) => c.name);
  if (!cc.includes('status_token')) db.exec('ALTER TABLE customers ADD COLUMN status_token TEXT'); }
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_cust_status_token ON customers(status_token) WHERE status_token IS NOT NULL');

const LEVELS = { info: ['info', 'Information'], minor: ['warn', 'Delvis forstyrrelse'], major: ['bad', 'Større nedbrud'] };
const STATES = { investigating: 'Undersøger', identified: 'Årsagen er fundet', monitoring: 'Overvåger', resolved: 'Løst', update: 'Opdatering' };

function postsFor(cid, { open = true, days = 90 } = {}) {
  const since = new Date(Date.now() - days * 864e5).toISOString().replace('T', ' ').slice(0, 19);
  const rows = db.prepare(`SELECT p.* FROM status_posts p WHERE (p.all_customers=1 OR EXISTS (SELECT 1 FROM status_post_customers x WHERE x.post_id=p.id AND x.customer_id=?))
    AND ${open ? 'p.resolved_at IS NULL' : 'p.resolved_at IS NOT NULL AND p.resolved_at>=?'} ORDER BY p.created_at DESC`).all(...(open ? [cid] : [cid, since]));
  return rows.map(withUpdates);
}
function withUpdates(p) {
  return { ...p, updates: db.prepare('SELECT u.*, x.name uname FROM status_updates u LEFT JOIN users x ON x.id=u.created_by WHERE post_id=? ORDER BY u.created_at DESC, u.id DESC').all(p.id),
    customers: p.all_customers ? null : db.prepare('SELECT c.id, c.name FROM status_post_customers x JOIN customers c ON c.id=x.customer_id WHERE x.post_id=? ORDER BY c.name').all(p.id) };
}
const all = ({ open }) => db.prepare(`SELECT * FROM status_posts WHERE resolved_at IS ${open ? '' : 'NOT '}NULL ORDER BY created_at DESC LIMIT 50`).all().map(withUpdates);
const recipients = (p) => (p.all_customers ? db.prepare('SELECT * FROM customers').all() : db.prepare('SELECT c.* FROM status_post_customers x JOIN customers c ON c.id=x.customer_id WHERE x.post_id=?').all(p.id));

async function mailUpdate(p, u) {
  const mail = require('./mail'); if (!mail.on()) return 0;
  const s = getSettings(), base = (s.public_url || process.env.PUBLIC_URL || '').replace(/\/$/, '');
  let n = 0;
  for (const c of recipients(p)) {
    if (!c.email) continue;
    const link = base ? `\n\nFølg status her: ${base}${c.status_token ? '/status/' + c.status_token : '/portal/status'}` : '';
    const r = await mail.send({ to: c.email, subject: `${u.state === 'resolved' ? 'Løst: ' : ''}${p.title}`, text: `${STATES[u.state] || ''}${u.body ? '\n\n' + u.body : ''}${link}\n\nVenlig hilsen\n${s.company_name || 'Din IT-partner'}` });
    if (r !== null) n++;
  }
  if (n) db.prepare('UPDATE status_updates SET mailed=1 WHERE id=?').run(u.id);
  return n;
}

// Samlet status for kunden: beskeder, udstyr, planlagt vedligehold og 90 dages historik
function page(c) {
  const now = new Date().toISOString();
  const st = lib.customerStatus(c.id), open = postsFor(c.id), past = postsFor(c.id, { open: false });
  const level = open.some((p) => p.level === 'major') || st.state === 'down' ? 'major' : open.some((p) => p.level === 'minor') || st.state === 'degraded' ? 'minor' : 'ok';
  const days = lib.dailyUptime(c.id, 90), byDay = new Map(days.map((d) => [d.day, d.pct])), bars = [];
  for (let i = 89; i >= 0; i--) { const d = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10); bars.push({ day: d, pct: byDay.has(d) ? byDay.get(d) : null }); }
  return {
    c, st, open, past, level, bars, up90: lib.uptime(c.id, 90), up30: lib.uptime(c.id, 30),
    maint: db.prepare('SELECT * FROM maintenance WHERE customer_id=? AND ends_at>=? ORDER BY starts_at LIMIT 10').all(c.id, now),
    devices: db.prepare("SELECT name, model, type, status FROM devices WHERE customer_id=? AND source NOT IN ('manual','netbox') ORDER BY CASE status WHEN 'online' THEN 1 ELSE 0 END, type, name").all(c.id),
  };
}
const token = () => crypto.randomBytes(16).toString('hex');
const byToken = (t) => (/^[0-9a-f]{32}$/.test(String(t || '')) ? db.prepare('SELECT * FROM customers WHERE status_token=?').get(t) : null);

module.exports = { LEVELS, STATES, postsFor, all, withUpdates, mailUpdate, page, token, byToken };
