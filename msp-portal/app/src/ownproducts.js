// Egne produkter (/products): udstyr, der oprettes manuelt, med kostpris og evt. fast salgspris. Bruges på tilbud sammen med
// varerne fra UniFi-butikken (uistore.js); search() finder i begge. Hører ikke sammen med webshoppens varer (shop_items).
const { db } = require('./db');
const UI = require('./uistore');

db.exec(`CREATE TABLE IF NOT EXISTS own_products (
  id INTEGER PRIMARY KEY AUTOINCREMENT, sku TEXT, name TEXT NOT NULL, vendor TEXT, category TEXT, supplier TEXT, url TEXT, descr TEXT,
  cost REAL, price REAL, -- kr. ekskl. moms; price NULL = kostpris + avancen fra UniFi-priser
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT DEFAULT (datetime('now')), updated_at TEXT
)`);

const LABELS = { name: 'navn', sku: 'varenummer', vendor: 'producent', category: 'kategori', supplier: 'leverandør', url: 'link', descr: 'beskrivelse', cost: 'kostpris', price: 'salgspris', active: 'aktiv' };
const money = (v) => { const t = String(v ?? '').replace(/\s|kr\.?/gi, ''); return t === '' ? null : Number(t.includes(',') || /^\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, '').replace(',', '.') : t); };
const get = (id) => db.prepare('SELECT * FROM own_products WHERE id=?').get(id);
// Kostprisen, som den skal regnes på tilbud (inkl. moms for en momsfritaget virksomhed), og salgsprisen
const costOf = (p) => UI.cost(p.cost, 'DKK');
const saleOf = (p) => p.price ?? UI.salePrice(costOf(p));
const hit = (p, words) => { const t = `${p.name} ${p.sku || ''} ${p.vendor || ''} ${p.category || p.main || ''}`.toLowerCase(), f = t.replace(/-/g, ' '); return words.every((w) => t.includes(w) || f.includes(w)); };
const split = (q) => String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
const list = ({ q = '', all = false } = {}) => { const w = split(q); return db.prepare(`SELECT * FROM own_products ${all ? '' : 'WHERE active=1'} ORDER BY active DESC, category IS NULL, category COLLATE NOCASE, name COLLATE NOCASE`).all().filter((p) => hit(p, w)); };
const categories = () => db.prepare("SELECT DISTINCT category c FROM own_products WHERE category IS NOT NULL ORDER BY c COLLATE NOCASE").all().map((r) => r.c);

// Opret (uden id) eller ret. Returnerer id
function save(b, id = null) {
  const t = (k, max) => String(b[k] ?? '').trim().slice(0, max) || null;
  const p = { name: t('name', 200), sku: t('sku', 80), vendor: t('vendor', 80), category: t('category', 80), supplier: t('supplier', 120), url: t('url', 500), descr: t('descr', 1000), cost: money(b.cost), price: money(b.price), active: [].concat(b.active ?? '1').pop() === '1' ? 1 : 0 };
  if (!p.name) throw new Error('Skriv produktets navn.');
  for (const k of ['cost', 'price']) if (p[k] !== null && !(p[k] >= 0 && p[k] < 1e8)) throw new Error('Kostpris og salgspris skal være beløb i kroner.');
  if (p.cost === null && p.price === null) throw new Error('Skriv en kostpris eller en salgspris.');
  if (p.url && !/^https?:\/\/[^\s]+$/i.test(p.url)) throw new Error('Linket skal starte med https:// eller http://.');
  if (p.sku && db.prepare('SELECT 1 FROM own_products WHERE sku=? COLLATE NOCASE AND id IS NOT ?').get(p.sku, id)) throw new Error('Der findes allerede et produkt med det varenummer.');
  if (id) { db.prepare("UPDATE own_products SET name=@name,sku=@sku,vendor=@vendor,category=@category,supplier=@supplier,url=@url,descr=@descr,cost=@cost,price=@price,active=@active,updated_at=datetime('now') WHERE id=@id").run({ ...p, id }); return id; }
  return db.prepare('INSERT INTO own_products(name,sku,vendor,category,supplier,url,descr,cost,price,active) VALUES (@name,@sku,@vendor,@category,@supplier,@url,@descr,@cost,@price,@active)').run(p).lastInsertRowid;
}
const remove = (id) => db.prepare('DELETE FROM own_products WHERE id=?').run(id).changes;

// Søgning til tilbud i begge lister. Nøglen siger, hvor varen kommer fra: own:<id> eller ui:<varenummer>
function search(q, max = 20) {
  const w = split(q); if (!w.length) return { items: [], more: 0 };
  // Bindestreger tæller som mellemrum, så "u7 pro" finder U7-Pro først; ved lighed vinder det korteste navn (varen før dens tilbehør)
  const flat = (v) => String(v || '').toLowerCase().replace(/[-\s]+/g, ' '), phrase = flat(w.join(' '));
  const rank = (p) => { const s = flat(p.sku), n = flat(p.name); return s === phrase || n === phrase ? 0 : s.startsWith(phrase) || n.startsWith(phrase) || n.endsWith(' ' + phrase) ? 1 : s.includes(phrase) || n.includes(phrase) ? 2 : 3; };
  const all = [...list({ q }).map((p) => ({ key: `own:${p.id}`, own: true, name: p.name, sku: p.sku || '', cat: p.category || p.vendor || '', cost: costOf(p), sale: saleOf(p), care: null, r: rank(p) })),
    ...UI.list({ q }).map((p) => { const c = UI.cost(p.price, p.currency); return { key: `ui:${p.sku}`, own: false, name: p.name, sku: p.sku, cat: p.main || '', cost: c, sale: UI.salePrice(c), care: UI.cost(p.care, p.currency), out: p.in_stock === 0, r: rank(p) }; })].sort((a, b) => a.r - b.r || a.name.length - b.name.length);
  return { items: all.slice(0, max).map(({ r, ...x }) => x), more: Math.max(0, all.length - max) };
}

// Læg det valgte på et tilbud. Uden valg fra listen skal teksten være et præcist varenummer eller navn
function addToQuote(q, b) {
  const key = String(b.key || ''), typed = String(b.sku || '').trim();
  if (key.startsWith('ui:')) return UI.addToQuote(q, { ...b, sku: key.slice(3) });
  const p = key.startsWith('own:') ? get(key.slice(4)) : db.prepare('SELECT * FROM own_products WHERE active=1 AND (sku=@t COLLATE NOCASE OR name=@t COLLATE NOCASE) ORDER BY id').get({ t: typed });
  if (!p) return UI.addToQuote(q, b);
  const Q = require('./quotes'), id = Q.addLine(q, { kind: 'once', description: `${p.name}${p.sku ? ` (${p.sku})` : ''}`, qty: b.qty, unit_price: String(b.unit_price || '').trim() || saleOf(p) }, costOf(p));
  q.touched = new Set([Number(id)]);
}

module.exports = { LABELS, get, list, categories, save, remove, search, addToQuote, costOf, saleOf };
