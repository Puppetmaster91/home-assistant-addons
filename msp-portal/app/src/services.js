// Prisliste over faste ydelser (engangsbeløb, timer, abonnementer og klippekort), som sælgeren vælger fra på tilbud.
// Abonnementer kan have et grundlag (pr. enhed, pr. bruger osv.), så antallet følger kunden efter godkendelse.
const { db } = require('./db');
const SUBS = require('./subscriptions');

db.exec(`
CREATE TABLE IF NOT EXISTS services (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'once', description TEXT,
  qty REAL NOT NULL DEFAULT 1, unit_price REAL NOT NULL DEFAULT 0, period_months INTEGER NOT NULL DEFAULT 1,
  basis TEXT NOT NULL DEFAULT 'fixed', device_type TEXT, active INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
`);
{ const has = (c) => db.prepare('PRAGMA table_info(quote_lines)').all().some((x) => x.name === c);
  for (const [c, d] of [['basis', "TEXT NOT NULL DEFAULT 'fixed'"], ['device_type', 'TEXT'], ['service_id', 'INTEGER']]) if (!has(c)) db.exec(`ALTER TABLE quote_lines ADD COLUMN ${c} ${d}`); }

// Engangsrettelse: i 0.47–0.48 blev alle ydelser gemt som skjulte (afkrydsningsfeltet blev læst forkert)
{ const { getSettings, setSetting } = require('./db');
  if (!getSettings()['services.fix_active']) { db.exec('UPDATE services SET active=1'); setSetting('services.fix_active', '1'); } }
const KINDS = { once: 'Engangsbeløb', hours: 'Timer', sub: 'Abonnement', card: 'Klippekort' };
const r2 = (n) => Math.round(n * 100) / 100;
// Skjult felt (0) efterfulgt af afkrydsningsfelt (1) sendes som en liste; den sidste værdi gælder
const on = (v) => { if (v === undefined) return 1; const x = [].concat(v).pop(); return x === '1' || x === 'on' ? 1 : 0; };
const num = (v) => { const t = String(v ?? '').replace(/\s/g, ''); return Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t); };

const list = (all = false) => db.prepare(`SELECT * FROM services ${all ? '' : 'WHERE active=1'} ORDER BY sort, kind, name`).all();
const get = (id) => db.prepare('SELECT * FROM services WHERE id=?').get(id);
// Klippekortets faste pris er antal timer × timepris
const total = (s) => r2(s.qty * s.unit_price);

// Felter fra formularen. Klippekort angives som timer + fast pris; timeprisen regnes ud.
function fields(b) {
  const name = String(b.name || '').trim().slice(0, 200);
  if (!name) throw new Error('Ydelsen skal have et navn.');
  const kind = KINDS[b.kind] ? b.kind : 'once';
  const qty = b.qty === undefined || b.qty === '' ? 1 : num(b.qty);
  if (!Number.isFinite(qty) || qty <= 0) throw new Error('Ugyldigt antal.');
  const empty = (v) => v === undefined || String(v).trim() === '';
  if (kind === 'card' ? empty(b.total) : empty(b.unit_price)) throw new Error(kind === 'card' ? 'Angiv klippekortets faste pris.' : 'Angiv en pris.');
  let unit_price = num(b.unit_price);
  if (kind === 'card') { const t = num(b.total); if (!Number.isFinite(t) || t < 0) throw new Error('Angiv klippekortets faste pris.'); unit_price = t / qty; }
  if (!Number.isFinite(unit_price) || unit_price < 0) throw new Error('Ugyldig pris.');
  const basis = kind === 'sub' && SUBS.BASES[b.basis] ? b.basis : 'fixed';
  const T = require('./devices').TYPES;
  return { name, kind, description: String(b.description || '').trim().slice(0, 500) || null, qty, unit_price,
    period_months: kind === 'sub' && SUBS.PERIODS[b.period_months] ? Number(b.period_months) : 1, basis,
    device_type: basis === 'devices' && T[b.device_type] ? b.device_type : null, active: on(b.active) };
}
function create(b) {
  const f = fields(b), sort = db.prepare('SELECT COALESCE(MAX(sort),0)+1 n FROM services').get().n;
  return db.prepare('INSERT INTO services(name,kind,description,qty,unit_price,period_months,basis,device_type,active,sort) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(f.name, f.kind, f.description, f.qty, f.unit_price, f.period_months, f.basis, f.device_type, f.active, sort).lastInsertRowid;
}
function update(id, b) {
  const f = fields(b);
  db.prepare('UPDATE services SET name=?,kind=?,description=?,qty=?,unit_price=?,period_months=?,basis=?,device_type=?,active=? WHERE id=?')
    .run(f.name, f.kind, f.description, f.qty, f.unit_price, f.period_months, f.basis, f.device_type, f.active, id);
}
// Kort tekst om prisen til lister og vælgeren
function priceLabel(s) {
  const kr = require('./lib').kr, n = (v) => String(r2(v)).replace('.', ',');
  if (s.kind === 'card') return `${n(s.qty)} timer for ${kr(total(s))}`;
  if (s.kind === 'hours') return `${n(s.qty)} timer à ${kr(s.unit_price)}`;
  if (s.kind === 'sub') { const b = s.basis === 'fixed' ? (s.qty !== 1 ? `${n(s.qty)} stk. à ` : '') : `${SUBS.BASES[s.basis].label.toLowerCase()}${s.device_type ? ` (${require('./devices').TYPES[s.device_type].toLowerCase()})` : ''}, `;
    return `${b}${kr(s.unit_price)} pr. måned, ${SUBS.PERIODS[s.period_months].toLowerCase()} fakturering`; }
  return `${s.qty !== 1 ? `${n(s.qty)} × ` : ''}${kr(s.unit_price)}`;
}

module.exports = { KINDS, list, get, total, create, update, priceLabel };
