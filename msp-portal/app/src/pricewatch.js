// Prisrobotter på UniFi-priser: en bruger får en mail, når en vare når ned på en valgt pris, og igen for hver x kr. den falder yderligere.
// Beløb er kroner ekskl. moms. last_price = prisen ved seneste mail; NULL = prisen har været over grænsen, så næste fald giver mail.
const { db, getSettings } = require('./db');
const lib = require('./lib');
const UI = require('./uistore');

db.exec(`
CREATE TABLE IF NOT EXISTS price_watches (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES ui_products(id) ON DELETE CASCADE,
  target REAL NOT NULL, step REAL, last_price REAL, mailed_at TEXT, created_at TEXT DEFAULT (datetime('now')), UNIQUE (user_id, product_id)
);
`);

const num = (v) => { const t = String(v ?? '').replace(/\s|kr\.?/gi, ''); return t === '' ? null : Number(t.includes(',') || /^\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, '').replace(',', '.') : t); };
const priceOf = (p) => UI.dkk(p.price, p.currency);
const get = (userId, productId) => db.prepare('SELECT * FROM price_watches WHERE user_id=? AND product_id=?').get(userId, productId);
const forUser = (userId) => db.prepare('SELECT w.*, p.id pid, p.name, p.sku, p.price, p.currency, p.in_stock, p.gone_on FROM price_watches w JOIN ui_products p ON p.id=w.product_id WHERE w.user_id=? ORDER BY p.name').all(userId).map((w) => ({ ...w, now: priceOf(w) }));
const remove = (userId, productId) => db.prepare('DELETE FROM price_watches WHERE user_id=? AND product_id=?').run(userId, productId).changes;

// Opret eller ret. Er prisen allerede nået, regnes den som set, og kun yderligere fald giver mail. Returnerer true i det tilfælde.
function save(userId, p, b) {
  const target = num(b.target), step = num(b.step), now = priceOf(p);
  if (!(target > 0 && target < 1e7)) throw new Error('Skriv den pris, robotten skal holde øje med.');
  if (step !== null && !(step > 0 && step < 1e7)) throw new Error('Beløbet for yderligere fald skal være over 0 eller tomt.');
  const reached = !p.gone_on && now <= target;
  db.prepare(`INSERT INTO price_watches(user_id,product_id,target,step,last_price) VALUES (?,?,?,?,?)
    ON CONFLICT(user_id,product_id) DO UPDATE SET target=excluded.target, step=excluded.step, last_price=excluded.last_price`).run(userId, p.id, target, step, reached ? now : null);
  return reached;
}

// Skal robotten sende nu? Er prisen steget over grænsen igen, begynder den forfra.
function due(w, now) {
  if (now > w.target) return w.last_price == null ? false : 'reset';
  if (w.last_price == null) return true;
  return w.step > 0 && w.last_price - now >= w.step - 0.005;
}

const retry = new Map(); // bruger → tidligst næste forsøg efter en fejlet mail
let busy = false;
// Kører hvert minut. Alle fald til samme bruger samles i én mail; fejler den, prøves igen efter en time.
async function tick() {
  const mail = require('./mail'), U = require('./users'), R = require('./rbac');
  if (busy) return;
  busy = true;
  try {
    const byUser = new Map();
    for (const w of db.prepare('SELECT w.*, p.name, p.sku, p.price, p.currency, p.in_stock, p.url, p.id pid FROM price_watches w JOIN ui_products p ON p.id=w.product_id WHERE p.gone_on IS NULL').all()) {
      const now = priceOf(w), d = due(w, now);
      if (d === 'reset') db.prepare('UPDATE price_watches SET last_price=NULL WHERE id=?').run(w.id);
      else if (d) byUser.set(w.user_id, [...(byUser.get(w.user_id) || []), { ...w, now }]);
    }
    if (!byUser.size || !mail.on()) return;
    const base = (getSettings().public_url || process.env.PUBLIC_URL || '').replace(/\/$/, '');
    for (const [uid, list] of byUser) {
      if ((retry.get(uid) || 0) > Date.now()) continue;
      const u = db.prepare('SELECT * FROM users WHERE id=?').get(uid);
      // Kostpriser er interne: kun brugere, der stadig kan se siden
      const areas = u ? R.resolve(u).areas : new Set();
      if (!U.canLogin(u) || !(areas.has('sales') || areas.has('director'))) continue;
      const text = list.map((w) => [`${w.name} (${w.sku})`, `Pris nu: ${lib.kr(w.now)} ekskl. moms (${lib.kr(UI.incVat(w.now))} inkl. moms)`,
        w.last_price != null ? `Faldet ${lib.kr(w.last_price - w.now)} siden sidste mail` : '', `Din grænse: ${lib.kr(w.target)} ekskl. moms`,
        w.in_stock ? 'På lager' : 'Udsolgt lige nu', base ? `${base}/ui-prices/${w.pid}` : w.url].filter(Boolean).join('\n')).join('\n\n');
      const ok = await mail.send({ to: u.email, subject: list.length === 1 ? `Prisfald: ${list[0].name} koster nu ${lib.kr(list[0].now)}` : `Prisfald på ${list.length} UniFi-varer`,
        text: `Din prisrobot har fundet et prisfald i UniFi-butikken.\n\n${text}\n\nRet eller slet dine prisrobotter i portalen under UniFi-priser.` });
      if (!ok) { retry.set(uid, Date.now() + 36e5); continue; }
      retry.delete(uid);
      // Er robotten rettet imens, gælder den nye indstilling
      for (const w of list) db.prepare("UPDATE price_watches SET last_price=?, mailed_at=datetime('now') WHERE id=? AND target=? AND step IS ?").run(w.now, w.id, w.target, w.step);
    }
  } finally { busy = false; }
}

module.exports = { get, forUser, save, remove, due, tick };
