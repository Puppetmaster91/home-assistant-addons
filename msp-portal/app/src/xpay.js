// Ubrugte feriefridage udbetales, når perioden slutter (eller når medarbejderen fratræder i perioden).
// Kun for medarbejdere med månedsløn. Udbetalingen lægges direkte i lønkørslen.
const { db, getSettings, setSetting } = require('./db');
const H = require('./hr');
const U = require('./users');

const pc = db.prepare('PRAGMA table_info(payouts)').all().map((c) => c.name);
if (!pc.includes('kind')) db.exec("ALTER TABLE payouts ADD COLUMN kind TEXT NOT NULL DEFAULT 'overtime'");
if (!pc.includes('days')) db.exec('ALTER TABLE payouts ADD COLUMN days REAL');
if (!pc.includes('period_key')) db.exec('ALTER TABLE payouts ADD COLUMN period_key TEXT');
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_payouts_period ON payouts(user_id, kind, period_key) WHERE period_key IS NOT NULL AND status!='cancelled'");
db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES ('extra_day_divisor','21.67')").run();
// Kun perioder, der slutter efter funktionen blev taget i brug, så tidligere år ikke udbetales igen
db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES ('xpay_since',?)").run(U.today());

const r2 = (x) => Math.round(x * 100) / 100;
const divisor = () => { const n = Number(String(getSettings().extra_day_divisor || '21.67').replace(',', '.')); return n >= 1 && n <= 31 ? n : 21.67; };
const dayRate = (u) => (u.monthly_salary ? r2(Number(u.monthly_salary) / divisor()) : null);

// Ubrugte feriefridage i en periode: tildelt minus godkendt holdt
// Starter eller fratræder man i perioden, tildeles dagene forholdsmæssigt (afrundet til halve dage)
function allotted(u, p, full) {
  const total = H.extraFor(u, full);
  const from = u.start_date && u.start_date > full.from ? u.start_date : full.from;
  const span = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5) + 1;
  if (from === full.from && p.to === full.to) return total;
  return Math.round(total * Math.max(0, span(from, p.to)) / span(full.from, full.to) * 2) / 2;
}
function unused(u, p, full = p) {
  const total = allotted(u, p, full);
  if (!total) return 0;
  let used = 0;
  for (const r of db.prepare("SELECT * FROM leave_requests WHERE user_id=? AND type='feriefri' AND status='approved' AND to_date>=? AND from_date<=?").all(u.id, p.from, p.to)) {
    for (let d = r.from_date < p.from ? p.from : r.from_date; d <= r.to_date && d <= p.to; d = H.addDays(d, 1)) {
      if (H.normMinutes(u, d)) used += r.half && r.from_date === r.to_date ? 0.5 : 1;
    }
  }
  return Math.max(0, r2(total - used));
}

function run(today = U.today()) {
  const since = getSettings().xpay_since || today, made = [];
  const users = db.prepare("SELECT * FROM users WHERE role!='customer' AND deleted_at IS NULL AND monthly_salary > 0 AND extra_days > 0").all();
  const ins = db.prepare("INSERT OR IGNORE INTO payouts(user_id,kind,days,hours,rate,amount,note,status,decided_at,period_key) VALUES (?,'feriefri',?,0,?,?,?,'approved',datetime('now'),?)");
  for (const u of users) {
    // Den periode, der senest er slut (dagen før i dag), og den periode, medarbejderen fratræder i
    const cand = [H.xPeriod(H.addDays(today, -1))];
    if (u.end_date && u.end_date < today) cand.push(H.xPeriod(u.end_date));
    for (const p0 of cand) {
      const end = u.end_date && u.end_date >= p0.from && u.end_date < p0.to ? u.end_date : p0.to;
      if (end >= today || end < since) continue; // ikke slut endnu, eller fra før funktionen
      const p = { ...p0, to: end }, days = unused(u, p, p0);
      if (!days) continue;
      const rate = dayRate(u), amount = r2(days * rate);
      const res = ins.run(u.id, days, rate, amount, `Ubrugte feriefridage ${p0.label}${end !== p0.to ? ' (fratrådt ' + end.split('-').reverse().join('.') + ')' : ''}`, p0.key);
      if (res.changes) { made.push({ u, days, amount }); U.log(null, u, 'payout.extra_days', `${days} feriefridage ${p0.label}`, null); }
    }
  }
  if (made.length) {
    const s = getSettings(), base = (s.public_url || process.env.PUBLIC_URL || '').replace(/\/$/, '');
    const rbac = require('./rbac');
    const to = db.prepare("SELECT * FROM users WHERE role!='customer' AND deleted_at IS NULL").all().filter((x) => U.canLogin(x) && rbac.resolve(x).perms.has('payroll')).map((x) => x.email);
    if (to.length) H.notify(to, `Feriefridage til udbetaling: ${made.length} ${made.length === 1 ? 'medarbejder' : 'medarbejdere'}`,
      `Ubrugte feriefridage er lagt i lønkørslen:\n\n${made.map((m) => `• ${m.u.name}: ${String(m.days).replace('.', ',')} dage`).join('\n')}\n\nSe beløbene her: {url}/payroll`);
  }
  return made;
}

function tick() {
  const t = U.today();
  if (getSettings().xpay_date === t) return;
  setSetting('xpay_date', t);
  try { run(t); } catch (e) { console.error('Feriefridage-fejl:', e.message); }
}

module.exports = { run, tick, unused, dayRate, divisor };
