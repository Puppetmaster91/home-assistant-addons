// Overarbejde, afspadsering og udbetaling.
// Regel: de første 3 timers overarbejde på en dag giver +50 %, resten +100 %.
// Til afspadsering tæller en time med +50 % som 1,5 time og en time med +100 % som 2 timer.
const { db } = require('./db');
const H = require('./hr');

const ucols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
if (!ucols.includes('monthly_salary')) db.exec('ALTER TABLE users ADD COLUMN monthly_salary REAL');
if (!ucols.includes('hourly_wage')) db.exec('ALTER TABLE users ADD COLUMN hourly_wage REAL');
db.exec(`
CREATE TABLE IF NOT EXISTS overtime (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL, start_time TEXT NOT NULL, end_time TEXT NOT NULL, minutes INTEGER NOT NULL,
  m50 INTEGER NOT NULL DEFAULT 0, m100 INTEGER NOT NULL DEFAULT 0, note TEXT,
  status TEXT NOT NULL DEFAULT 'pending', approver_id INTEGER, decided_by INTEGER, decided_at TEXT, decision_note TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_ot_user ON overtime(user_id, date);
CREATE TABLE IF NOT EXISTS payouts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hours REAL NOT NULL, rate REAL, amount REAL, note TEXT,
  status TEXT NOT NULL DEFAULT 'pending', approver_id INTEGER, decided_by INTEGER, decided_at TEXT, decision_note TEXT,
  paid_by INTEGER, paid_at TEXT, created_at TEXT DEFAULT (datetime('now'))
);
`);

// Overarbejde hos en kunde ligger også som en tidsregistrering, så det kommer på ugesedlen, sagen og fakturaen
if (!db.prepare('PRAGMA table_info(overtime)').all().some((c) => c.name === 'time_entry_id')) db.exec('ALTER TABLE overtime ADD COLUMN time_entry_id INTEGER');

const TIER1 = 180; // minutter med +50 % pr. dag
const HOURS_PR_MONTH = 160.33;
const STATUS = { pending: ['warn', 'Afventer'], approved: ['ok', 'Godkendt'], rejected: ['bad', 'Afvist'], cancelled: ['', 'Annulleret'], paid: ['info', 'Udbetalt'] };
const validTime = (s) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s || ''));
const toMin = (s) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5));
function span(start, end) { const a = toMin(start), b = toMin(end); return b > a ? b - a : b + 1440 - a; } // over midnat er tilladt

// Fordeler dagens overarbejde i rækkefølge: de første 3 timer +50 %, resten +100 %
function recomputeDay(uid, date) {
  let used = 0;
  for (const o of db.prepare("SELECT * FROM overtime WHERE user_id=? AND date=? AND status IN ('pending','approved') ORDER BY start_time, id").all(uid, date)) {
    const m50 = Math.max(0, Math.min(o.minutes, TIER1 - used));
    used += o.minutes;
    db.prepare('UPDATE overtime SET m50=?, m100=? WHERE id=?').run(m50, o.minutes - m50, o.id);
  }
}
const value = (o) => (o.m50 * 1.5 + o.m100 * 2) / 60; // timer til afspadsering

function addTime(id, { customerId, ticketId, billable, rate }) {
  const o = db.prepare('SELECT * FROM overtime WHERE id=?').get(id);
  const tk = ticketId ? db.prepare('SELECT id FROM tickets WHERE id=? AND customer_id=?').get(ticketId, customerId) : null;
  const s = String(rate ?? '').trim().replace(',', '.'), r = s !== '' && Number(s) >= 0 ? Number(s) : null;
  const te = db.prepare('INSERT INTO time_entries(customer_id,user_id,ticket_id,date,minutes,description,billable,rate) VALUES (?,?,?,?,?,?,?,?)')
    .run(customerId, o.user_id, tk?.id || null, o.date, o.minutes, o.note || 'Overarbejde', billable && !require('./packages').ownCustomer(customerId) ? 1 : 0, r).lastInsertRowid;
  db.prepare('UPDATE overtime SET time_entry_id=? WHERE id=?').run(te, id);
}
// Fjernes overarbejdet, fjernes tiden på kunden også, medmindre den er faktureret (så returneres true)
function dropTime(o) {
  if (!o.time_entry_id) return false;
  const t = db.prepare('SELECT * FROM time_entries WHERE id=?').get(o.time_entry_id);
  if (t?.invoice_id) return true;
  if (t) db.prepare('DELETE FROM time_entries WHERE id=?').run(t.id);
  return false;
}
// Kunder og åbne sager til formularen (kun ledelse og support registrerer tid på kunder)
function formData(user) {
  if (!require('./auth').is(user, 'director', 'support')) return { customers: [], tickets: [] };
  return { customers: db.prepare('SELECT id,name,package FROM customers ORDER BY name').all(),
    tickets: db.prepare(`SELECT id, customer_id, subject, kind, created_at FROM tickets WHERE status NOT IN ${require('./cases').closedSql} ORDER BY id DESC LIMIT 200`).all() };
}

function rateOf(u) {
  if (u.hourly_wage) return Number(u.hourly_wage);
  if (u.monthly_salary) return Math.round((Number(u.monthly_salary) / HOURS_PR_MONTH) * 100) / 100;
  return null;
}
// Afspadsering, der er brugt eller søgt (i timer efter normtid)
function compHours(u) {
  let used = 0, reserved = 0;
  for (const r of db.prepare("SELECT * FROM leave_requests WHERE user_id=? AND type='afspadsering' AND status IN ('approved','pending')").all(u.id)) {
    let m = 0;
    for (let d = r.from_date; d <= r.to_date; d = H.addDays(d, 1)) m += H.normMinutes(u, d);
    if (r.half && r.from_date === r.to_date) m /= 2;
    if (r.status === 'approved') used += m / 60; else reserved += m / 60;
  }
  return { used, reserved };
}
function bank(u) {
  const ot = db.prepare("SELECT * FROM overtime WHERE user_id=? AND status IN ('approved','pending')").all(u.id);
  const earned = ot.filter((o) => o.status === 'approved').reduce((a, o) => a + value(o), 0);
  const pendingOt = ot.filter((o) => o.status === 'pending').reduce((a, o) => a + value(o), 0);
  const worked = ot.filter((o) => o.status === 'approved').reduce((a, o) => a + o.minutes / 60, 0);
  const comp = compHours(u);
  const pays = db.prepare("SELECT * FROM payouts WHERE user_id=? AND status IN ('pending','approved','paid')").all(u.id);
  const paid = pays.filter((p) => p.status === 'paid').reduce((a, p) => a + p.hours, 0);
  const payPending = pays.filter((p) => p.status !== 'paid').reduce((a, p) => a + p.hours, 0);
  const balance = earned - comp.used - comp.reserved - paid - payPending;
  const r1 = (x) => Math.round(x * 100) / 100;
  return { earned: r1(earned), worked: r1(worked), pendingOt: r1(pendingOt), compUsed: r1(comp.used), compReserved: r1(comp.reserved), paid: r1(paid), payPending: r1(payPending), balance: r1(balance), rate: rateOf(u) };
}

function seedDemo() {
  if (process.env.SEED_DEMO === 'false' || db.prepare("SELECT value FROM settings WHERE key='demo_ot_seeded'").get()) return;
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('demo_ot_seeded','1')").run();
  if (!db.prepare("SELECT 1 FROM users WHERE email='hr@demo.dk'").get()) return; // kun i en ny demo-database
  const id = (e) => db.prepare('SELECT id FROM users WHERE email=?').get(e)?.id;
  const sara = id('sara@demo.dk'), sim = id('support@demo.dk');
  db.prepare('UPDATE users SET monthly_salary=? WHERE id=?').run(38000, sara);
  db.prepare('UPDATE users SET monthly_salary=? WHERE id=?').run(45000, sim);
  const t = require('./users').today(), m = H.monday(t);
  const ins = db.prepare('INSERT INTO overtime(user_id,date,start_time,end_time,minutes,note,status,approver_id,decided_by,decided_at) VALUES (?,?,?,?,?,?,?,?,?,?)');
  ins.run(sara, H.addDays(m, -7), '16:00', '20:30', 270, 'Firmwareopdatering hos kunde', 'approved', sim, sim, t);
  ins.run(sara, H.addDays(m, -5), '16:00', '18:00', 120, 'Akut nedbrud', 'approved', sim, sim, t);
  ins.run(sara, H.addDays(m, -1 - 0), '09:00', '13:00', 240, 'Weekendvagt, switch udskiftet', 'pending', sim, null, null);
  for (const d of [H.addDays(m, -7), H.addDays(m, -5), H.addDays(m, -1)]) recomputeDay(sara, d);
}

module.exports = { addTime, dropTime, formData, seedDemo, TIER1, HOURS_PR_MONTH, STATUS, validTime, span, recomputeDay, value, rateOf, bank };
