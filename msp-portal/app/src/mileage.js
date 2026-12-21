// Kørsel: kørselsbog med kilometergodtgørelse (udbetales via Lønudbetaling) og kørsel, der faktureres kunden.
// Satserne gælder pr. kalenderår: høj sats op til 20.000 km pr. medarbejder pr. år, derefter lav sats. Cykel/knallert har egen sats.
const { db, getSettings } = require('./db');
const H = require('./hr');

db.exec(`
CREATE TABLE IF NOT EXISTS mileage (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL, vehicle TEXT NOT NULL DEFAULT 'car', plate TEXT, from_addr TEXT NOT NULL, to_addr TEXT NOT NULL, purpose TEXT NOT NULL,
  km REAL NOT NULL, km_low REAL NOT NULL DEFAULT 0, rate REAL NOT NULL DEFAULT 0, rate_low REAL NOT NULL DEFAULT 0, amount REAL NOT NULL DEFAULT 0,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL, ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
  billable INTEGER NOT NULL DEFAULT 0, invoice_id INTEGER,
  status TEXT NOT NULL DEFAULT 'pending', approver_id INTEGER, decided_by INTEGER, decided_at TEXT, decision_note TEXT,
  paid_by INTEGER, paid_at TEXT, created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_mileage_user ON mileage(user_id, date);
CREATE INDEX IF NOT EXISTS idx_mileage_cust ON mileage(customer_id, invoice_id);
CREATE TABLE IF NOT EXISTS mileage_rates (year INTEGER PRIMARY KEY, high REAL NOT NULL, low REAL NOT NULL, bike REAL NOT NULL);
`);
// Statens satser (Skatterådet). Rettes under Indstillinger → Fakturering og moms → Kørsel
if (!db.prepare('SELECT 1 FROM mileage_rates LIMIT 1').get()) {
  const ins = db.prepare('INSERT INTO mileage_rates(year,high,low,bike) VALUES (?,?,?,?)');
  ins.run(2026, 3.94, 2.28, 0.64); ins.run(2027, 4.13, 2.44, 0.65);
}
// Pris pr. km på fakturaen: starter på den km-pris, der allerede var sat for driftsaftaler
db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES ('km_bill_rate',?)").run(getSettings().price_per_km || '4');

const LIMIT = 20000; // km pr. år til høj sats
const VEHICLES = { car: 'Egen bil eller motorcykel', bike: 'Cykel eller knallert', company: 'Firmabil (ingen godtgørelse)' };
const STATUS = require('./overtime').STATUS;
const r2 = (x) => Math.round((x + Number.EPSILON) * 100) / 100;
const num = (v) => { const s = String(v ?? '').replace(/\s/g, ''); return s === '' ? NaN : Number(s.includes(',') ? s.replace(/\./g, '').replace(',', '.') : s); };

const allRates = () => db.prepare('SELECT * FROM mileage_rates ORDER BY year DESC').all();
// Årets sats; er året ikke sat endnu, bruges det seneste år før (ellers det første)
const ratesFor = (year) => db.prepare('SELECT * FROM mileage_rates WHERE year<=? ORDER BY year DESC LIMIT 1').get(Number(year)) || db.prepare('SELECT * FROM mileage_rates ORDER BY year LIMIT 1').get();
const billRate = () => { const n = num(getSettings().km_bill_rate); return n >= 0 ? n : 0; };

// Årets ture i rækkefølge: udbetalte ligger fast, derefter godkendte og til sidst afventende efter dato
function recomputeYear(uid, year) {
  const r = ratesFor(year); let used = 0;
  const upd = db.prepare('UPDATE mileage SET km_low=?, rate=?, rate_low=?, amount=? WHERE id=?');
  const rows = db.prepare(`SELECT * FROM mileage WHERE user_id=? AND substr(date,1,4)=? AND status IN ('pending','approved','paid')
    ORDER BY CASE status WHEN 'paid' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, date, id`).all(uid, String(year));
  for (const m of rows) {
    if (m.vehicle === 'car') {
      const high = Math.max(0, Math.min(m.km, LIMIT - used)); used += m.km;
      if (m.status !== 'paid') { const low = r2(m.km - high); upd.run(low, r.high, r.low, r2(r2(high * r.high) + r2(low * r.low)), m.id); }
    } else if (m.status !== 'paid') upd.run(0, m.vehicle === 'bike' ? r.bike : 0, 0, m.vehicle === 'bike' ? r2(m.km * r.bike) : 0, m.id);
  }
}
// Turens godtgørelse delt på sats
function parts(m) {
  const high = r2(m.km - m.km_low), out = [];
  if (high > 0 && m.rate > 0) out.push({ km: high, rate: m.rate, amount: r2(high * m.rate) });
  if (m.km_low > 0 && m.rate_low > 0) out.push({ km: m.km_low, rate: m.rate_low, amount: r2(m.km_low * m.rate_low) });
  return out;
}
function saveRates(b) {
  const y = Number(b.year), v = ['high', 'low', 'bike'].map((k) => num(b[k]));
  if (!Number.isInteger(y) || y < 2020 || y > 2100 || v.some((x) => !(x >= 0 && x <= 100))) throw new Error('Angiv et år og tre satser i kr. pr. km.');
  db.transaction(() => {
    db.prepare('INSERT INTO mileage_rates(year,high,low,bike) VALUES (?,?,?,?) ON CONFLICT(year) DO UPDATE SET high=excluded.high, low=excluded.low, bike=excluded.bike').run(y, ...v);
    // Ture, der ikke er udbetalt, følger den nye sats (også senere år uden egne satser)
    for (const x of db.prepare("SELECT DISTINCT user_id uid, substr(date,1,4) y FROM mileage WHERE status IN ('pending','approved') AND substr(date,1,4)>=?").all(String(y))) recomputeYear(x.uid, x.y);
  })();
  return y;
}

// Godkendt godtgørelse, der ikke er udbetalt: samlet pr. medarbejder med turenes id'er
function payable() {
  const by = new Map();
  for (const m of db.prepare("SELECT m.*, u.name, u.initials FROM mileage m JOIN users u ON u.id=m.user_id WHERE m.status='approved' AND m.amount>0 ORDER BY u.name, m.date, m.id").all()) {
    const g = by.get(m.user_id) || { user_id: m.user_id, name: m.name, initials: m.initials, km: 0, amount: 0, ids: [], from: m.date, to: m.date, parts: [] };
    g.km = r2(g.km + m.km); g.amount = r2(g.amount + m.amount); g.ids.push(m.id); if (m.date > g.to) g.to = m.date; if (m.date < g.from) g.from = m.date;
    for (const p of parts(m)) { const e = g.parts.find((x) => x.rate === p.rate); if (e) { e.km = r2(e.km + p.km); e.amount = r2(e.amount + p.amount); if (!e.ids.includes(m.id)) e.ids.push(m.id); } else g.parts.push({ ...p, ids: [m.id] }); }
    by.set(m.user_id, g);
  }
  return [...by.values()];
}
const markPaid = (ids, by) => db.transaction(() => {
  const s = db.prepare("UPDATE mileage SET status='paid', paid_by=?, paid_at=datetime('now') WHERE id=? AND status='approved' AND amount>0");
  return ids.reduce((a, id) => a + s.run(by, Number(id)).changes, 0);
})();

// Kørsel til kundens faktura. Kun godkendte ture, og kun én gang (invoice_id)
const UNBILLED = "billable=1 AND invoice_id IS NULL AND status IN ('approved','paid')";
const unbilled = (cid, to) => db.prepare(`SELECT * FROM mileage WHERE customer_id=? AND ${UNBILLED} AND date<? ORDER BY date, id`).all(cid, to);
const release = (invoiceId) => db.prepare('UPDATE mileage SET invoice_id=NULL WHERE invoice_id=?').run(invoiceId);

// Kan turen fjernes? Udbetalte og fakturerede ture ligger fast
const locked = (m) => m.status === 'paid' || !!m.invoice_id;
const perDay = (uid, from, to) => db.prepare("SELECT date, SUM(km) km FROM mileage WHERE user_id=? AND date BETWEEN ? AND ? AND status IN ('pending','approved','paid') GROUP BY date").all(uid, from, to);

// Kørselsregnskab for et år (dokumentation for skattefri godtgørelse)
function csv(u, year) {
  const q = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return `"${s.replace(/"/g, '""')}"`; };
  const n = (x) => String(r2(x)).replace('.', ',');
  const rows = db.prepare("SELECT * FROM mileage WHERE user_id=? AND substr(date,1,4)=? AND status IN ('approved','paid') ORDER BY date, id").all(u.id, String(year));
  const head = ['Medarbejdernr.', 'Navn', 'Dato', 'Køretøj', 'Reg.nr.', 'Fra', 'Til', 'Formål', 'Km', 'Heraf km til lav sats', 'Sats', 'Lav sats', 'Godtgørelse', 'Status'];
  return '\ufeff' + [head, ...rows.map((m) => [u.employee_no || '', u.name, m.date, VEHICLES[m.vehicle], m.plate || '', m.from_addr, m.to_addr, m.purpose, n(m.km), n(m.km_low), n(m.rate), n(m.rate_low), n(m.amount), STATUS[m.status][1]])].map((r) => r.map(q).join(';')).join('\r\n') + '\r\n';
}

module.exports = { LIMIT, VEHICLES, STATUS, num, r2, allRates, ratesFor, billRate, recomputeYear, parts, saveRates, payable, markPaid, UNBILLED, unbilled, release, locked, perDay, csv };
