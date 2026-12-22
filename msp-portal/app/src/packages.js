// Pakker (kundens driftsaftale): navn, tekst, pris, timepris og SLA-frister. Rettes under Salg → Ydelser.
// customers.package, quotes.package og recurring_tasks.package gemmer pakkens nøgle (key), som aldrig ændres.
// Afregning: monthly = fast månedspris efter størrelse og afstand, usage = efter forbrug, free = faktureres ikke.
const { db, getSettings, setSetting } = require('./db');

const BILLING = { monthly: 'Fast månedspris', usage: 'Efter forbrug (timer og materialer)', free: 'Gratis (faktureres ikke)' };
const SIZE_KEYS = ['small', 'medium', 'large'];

db.exec(`
CREATE TABLE IF NOT EXISTS packages (
  key TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT, billing TEXT NOT NULL DEFAULT 'monthly',
  price_small REAL NOT NULL DEFAULT 0, price_medium REAL, price_large REAL, -- tom = samme pris som lille
  price_per_km REAL NOT NULL DEFAULT 0, free_km REAL NOT NULL DEFAULT 0, hourly_rate REAL, -- tom = standardtimeprisen
  sla_response REAL NOT NULL DEFAULT 24, sla_resolve REAL NOT NULL DEFAULT 72,
  active INTEGER NOT NULL DEFAULT 1, public INTEGER NOT NULL DEFAULT 0, sort INTEGER NOT NULL DEFAULT 0
);
`);
// Første gang: de tre pakker, der før lå fast, med priser og frister fra Indstillinger
{ const s = getSettings();
  if (!s['packages.seeded']) db.transaction(() => {
    const n = (v, d) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
    const ins = db.prepare(`INSERT OR IGNORE INTO packages(key,name,description,billing,price_small,price_medium,price_large,price_per_km,free_km,sla_response,sla_resolve,public,sort)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    ins.run('drift', 'Drift', 'Fast månedligt beløb. Overvågning døgnet rundt, opdateringer, support og alarmer, når noget går ned.', 'monthly',
      n(s.price_small, 0), n(s.price_medium, 0), n(s.price_large, 0), n(s.price_per_km, 0), n(s.free_km, 0), n(s.sla_drift_response, 0) || 24, n(s.sla_drift_resolve, 0) || 72, 1, 1);
    ins.run('tm', 'Time and material', 'Du betaler kun for den tid og det materiel, vi bruger. God til mindre netværk med få behov.', 'usage', 0, null, null, 0, 0, n(s.sla_tm_response, 0) || 24, n(s.sla_tm_resolve, 0) || 72, 1, 2);
    ins.run('pilot', 'Pilot / gratis', null, 'free', 0, null, null, 0, 0, n(s.sla_pilot_response, 0) || 24, n(s.sla_pilot_resolve, 0) || 72, 0, 3);
    setSetting('packages.seeded', '1');
  })(); }

// Egen virksomhed: får overvågning, sager og adgangskoder som en kunde, men er ikke kunde. Faktureres ikke, sendes ikke til regnskabsprogrammet og
// tæller ikke med i kundetal og fortjeneste. Vælges kun på kunden selv; pakken kan ikke rettes eller slettes.
const OWN = 'own', isOwn = (key) => key === OWN;
const ownCustomer = (id) => isOwn(db.prepare('SELECT package FROM customers WHERE id=?').get(id)?.package); // tid her er aldrig fakturerbar
db.prepare("INSERT OR IGNORE INTO packages(key,name,billing,active,public,sort) VALUES (?, 'Egen virksomhed', 'free', 0, 0, 999)").run(OWN);

// Holdes i hukommelsen; NAMES (key → navn) er det samme objekt hele tiden, så lib.PACKAGES altid er opdateret
const NAMES = {};
let cache = [];
function reload() {
  cache = db.prepare('SELECT * FROM packages ORDER BY sort, name').all();
  for (const k of Object.keys(NAMES)) delete NAMES[k];
  for (const p of cache) NAMES[p.key] = p.name;
}
reload();

const list = () => cache.filter((p) => !isOwn(p.key));
const get = (key) => cache.find((p) => p.key === key) || null;
const billing = (key) => get(key)?.billing || 'usage';
// Valgmuligheder i formularer: de aktive og den, der allerede er valgt
const options = (current) => cache.filter((p) => p.active || p.key === current);
// Standardpakke, evt. til en bestemt afregning (fx nye webshopkunder: efter forbrug)
const defaultKey = (bill = 'monthly') => { const a = cache.filter((p) => p.active); return (a.find((p) => p.billing === bill) || a[0] || cache[0]).key; };
// Farven på mærkaten følger afregningen
const css = (key) => ({ monthly: 'drift', usage: 'tm', free: 'pilot' })[billing(key)];
const FREE_SQL = "(SELECT key FROM packages WHERE billing='free')";

function price(p, size, km) {
  if (!p || p.billing !== 'monthly') return 0;
  const base = Number((SIZE_KEYS.includes(size) ? p['price_' + size] : null) ?? p.price_small) || 0;
  return base + Math.round(Math.max(0, (Number(km) || 0) - p.free_km) * p.price_per_km);
}
// Hvor pakken er i brug
function usage(key) {
  const n = (sql) => db.prepare(sql).get(key).n;
  const has = (t) => db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
  return { customers: n('SELECT COUNT(*) n FROM customers WHERE package=?'), quotes: n('SELECT COUNT(*) n FROM quotes WHERE package=?'),
    recurring: has('recurring_tasks') ? n('SELECT COUNT(*) n FROM recurring_tasks WHERE package=?') : 0 };
}

const last = (v) => [].concat(v).pop();
const num = (v) => { const t = String(v ?? '').replace(/\s/g, ''); return Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t); };
function fields(b, key) {
  const name = String(b.name || '').trim().slice(0, 100);
  if (!name) throw new Error('Pakken skal have et navn.');
  if (cache.some((p) => p.key !== key && p.name.toLowerCase() === name.toLowerCase())) throw new Error('Der er allerede en pakke med det navn.');
  if (!BILLING[b.billing]) throw new Error('Vælg, hvordan pakken afregnes.');
  const val = (k, label, def) => {
    if (String(b[k] ?? '').trim() === '') return def;
    const n = num(b[k]); if (!Number.isFinite(n) || n < 0) throw new Error(`Ugyldig værdi: ${label}.`); return n;
  };
  const f = { name, description: String(b.description || '').trim().slice(0, 1000) || null, billing: b.billing,
    price_small: val('price_small', 'pris', 0), price_medium: val('price_medium', 'pris', null), price_large: val('price_large', 'pris', null),
    price_per_km: val('price_per_km', 'kr. pr. km', 0), free_km: val('free_km', 'gratis km', 0), hourly_rate: val('hourly_rate', 'timepris', null) || null,
    sla_response: val('sla_response', 'første svar', 0), sla_resolve: val('sla_resolve', 'løst', 0),
    active: last(b.active) === '1' ? 1 : 0, public: last(b.public) === '1' ? 1 : 0 };
  if (!f.sla_response || !f.sla_resolve) throw new Error('Angiv timer for første svar og løst.');
  if (f.billing === 'monthly' && String(b.price_small ?? '').trim() === '') throw new Error('Angiv en månedspris.');
  if (!f.active && !cache.some((p) => p.key !== key && p.active)) throw new Error('Mindst én pakke skal kunne vælges.');
  return f;
}
function create(b) {
  const f = fields(b, null);
  const n = db.prepare("SELECT COALESCE(MAX(CAST(SUBSTR(key,4) AS INTEGER)),0)+1 n FROM packages WHERE key LIKE 'pk-%'").get().n;
  // Nøgler genbruges ikke: tælleren gemmes, så en slettet pakkes nøgle ikke får en ny betydning
  const no = Math.max(n, Number(getSettings()['packages.next']) || 1); setSetting('packages.next', no + 1);
  const row = { key: 'pk-' + no, sort: Math.max(0, ...cache.map((p) => p.sort)) + 1, ...f }, cols = Object.keys(row);
  db.prepare(`INSERT INTO packages(${cols.join(',')}) VALUES (${cols.map((c) => '@' + c).join(',')})`).run(row);
  reload();
  return row.key;
}
function update(key, b) {
  if (isOwn(key)) throw new Error('Pakken til egen virksomhed kan ikke rettes.');
  const f = fields(b, key);
  db.prepare(`UPDATE packages SET ${Object.keys(f).map((c) => `${c}=@${c}`).join(',')} WHERE key=@key`).run({ ...f, key });
  reload();
}
function remove(key) {
  if (isOwn(key)) throw new Error('Pakken til egen virksomhed kan ikke slettes.');
  const u = usage(key), n = u.customers + u.quotes + u.recurring;
  if (n) throw new Error('Pakken er i brug og kan ikke slettes. Fjern fluebenet ved "Kan vælges", så skjules den for nye kunder og tilbud.');
  if (!cache.some((p) => p.key !== key && p.active)) throw new Error('Mindst én pakke skal kunne vælges.');
  db.prepare('DELETE FROM packages WHERE key=?').run(key);
  reload();
}

module.exports = { OWN, isOwn, ownCustomer, BILLING, NAMES, FREE_SQL, list, get, billing, options, defaultKey, css, price, usage, create, update, remove };
