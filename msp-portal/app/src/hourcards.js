// Klippekort: kunden køber et antal timer til en fast pris (engangskøb). Kortet faktureres én gang i næste
// fakturakørsel, og fakturerbar tid trækkes derefter fra kortet (ældste først) i stedet for at blive faktureret.
const { db } = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS hour_cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  name TEXT NOT NULL, hours REAL NOT NULL, price REAL NOT NULL, bought_on TEXT NOT NULL, expires_on TEXT,
  invoice_id INTEGER, notes TEXT, created_by INTEGER, created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_hcards_cust ON hour_cards(customer_id);
CREATE TABLE IF NOT EXISTS hour_card_use (
  card_id INTEGER NOT NULL REFERENCES hour_cards(id) ON DELETE CASCADE, time_entry_id INTEGER NOT NULL,
  invoice_id INTEGER, minutes INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_hcuse_card ON hour_card_use(card_id);
CREATE INDEX IF NOT EXISTS idx_hcuse_inv ON hour_card_use(invoice_id);
`);

const usedMin = (id) => db.prepare('SELECT COALESCE(SUM(minutes),0) n FROM hour_card_use WHERE card_id=?').get(id).n;
// Kort, der kan bruges på en dato: ikke udløbet og købt senest den dag
const usable = (customerId, date) => db.prepare('SELECT * FROM hour_cards WHERE customer_id=? AND bought_on<=? AND (expires_on IS NULL OR expires_on>=?) ORDER BY bought_on, id').all(customerId, date, date);

// Træk minutter fra kortene for en tidsregistrering. Returnerer [{card, minutes}] for den del, kortene dækker.
function draw(t, invoiceId) {
  const out = []; let left = t.minutes;
  for (const c of usable(t.customer_id, t.date)) {
    if (left <= 0) break;
    const free = Math.round(c.hours * 60) - usedMin(c.id);
    if (free <= 0) continue;
    const m = Math.min(free, left);
    db.prepare('INSERT INTO hour_card_use(card_id,time_entry_id,invoice_id,minutes) VALUES (?,?,?,?)').run(c.id, t.id, invoiceId, m);
    out.push({ card: c, minutes: m }); left -= m;
  }
  return out;
}
// En slettet kladde frigiver forbruget og købet igen
function release(invoiceId) {
  db.prepare('DELETE FROM hour_card_use WHERE invoice_id=?').run(invoiceId);
  db.prepare('UPDATE hour_cards SET invoice_id=NULL WHERE invoice_id=?').run(invoiceId);
}
// Køb, der endnu ikke er faktureret
const unbilled = (customerId) => db.prepare('SELECT * FROM hour_cards WHERE customer_id=? AND invoice_id IS NULL ORDER BY bought_on, id').all(customerId);

const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: process.env.TZ || 'Europe/Copenhagen' });
// Kort med forbrug. pending = fakturerbar tid, der endnu ikke er faktureret (trækkes ved næste kørsel).
function forCustomer(customerId) {
  const d = today();
  const cards = db.prepare('SELECT * FROM hour_cards WHERE customer_id=? ORDER BY bought_on DESC, id DESC').all(customerId).map((c) => {
    const used = usedMin(c.id) / 60;
    return { ...c, used: Math.round(used * 100) / 100, left: Math.round((c.hours - used) * 100) / 100, expired: !!(c.expires_on && c.expires_on < d) };
  });
  const active = cards.filter((c) => !c.expired && c.left > 0);
  const pending = active.length ? db.prepare('SELECT COALESCE(SUM(minutes),0) n FROM time_entries WHERE customer_id=? AND billable=1 AND invoice_id IS NULL').get(customerId).n / 60 : 0;
  const left = active.reduce((a, c) => a + c.left, 0);
  return { cards, left: Math.round(left * 100) / 100, pending: Math.round(pending * 100) / 100, est: Math.round(Math.max(0, left - pending) * 100) / 100 };
}
// Forbruget på kundens kort, som kunden ser det (problemsager er interne)
const uses = (customerId) => db.prepare(`SELECT u.card_id, u.minutes, te.date, te.description, t.id tid, t.kind, t.subject, t.created_at FROM hour_card_use u JOIN hour_cards h ON h.id=u.card_id
  JOIN time_entries te ON te.id=u.time_entry_id LEFT JOIN tickets t ON t.id=te.ticket_id WHERE h.customer_id=? ORDER BY te.date DESC, te.id DESC`).all(customerId)
  .map((r) => ({ card_id: r.card_id, minutes: r.minutes, date: r.date,
    label: r.tid && r.kind !== 'problem' ? `${require('./cases').ref({ id: r.tid, kind: r.kind, created_at: r.created_at })} ${r.subject}` : (!r.tid && String(r.description || '').split('\n')[0].slice(0, 120)) || 'Øvrigt arbejde' }));
// Saldo for alle kunder med aktive kort (til oversigten under Fakturering)
function overview() {
  return db.prepare('SELECT DISTINCT c.id, c.name FROM hour_cards h JOIN customers c ON c.id=h.customer_id ORDER BY c.name').all()
    .map((c) => ({ ...c, ...forCustomer(c.id) })).filter((c) => c.cards.some((k) => !k.expired && k.left > 0) || c.cards.some((k) => !k.invoice_id));
}

const num = (v) => { const t = String(v ?? '').replace(/\s/g, ''); return Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t); };
const date = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : null);
function create(customerId, b, userId) {
  const hours = num(b.hours), price = num(b.price);
  if (!Number.isFinite(hours) || hours <= 0) throw new Error('Angiv antal timer.');
  if (!Number.isFinite(price) || price < 0) throw new Error('Angiv prisen for klippekortet.');
  const name = String(b.name || '').trim().slice(0, 120) || `Klippekort ${String(hours).replace('.', ',')} timer`;
  return db.prepare('INSERT INTO hour_cards(customer_id,name,hours,price,bought_on,expires_on,notes,created_by) VALUES (?,?,?,?,?,?,?,?)')
    .run(customerId, name, hours, price, date(b.bought_on) || today(), date(b.expires_on), String(b.notes || '').trim().slice(0, 500) || null, userId).lastInsertRowid;
}

module.exports = { draw, release, unbilled, forCustomer, uses, overview, create, usedMin };
