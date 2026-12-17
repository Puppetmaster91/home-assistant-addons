// Vidensbase: artikler til internt brug eller til kunderne (alle eller én kunde).
const { db } = require('./db');
const W = require('./website');

db.exec(`
CREATE TABLE IF NOT EXISTS kb_articles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '', category TEXT, tags TEXT,
  customer_id INTEGER REFERENCES customers(id) ON DELETE CASCADE, -- null = gælder alle kunder
  visibility TEXT NOT NULL DEFAULT 'internal', -- internal|customer
  views INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id), updated_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_kb_cust ON kb_articles(customer_id);
`);

// Et par eksempler i en ny installation
if (!db.prepare('SELECT 1 FROM kb_articles LIMIT 1').get() && db.prepare('SELECT 1 FROM customers LIMIT 1').get()) {
  const ins = db.prepare('INSERT INTO kb_articles(title,body,category,tags,visibility) VALUES (?,?,?,?,?)');
  ins.run('Sådan glemmer du et WiFi-netværk og forbinder igen', '## iPhone og iPad\n- Åbn Indstillinger → Wi-Fi\n- Tryk på (i) ud for netværket og vælg Glem dette netværk\n- Vælg netværket igen og skriv koden\n\n## Windows\n- Klik på WiFi-ikonet, højreklik på netværket og vælg Glem\n- Forbind igen\n\nVirker det stadig ikke for flere brugere, så opret en supportsag.', 'WiFi', 'wifi trådløs forbind glem', 'customer');
  ins.run('Printer kan ikke findes på netværket', 'Prøv i denne rækkefølge:\n- Sluk printeren i 30 sekunder og tænd den igen\n- Tjek at printeren er på samme netværk som computeren (ikke gæste-WiFi)\n- Tilføj printeren igen under Printere og scannere\n\nHjælper det ikke, så opret en sag og skriv printerens model.', 'Printer', 'printer print udskriv', 'customer');
  ins.run('Fast IP til printer på UniFi', '## Fremgangsmåde\n- UniFi Network → Client Devices → printeren\n- Settings → Fixed IP Address, vælg en adresse uden for DHCP-puljen\n- Genstart printeren\n\n```\nping 192.168.1.20\n```\nOpdatér printeren på klienterne, hvis den var tilføjet med den gamle IP.', 'Printer', 'unifi fast ip dhcp reservation', 'internal');
}

const VIS = { internal: 'Kun internt', customer: 'Synlig for kunden' };

// Formatering som på hjemmesiden, plus overskrifter (## ) og kodeblokke (```)
// Billeder: en linje med ![tekst](/files/ID) viser et billede, der er uploadet til artiklen
const IMG = /^!\[([^\]]*)\]\(\/files\/(\d+)\)\s*$/;
function render(src, kbId = null) {
  const A = require('./attachments');
  const out = [];
  String(src || '').replace(/\r/g, '').split(/^```[^\n]*\n([\s\S]*?)^```\s*$/m).forEach((part, i) => {
    if (i % 2) { out.push(`<pre class="kbcode">${W.esc(part.replace(/\n$/, ''))}</pre>`); return; }
    let buf = [];
    const flush = () => { if (buf.length) out.push(W.rich(buf.join('\n'))); buf = []; };
    for (const line of part.split('\n')) {
      const h = line.match(/^(#{1,3})\s+(.+)$/), im = line.match(IMG);
      const att = im && A.get(Number(im[2]));
      if (im) { flush(); if (att && att.kb_id === kbId && A.isImage(att)) out.push(`<figure class="kbimg"><a href="/files/${att.id}" target="_blank" rel="noopener"><img src="/files/${att.id}" alt="${W.esc(im[1])}" loading="lazy"></a>${im[1] ? `<figcaption>${W.esc(im[1])}</figcaption>` : ''}</figure>`); }
      else if (h) { flush(); out.push(`<h${h[1].length + 1}>${W.esc(h[2])}</h${h[1].length + 1}>`); } else buf.push(line);
    }
    flush();
  });
  return out.join('');
}

const words = (s) => [...new Set(String(s || '').toLowerCase().match(/[\p{L}\d]{3,}/gu) || [])];
const STOP = new Set(['ikke', 'der', 'det', 'den', 'som', 'med', 'til', 'for', 'har', 'kan', 'virker', 'og', 'på', 'the', 'and', 'efter', 'eller', 'hvordan', 'skal']);

// Søg: alle ord skal findes i titel, tags, kategori eller tekst. Rangér titeltræf først.
function search({ q = '', customerId = null, category = null, portal = false, limit = 200 } = {}) {
  const where = [], args = [];
  if (portal) { where.push("a.visibility='customer' AND (a.customer_id IS NULL OR a.customer_id=?)"); args.push(customerId); }
  else if (customerId) { where.push('(a.customer_id IS NULL OR a.customer_id=?)'); args.push(customerId); }
  if (category) { where.push('a.category=?'); args.push(category); }
  const ws = words(q);
  for (const w of ws) { where.push("lower(a.title||' '||coalesce(a.tags,'')||' '||coalesce(a.category,'')||' '||a.body) LIKE ?"); args.push('%' + w + '%'); }
  const rows = db.prepare(`SELECT a.*, c.name cname, u.name uname FROM kb_articles a LEFT JOIN customers c ON c.id=a.customer_id LEFT JOIN users u ON u.id=a.updated_by
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY a.updated_at DESC LIMIT ${Number(limit) || 200}`).all(...args);
  if (ws.length) rows.sort((x, y) => ws.filter((w) => y.title.toLowerCase().includes(w)).length - ws.filter((w) => x.title.toLowerCase().includes(w)).length);
  return rows;
}

// Forslag til en sag: artikler, hvor flest ord fra emnet går igen (mindst to ord, eller ét i titlen)
function suggest(text, customerId, { portal = false, limit = 3 } = {}) {
  const ws = words(text).filter((w) => !STOP.has(w));
  if (!ws.length) return [];
  const pool = search({ customerId, portal, limit: 1000 });
  return pool.map((a) => {
    const t = a.title.toLowerCase(), all = (a.title + ' ' + (a.tags || '') + ' ' + a.body).toLowerCase();
    const inTitle = ws.filter((w) => t.includes(w)).length, inAll = ws.filter((w) => all.includes(w)).length;
    return { a, score: inTitle * 3 + inAll + (a.customer_id ? 1 : 0), ok: inTitle >= 1 || inAll >= 2 };
  }).filter((x) => x.ok).sort((x, y) => y.score - x.score).slice(0, limit).map((x) => x.a);
}

const categories = () => db.prepare('SELECT category, COUNT(*) n FROM kb_articles WHERE category IS NOT NULL AND category<>\'\' GROUP BY category ORDER BY category').all();

// Til AI-supporten: kundesynlige artikler, kort
function forAi(customerId, text) {
  const hits = suggest(text, customerId, { portal: true, limit: 3 });
  return hits.map((a) => `### ${a.title}\n${a.body.slice(0, 1500)}`).join('\n\n');
}

// Filer, der ikke allerede vises som billede i teksten
function extraFiles(a) {
  const used = new Set([...String(a.body || '').matchAll(/!\[[^\]]*\]\(\/files\/(\d+)\)/g)].map((m) => Number(m[1])));
  return require('./attachments').forKb(a.id).filter((f) => !used.has(f.id));
}
module.exports = { extraFiles, VIS, render, search, suggest, categories, forAi };
