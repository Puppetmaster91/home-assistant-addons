// Faste abonnementer pr. kunde: fast antal eller antal hentet fra portalens data (enheder, overvågede enheder,
// checks, kundens brugere). Faktureres forud i fakturakørslen (billing.generate) hver 1., 3. eller 12. måned.
const { db } = require('./db');
require('./monitors');
require('./users');

db.exec(`
CREATE TABLE IF NOT EXISTS subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  name TEXT NOT NULL, basis TEXT NOT NULL DEFAULT 'fixed', device_type TEXT, qty REAL NOT NULL DEFAULT 1, min_qty REAL NOT NULL DEFAULT 0,
  unit_price REAL NOT NULL, period_months INTEGER NOT NULL DEFAULT 1, start_on TEXT, end_on TEXT, active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_subs_cust ON subscriptions(customer_id);
`);
{ const ic = db.prepare('PRAGMA table_info(invoice_lines)').all().map((c) => c.name);
  if (!ic.includes('subscription_id')) db.exec('ALTER TABLE invoice_lines ADD COLUMN subscription_id INTEGER');
  if (!ic.includes('period')) db.exec('ALTER TABLE invoice_lines ADD COLUMN period TEXT'); } // se billing.js

// Grundlag for antallet. unit er enheden på fakturalinjen.
const BASES = {
  fixed: { label: 'Fast antal', unit: 'stk.' },
  devices: { label: 'Pr. enhed', unit: 'stk.' },
  monitored: { label: 'Pr. overvåget enhed', unit: 'stk.' },
  monitors: { label: 'Pr. aktivt check', unit: 'stk.' },
  users: { label: 'Pr. bruger i kundeportalen', unit: 'brugere' },
};
const PERIODS = { 1: 'Månedlig', 3: 'Kvartalsvis', 12: 'Årlig' };

// Antal lige nu for et abonnement (før minimum)
function count(s) {
  const c = s.customer_id;
  switch (s.basis) {
    case 'devices': return s.device_type
      ? db.prepare('SELECT COUNT(*) n FROM devices WHERE customer_id=? AND type=?').get(c, s.device_type).n
      : db.prepare('SELECT COUNT(*) n FROM devices WHERE customer_id=?').get(c).n;
    case 'monitored': return db.prepare('SELECT COUNT(DISTINCT device_id) n FROM monitors WHERE customer_id=? AND enabled=1 AND device_id IS NOT NULL').get(c).n;
    case 'monitors': return db.prepare('SELECT COUNT(*) n FROM monitors WHERE customer_id=? AND enabled=1').get(c).n;
    case 'users': return db.prepare('SELECT COUNT(*) n FROM users WHERE customer_id=? AND active=1 AND deleted_at IS NULL').get(c).n;
    default: return Number(s.qty) || 0;
  }
}
const quantity = (s) => Math.max(count(s), Number(s.min_qty) || 0);
const monthIdx = (p) => { const [y, m] = p.split('-').map(Number); return y * 12 + m - 1; };

// Skal abonnementet faktureres i perioden (YYYY-MM)? Startmåneden bestemmer rytmen for kvartal/år.
function due(s, period) {
  if (!s.active) return false;
  const start = (s.start_on || s.created_at || '').slice(0, 7) || period;
  if (period < start) return false;
  if (s.end_on && period > s.end_on.slice(0, 7)) return false;
  return (monthIdx(period) - monthIdx(start)) % (s.period_months || 1) === 0;
}
// Er abonnementet allerede på en faktura for perioden? (En slettet kladde frigiver det igen.)
const billed = (s, period) => !!db.prepare('SELECT 1 FROM invoice_lines l JOIN invoices i ON i.id=l.invoice_id WHERE l.subscription_id=? AND COALESCE(l.period, i.period)=?').get(s.id, period);

// Fakturalinjer for en kunde i en periode
function linesFor(customerId, period) {
  const T = require('./devices').TYPES;
  const out = [];
  for (const s of db.prepare('SELECT * FROM subscriptions WHERE customer_id=? AND active=1 ORDER BY id').all(customerId)) {
    if (!due(s, period) || billed(s, period)) continue;
    const n = count(s), q = Math.max(n, Number(s.min_qty) || 0);
    if (!q) continue;
    const pm = s.period_months || 1;
    const what = s.basis === 'fixed' ? '' : ` (${n} ${s.basis === 'devices' && s.device_type ? (T[s.device_type] || s.device_type).toLowerCase() : BASES[s.basis].label.replace(/^Pr\. /, '')}${q > n ? `, minimum ${q}` : ''})`;
    out.push({ d: `${s.name} ${period}${pm > 1 ? ` (${pm} mdr.)` : ''}${what}`, q, u: BASES[s.basis]?.unit || 'stk.', p: s.unit_price * pm, su: s.id });
  }
  return out;
}

function forCustomer(customerId) {
  return db.prepare('SELECT * FROM subscriptions WHERE customer_id=? ORDER BY active DESC, name').all(customerId).map((s) => ({ ...s, n: count(s), q: quantity(s) }));
}
// Alle aktive abonnementer med månedlig værdi (MRR) til oversigten
function all() {
  return db.prepare('SELECT s.*, c.name cname FROM subscriptions s JOIN customers c ON c.id=s.customer_id WHERE s.active=1 ORDER BY c.name, s.name').all()
    .map((s) => ({ ...s, n: count(s), q: quantity(s), mrr: Math.round(quantity(s) * s.unit_price * 100) / 100 }));
}

// Skjult felt (0) efterfulgt af afkrydsningsfelt (1) sendes som en liste; den sidste værdi gælder
const on = (v) => { if (v === undefined) return 1; const x = [].concat(v).pop(); return x === '1' || x === 'on' ? 1 : 0; };
const num = (v) => { const t = String(v ?? '').replace(/\s/g, ''); return Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t); };
const date = (v) => (/^\d{4}-\d{2}(-\d{2})?$/.test(String(v || '')) ? (v.length === 7 ? v + '-01' : v) : null);
// Felter fra formularen. Kaster en fejl med dansk tekst ved ugyldige værdier.
function fields(b) {
  const name = String(b.name || '').trim().slice(0, 120);
  if (!name) throw new Error('Abonnementet skal have et navn.');
  const basis = BASES[b.basis] ? b.basis : 'fixed';
  const unit_price = num(b.unit_price), qty = b.qty === undefined || b.qty === '' ? 1 : num(b.qty), min_qty = b.min_qty === undefined || b.min_qty === '' ? 0 : num(b.min_qty);
  if (![unit_price, qty, min_qty].every(Number.isFinite) || qty < 0 || min_qty < 0) throw new Error('Ugyldigt tal.');
  const T = require('./devices').TYPES;
  return { name, basis, device_type: basis === 'devices' && T[b.device_type] ? b.device_type : null, qty, min_qty, unit_price,
    period_months: PERIODS[b.period_months] ? Number(b.period_months) : 1, start_on: date(b.start_on), end_on: date(b.end_on), active: on(b.active) };
}
function create(customerId, b) {
  const f = fields(b);
  return db.prepare('INSERT INTO subscriptions(customer_id,name,basis,device_type,qty,min_qty,unit_price,period_months,start_on,end_on,active) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(customerId, f.name, f.basis, f.device_type, f.qty, f.min_qty, f.unit_price, f.period_months, f.start_on, f.end_on, f.active).lastInsertRowid;
}
function update(id, b) {
  const f = fields(b);
  db.prepare('UPDATE subscriptions SET name=?,basis=?,device_type=?,qty=?,min_qty=?,unit_price=?,period_months=?,start_on=?,end_on=?,active=? WHERE id=?')
    .run(f.name, f.basis, f.device_type, f.qty, f.min_qty, f.unit_price, f.period_months, f.start_on, f.end_on, f.active, id);
}

module.exports = { BASES, PERIODS, count, quantity, due, linesFor, forCustomer, all, create, update };
