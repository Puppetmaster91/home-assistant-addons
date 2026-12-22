// Priser fra UniFi-butikken (eu.store.ui.com, Danmark): varer og UI Care hentes én gang i døgnet, og prisændringer gemmes som historik.
// Bruges som kostpris på tilbud. Priser gemmes ekskl. moms i butikkens valuta; cost() giver kostprisen i kroner.
const { db, getSettings, setSetting } = require('./db');
const lib = require('./lib');

db.exec(`
CREATE TABLE IF NOT EXISTS ui_products (
  id INTEGER PRIMARY KEY AUTOINCREMENT, sku TEXT NOT NULL UNIQUE, name TEXT NOT NULL, category TEXT, url TEXT,
  currency TEXT NOT NULL, price REAL NOT NULL, surcharge REAL, regular REAL, care REAL, care_on TEXT, in_stock INTEGER, sold_out_on TEXT, restock_on TEXT,
  carried INTEGER NOT NULL DEFAULT 1, -- 0 = varen føres ikke: skjult i listen og på tilbud
  first_seen TEXT NOT NULL, seen_on TEXT NOT NULL, changed_on TEXT, prev_price REAL, gone_on TEXT
);
CREATE TABLE IF NOT EXISTS ui_prices (
  product_id INTEGER NOT NULL REFERENCES ui_products(id) ON DELETE CASCADE, day TEXT NOT NULL,
  price REAL NOT NULL, care REAL, PRIMARY KEY (product_id, day)
);
`);

// Butikkens kategorier: main/category er den første, varen står i (overskrifterne); cats er alle, fx '|Switching|Switching › Utility|' (filteret)
{ const has = db.prepare('PRAGMA table_info(ui_products)').all().map((c) => c.name);
  for (const [c, d] of [['main', 'TEXT'], ['cats', 'TEXT'], ['cat_sort', 'INTEGER'], ['image', 'TEXT'], ['descr', 'TEXT'], ['new_on', 'TEXT'], ['new_rank', 'INTEGER']]) if (!has.includes(c)) db.exec(`ALTER TABLE ui_products ADD COLUMN ${c} ${d}`); }

// Butikkens hukommelsestillæg: ui_prices.surcharge pr. prisændring (0 = intet, NULL = ukendt fra før 0.77.0) og en samlet status pr. dag
db.exec('CREATE TABLE IF NOT EXISTS ui_surcharges (day TEXT PRIMARY KEY, n INTEGER NOT NULL, total INTEGER NOT NULL, pct REAL)');
if (!db.prepare('PRAGMA table_info(ui_prices)').all().some((c) => c.name === 'surcharge')) {
  db.exec('ALTER TABLE ui_prices ADD COLUMN surcharge REAL');
  db.exec(`UPDATE ui_prices SET surcharge=(SELECT COALESCE(p.surcharge,0) FROM ui_products p WHERE p.id=product_id)
    WHERE day=(SELECT MAX(x.day) FROM ui_prices x WHERE x.product_id=ui_prices.product_id)`);
}

const DK_VAT = 25; // butikkens danske moms; uafhængig af, om virksomheden selv er momsregistreret
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: process.env.TZ || 'Europe/Copenhagen' });
const hourNow = () => Number(new Date().toLocaleString('en-GB', { hour: '2-digit', hour12: false, timeZone: process.env.TZ || 'Europe/Copenhagen' }));
const r2 = (n) => Math.round(n * 100) / 100;
const opt = () => { const s = getSettings(); return { auto: s['uistore.auto'] !== '0', markup: Number(s['uistore.markup'] ?? 0) || 0, rate: Number(s['uistore.eur_rate'] ?? 7.46) || 7.46 }; };

const dkk = (n, currency) => (n == null ? null : r2(currency === 'EUR' ? n * opt().rate : n));
const incVat = (n) => (n == null ? null : r2(n * (1 + DK_VAT / 100)));
// Kostpris i kroner. En momsfritaget virksomhed kan ikke trække momsen fra, så dér er kostprisen inkl. moms.
const cost = (n, currency) => (n == null ? null : lib.vatExempt() ? incVat(dkk(n, currency)) : dkk(n, currency));
const salePrice = (c) => (c == null ? null : r2(c * (1 + opt().markup / 100)));

// Billede fra butikkens billedserver i den ønskede bredde (serveren kender 96, 256, 384 og 640)
const img = (p, w = 384) => (p.image ? `https://images.svc.ui.com/?u=${encodeURIComponent(p.image)}&q=75&w=${w}` : '');
const get = (id) => db.prepare('SELECT * FROM ui_products WHERE id=?').get(id);
const history = (id) => db.prepare('SELECT day, price, care, surcharge FROM ui_prices WHERE product_id=? ORDER BY day').all(id);
// [[hovedkategori, [underkategorier]]] i butikkens rækkefølge
const categories = () => { try { return JSON.parse(getSettings()['uistore.cats'] || '[]'); } catch { return []; } };
const state = () => { try { return JSON.parse(getSettings()['uistore.state'] || 'null'); } catch { return null; } };
// Ny = kommet i butikken inden for 30 dage. Varerne fra portalens allerførste hentning er ikke nye.
const NEW_DAYS = 30;
const daysAgo = (n) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
const firstDay = () => db.prepare('SELECT MIN(first_seen) d FROM ui_products').get().d;
const isNew = (p, first = firstDay()) => !p.gone_on && p.first_seen > first && p.first_seen >= daysAgo(NEW_DAYS);
// Butikkens nyeste produkter (varianter af samme produkt tæller som ét). new_on/new_rank sættes i store() ud fra "What's New"
// på butikkens forside og bliver stående, så listen fyldes op til NEWEST, efterhånden som butikken skifter ud.
const NEWEST = 20;
const slug = (url) => String(url || '').split('/products/')[1] || '';
function newest(items) {
  const by = new Map();
  for (const p of items.filter((x) => x.new_on && !x.gone_on).sort((a, b) => b.new_on.localeCompare(a.new_on) || a.new_rank - b.new_rank)) {
    const k = slug(p.url) || p.sku;
    if (by.has(k)) by.get(k).push(p); else if (by.size < NEWEST) by.set(k, [p]);
  }
  return [...by.values()].flat();
}
// Tillægget i procent af prisen uden tillæg
const surPct = (p) => (p.surcharge > 0 ? (p.surcharge / (p.price - p.surcharge)) * 100 : 0);
// Overblik over tillægget: varer, der har det nu, varer, der har mistet det (med dato), og status pr. dag
function surcharges() {
  const hist = new Map(), now = [], dropped = [];
  for (const h of db.prepare('SELECT product_id, day, surcharge FROM ui_prices WHERE surcharge IS NOT NULL ORDER BY day').all()) hist.set(h.product_id, [...(hist.get(h.product_id) || []), h]);
  for (const p of list()) {
    const h = hist.get(p.id) || [];
    if (p.surcharge > 0) { const was = h.filter((x) => x.surcharge !== p.surcharge).pop(); now.push({ ...p, pct: surPct(p), was: was ? was.surcharge : null }); continue; }
    const last = h.findLastIndex((x) => x.surcharge > 0);
    if (last >= 0) dropped.push({ ...p, was: h[last].surcharge, off_on: h[last + 1]?.day || p.seen_on });
  }
  now.sort((a, b) => b.surcharge - a.surcharge); dropped.sort((a, b) => b.off_on.localeCompare(a.off_on));
  return { now, dropped, days: db.prepare('SELECT * FROM ui_surcharges ORDER BY day').all() };
}
function list({ q = '', cat = '', show = 'all' } = {}) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean), since = daysAgo(30), first = firstDay();
  return db.prepare('SELECT * FROM ui_products ORDER BY cat_sort IS NULL, cat_sort, name').all().map((p) => ({ ...p, isNew: isNew(p, first) })).filter((p) => (show === 'gone' ? p.gone_on : !p.gone_on) && (show === 'off' ? !p.carried : p.carried)
    && (show !== 'new' || p.isNew) && (show !== 'changed' || p.changed_on >= since) && (show !== 'stock' || p.in_stock) && (show !== 'surcharge' || p.surcharge > 0) && (!cat || (p.cats || '').includes(`|${cat}|`))
    && words.every((w) => `${p.name} ${p.sku}`.toLowerCase().includes(w)));
}

// Gem en hentning: [{ sku, name, category, url, currency, price (inkl. butikkens tillæg), surcharge, regular, care, care_on, in_stock }] ekskl. moms.
// Historikken får kun en række, når prisen, UI Care eller tillægget er ændret.
function store(items, day = today(), news = []) {
  const seen = new Map(items.filter((i) => i.sku && i.name && i.price > 0).map((i) => [i.sku, i]));
  const active = db.prepare('SELECT COUNT(*) n FROM ui_products WHERE gone_on IS NULL').get().n;
  // En halv eller tom liste er en fejl i hentningen, ikke udgåede varer
  if (!seen.size || seen.size < active / 2) throw new Error(`Butikken gav kun ${seen.size} varer (${active} sidst). Intet er ændret.`);
  let changed = 0;
  const first = firstDay(), known = new Set(db.prepare('SELECT url FROM ui_products').all().map((p) => slug(p.url))), rank = new Map(news.map((s, n) => [s, n + 1]));
  db.transaction(() => {
    for (const i of seen.values()) {
      const v = { sku: i.sku, name: i.name, category: i.category || null, main: i.main || null, cats: i.cats || null, cat_sort: i.cat_sort ?? null, image: i.image || null, descr: i.descr || null, url: i.url || null, currency: i.currency, price: i.price, regular: i.regular ?? null, care: i.care ?? null, surcharge: i.surcharge ?? null, care_on: i.care_on ?? null, sold_out_on: i.sold_out_on ?? null, restock_on: i.restock_on ?? null, in_stock: i.in_stock == null ? null : i.in_stock ? 1 : 0, day };
      const old = db.prepare('SELECT * FROM ui_products WHERE sku=?').get(i.sku);
      let id = old?.id;
      if (!old) id = db.prepare(`INSERT INTO ui_products(sku,name,category,main,cats,cat_sort,image,descr,url,currency,price,surcharge,regular,care,care_on,in_stock,sold_out_on,restock_on,first_seen,seen_on)
        VALUES (@sku,@name,@category,@main,@cats,@cat_sort,@image,@descr,@url,@currency,@price,@surcharge,@regular,@care,@care_on,@in_stock,@sold_out_on,@restock_on,@day,@day)`).run(v).lastInsertRowid;
      else {
        db.prepare('UPDATE ui_products SET name=@name,category=@category,main=@main,cats=@cats,cat_sort=@cat_sort,image=@image,descr=@descr,url=@url,currency=@currency,price=@price,surcharge=@surcharge,regular=@regular,care=@care,care_on=@care_on,in_stock=@in_stock,sold_out_on=@sold_out_on,restock_on=@restock_on,seen_on=@day,gone_on=NULL WHERE sku=@sku').run(v);
        if (old.price !== i.price) { changed++; db.prepare('UPDATE ui_products SET prev_price=?, changed_on=? WHERE id=?').run(old.price, day, id); }
      }
      // Nyhed: står under What's New, eller er et helt nyt produkt siden portalens første hentning (rang 0 = øverst den dag)
      const s = slug(i.url), fresh = !old && first && first < day && !known.has(s);
      if (rank.has(s) || fresh) db.prepare('UPDATE ui_products SET new_on=COALESCE(new_on,?), new_rank=? WHERE id=?').run(day, rank.get(s) ?? 0, id);
      if (!old || old.price !== v.price || old.care !== v.care || (old.surcharge || 0) !== (v.surcharge || 0)) db.prepare('INSERT INTO ui_prices(product_id,day,price,care,surcharge) VALUES (?,?,?,?,?) ON CONFLICT(product_id,day) DO UPDATE SET price=excluded.price, care=excluded.care, surcharge=excluded.surcharge').run(id, day, v.price, v.care, v.surcharge || 0);
    }
    for (const p of db.prepare('SELECT id, sku FROM ui_products WHERE gone_on IS NULL').all()) if (!seen.has(p.sku)) db.prepare('UPDATE ui_products SET gone_on=? WHERE id=?').run(day, p.id);
    const sur = [...seen.values()].filter((i) => i.surcharge > 0);
    db.prepare('INSERT OR REPLACE INTO ui_surcharges(day,n,total,pct) VALUES (?,?,?,?)').run(day, sur.length, seen.size, sur.length ? r2(sur.reduce((a, i) => a + surPct(i), 0) / sur.length) : 0);
  })();
  return { count: seen.size, changed };
}
// Læg en vare på et tilbud, evt. med UI Care på sin egen linje. Kostprisen gemmes på linjen (quote_lines.cost) og vises aldrig for kunden.
function addToQuote(q, b) {
  const key = String(b.sku || '').trim();
  const p = db.prepare('SELECT * FROM ui_products WHERE sku=? COLLATE NOCASE').get(key);
  if (!p) throw new Error('Vælg en vare fra listen.');
  const Q = require('./quotes'), c = cost(p.price, p.currency), care = cost(p.care, p.currency);
  if (b.care && care == null) throw new Error('Butikken har ikke UI Care til den vare.');
  const own = String(b.unit_price || '').trim();
  db.transaction(() => {
    const id = Q.addLine(q, { kind: 'once', description: `${p.name} (${p.sku})`, qty: b.qty, unit_price: own || salePrice(c) }, c);
    if (b.care) Q.addLine(q, { kind: 'once', description: `UI Care til ${p.name}`, qty: b.qty, unit_price: salePrice(care) }, care, id); // underlinje: slettes med produktet
    q.touched = new Set(db.prepare('SELECT id FROM quote_lines WHERE id=? OR parent_id=?').all(id, id).map((l) => l.id));
  })();
}

const carry = (ids, on) => db.transaction(() => { for (const id of ids) db.prepare('UPDATE ui_products SET carried=? WHERE id=?').run(on ? 1 : 0, id); })();

// ---------- Hentning ----------
// Butikkens sider har alle varer som JSON (Next.js). Kategorisiderne giver priserne; UI Care står kun på varens egen side
// og hentes derfor kun for nye varer, ved prisændring og ellers hver 7. dag. Én forespørgsel ad gangen med pause imellem.
const BASE = process.env.UI_STORE_URL || 'https://eu.store.ui.com';
const PAUSE = process.env.UI_STORE_URL ? 0 : 700;
const CARE_DAYS = 7;
const FORMAT = '3'; // hæv, når varerne får nye felter, der skal hentes efter en opdatering
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function load(path) {
  let err;
  for (let i = 0; i < 3; i++) {
    if (PAUSE) await wait(PAUSE * (i ? i * 10 : 1));
    try {
      const r = await fetch(BASE + path, { headers: { cookie: 'eu_pref_country=DK; curr_store=eu; curr_language=en', 'user-agent': 'Mozilla/5.0 (compatible; MSP-portal; prisliste 1x dagligt)' }, signal: AbortSignal.timeout(60e3) });
      if (r.ok) return await r.text();
      err = new Error(`Butikken svarede ${r.status}`);
      if (r.status === 403 || r.status === 404) break; // nej er nej: prøv ikke igen
    } catch (e) { err = e.name === 'TimeoutError' ? new Error('Butikken svarede ikke i tide.') : new Error(`Ingen forbindelse til butikken (${e.cause?.code || e.message}).`); }
  }
  throw err;
}
async function page(path) {
  const html = await load(`/eu/en${path}`), m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error('Butikkens sider har fået et nyt format.');
  return { html, data: JSON.parse(m[1]) };
}
const nice = (id) => id.split('-').map((w) => ({ xg: 'XG', wan: 'WAN', dacs: 'DACs', poe: 'PoE', ptz: 'PTZ', wifi: 'WiFi' }[w] || w[0].toUpperCase() + w.slice(1))).join(' ');
const text = (h) => h.replace(/&amp;/g, '&').replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ').trim();
// Navne fra menuen (id → navn). Underkategorier står med antal, fx "Utility (20)"; navnet er stykket lige før antallet.
function linkNames(html, counted) {
  const out = {};
  for (const m of html.replace(/<script[\s\S]*?<\/script>/g, '').matchAll(/<a[^>]*href="\/eu\/en\/category\/([a-z0-9-]+)[^"/]*"[^>]*>([\s\S]*?)<\/a>/g)) {
    const t = m[2].split(/<[^>]+>/).map(text).filter(Boolean), n = t.findIndex((x) => /^\(\d+\)$/.test(x)), name = counted ? t[n - 1] : n < 0 && t[t.length - 1];
    if (name && !out[m[1]]) out[m[1]] = name.slice(0, 60);
  }
  return out;
}
const eur = (m) => (m ? m.amount / 100 : null);
// Varianterne af en vare. Engelske og andre stik udelades, når varen findes med dansk/EU-stik.
function variants(p, category) {
  const title = {}; for (const o of p.options || []) for (const v of o.values || []) title[v.id] = v.title;
  const all = (p.variants || []).filter((v) => v.isVisibleInStore !== false && v.displayPrice?.amount > 0);
  const eu = all.filter((v) => !/-(UK|US|AU|CH|JP|IN|BR|TW)$/i.test(v.sku)), use = eu.length ? eu : all;
  return use.map((v) => {
    const extra = use.length > 1 ? (v.optionValueIds || []).map((id) => title[id]).filter(Boolean).join(', ') : '';
    const base = eur(v.displayPrice), price = eur(v.displayPriceWithSurcharges) || base, reg = eur(v.displayRegularPrice);
    return { sku: v.sku, image: /^https:\/\/cdn\.ecomm\.ui\.com\//.test(p.thumbnail?.url || '') ? p.thumbnail.url : null, descr: text((p.shortDescription || '').replace(/<[^>]+>/g, '')).slice(0, 300) || null, name: (p.title || p.name) + (extra ? `, ${extra}` : ''), url: `${BASE}/eu/en/category/${category}/products/${p.slug}`, path: `/category/${category}/products/${p.slug}`,
      currency: v.displayPrice.currency, price, surcharge: price > base ? r2(price - base) : null, regular: reg ? r2(reg + price - base) : null, hasCare: !!v.hasUiCare, in_stock: v.status === 'Available',
      sold_out_on: v.status === 'Available' ? null : (v.soldOutAt || '').slice(0, 10) || null, restock_on: v.status === 'Available' ? null : (v.restockEtaAt || '').slice(0, 10) || null };
  });
}
// Produkterne under What's New på forsiden, i butikkens rækkefølge. Et kort kan også pege på en gruppe varer (tag).
async function whatsNew(home) {
  const out = [];
  for (const c of home.props?.pageProps?.whatsNewCards || []) {
    if (c.product?.slug) out.push(c.product.slug);
    else if (c.linkType === 'Tag' && /^[a-z0-9-]+$/.test(c.linkValue || '')) {
      try { for (const p of (await page(`/tags/${c.linkValue}`)).data.props.pageProps.products || []) out.push(p.slug); }
      catch (e) { console.error('UniFi-priser: en nyhed kunne ikke hentes:', e.message); }
    }
  }
  return [...new Set(out)];
}
async function crawl() {
  const home = await page('');
  const links = (h) => [...new Set([...h.matchAll(/\/eu\/en\/category\/([a-z0-9-]+)/g)].map((m) => m[1]))].filter((c) => c !== 'whats-new');
  // Samlesiderne (all-*, accessories-*) først; de dækker de fleste underkategorier
  const todo = links(home.html).sort((a, b) => Number(/^(all|accessories)-/.test(b)) - Number(/^(all|accessories)-/.test(a))), done = new Set(), items = new Map(), mains = linkNames(home.html), tree = new Map();
  let order = 0;
  for (const c of todo) {
    if (done.has(c)) continue;
    done.add(c);
    const { html, data } = await page(`/category/${c}`), names = linkNames(html, true), main = mains[c] || nice(c.replace(/^all-/, ''));
    for (const s of data.props.pageProps.subCategories || []) {
      done.add(s.id); order++;
      const sub = names[s.id] || nice(s.id), key = `${main} › ${sub}`, found = (s.products || []).flatMap((p) => variants(p, s.id));
      if (found.length) tree.set(main, (tree.get(main) || new Set()).add(sub));
      for (const v of found) {
        const i = items.get(v.sku);
        if (!i) items.set(v.sku, { ...v, main, category: sub, cat_sort: order, cats: `|${main}|${key}|` });
        else for (const k of [main, key]) if (!i.cats.includes(`|${k}|`)) i.cats += `${k}|`;
      }
    }
  }
  if (!items.size) throw new Error('Butikkens sider har fået et nyt format.');
  // UI Care: genbrug den kendte pris, når den er frisk
  const day = today(), old = new Map(db.prepare('SELECT * FROM ui_products').all().map((p) => [p.sku, p])), byPath = new Map();
  for (const i of items.values()) {
    const o = old.get(i.sku);
    if (o && !o.carried) { i.care = o.care; i.care_on = null; continue; } // føres ikke: ingen opslag
    if (!i.hasCare) { i.care = null; i.care_on = day; continue; }
    i.care = o?.care ?? null; i.care_on = o?.care_on ?? null;
    if (!o || o.price !== i.price || !o.care_on || (Date.parse(day) - Date.parse(o.care_on)) / 864e5 >= CARE_DAYS) byPath.set(i.path, [...(byPath.get(i.path) || []), i]);
  }
  let missed = 0;
  for (const [path, list] of byPath) {
    try {
      const pp = (await page(path)).data.props.pageProps, price = {};
      for (const u of pp.inlineAdditions?.serviceProducts?.uiCare || []) for (const v of u.upsellProduct?.variants || []) price[v.sku.toUpperCase()] = eur(v.displayPriceWithSurcharges) || eur(v.displayPrice);
      for (const i of list) { const c = price[`UICARE-${i.sku}`.toUpperCase()]; if (c) { i.care = c; i.care_on = day; } }
    } catch (e) { if (++missed > 10) { console.error('UniFi-priser: UI Care kunne ikke hentes:', e.message); break; } }
  }
  return { items: [...items.values()], cats: [...tree].map(([m, s]) => [m, [...s]]), news: await whatsNew(home.data) };
}
let running = null;
// Hent og gem. Flere samtidige kald deler den samme hentning.
function refresh() {
  return running ||= (async () => {
    const at = new Date().toISOString();
    try { const c = await crawl(), r = store(c.items, today(), c.news); setSetting('uistore.cats', JSON.stringify(c.cats)); setSetting('uistore.format', FORMAT); setSetting('uistore.state', JSON.stringify({ at, tried: at, day: today(), ...r })); return r; }
    catch (e) { setSetting('uistore.state', JSON.stringify({ ...state(), tried: at, error: e.message })); throw e; }
    finally { running = null; }
  })();
}
// Hver dag efter kl. 5 (og ved første start); efter en fejl prøves igen efter 3 timer
async function tick() {
  if (running || !opt().auto) return;
  const s = state();
  const old = s?.at && getSettings()['uistore.format'] !== FORMAT; // hentet af en ældre version: hent igen med det samme
  if (s?.day === today() && !s.error && !old) return;
  if (s?.at && !old && hourNow() < 5) return;
  if (s?.error && Date.now() - Date.parse(s.tried) < 3 * 36e5) return;
  await refresh();
}

module.exports = { opt, img, dkk, incVat, cost, salePrice, get, history, isNew, newest, surPct, surcharges, categories, state, list, store, variants, addToQuote, carry, refresh, tick, busy: () => !!running };
