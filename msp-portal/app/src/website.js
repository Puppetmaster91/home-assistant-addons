// Hjemmesiden: sider i menuen, opbygget af blokke (topbillede, tekst, billede, tekst og billede, kort, pakker, kontaktformular)
const fs = require('fs');
const path = require('path');
const { db, DATA_DIR } = require('./db');

const MEDIA = path.join(DATA_DIR, 'site');
fs.mkdirSync(MEDIA, { recursive: true });

db.exec(`
CREATE TABLE IF NOT EXISTS site_pages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT UNIQUE NOT NULL, title TEXT NOT NULL, nav_title TEXT,
  in_nav INTEGER NOT NULL DEFAULT 1, sort INTEGER NOT NULL DEFAULT 0, published INTEGER NOT NULL DEFAULT 1, is_home INTEGER NOT NULL DEFAULT 0,
  description TEXT, updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS site_blocks (
  id INTEGER PRIMARY KEY AUTOINCREMENT, page_id INTEGER NOT NULL REFERENCES site_pages(id) ON DELETE CASCADE,
  pos INTEGER NOT NULL DEFAULT 0, type TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}'
);
`);

// Bloktyper og deres felter: [navn, label, type]
const BLOCKS = {
  hero: { name: 'Topbillede', fields: [['title', 'Overskrift', 'text'], ['text', 'Tekst', 'area'], ['button', 'Knaptekst', 'text'], ['link', 'Knappen linker til', 'text'], ['image', 'Baggrundsbillede (valgfrit)', 'image']] },
  text: { name: 'Tekst', fields: [['title', 'Overskrift', 'text'], ['body', 'Tekst', 'area']] },
  textimage: { name: 'Tekst og billede', fields: [['title', 'Overskrift', 'text'], ['body', 'Tekst', 'area'], ['image', 'Billede', 'image'], ['alt', 'Billedtekst til skærmlæsere', 'text'], ['side', 'Billedet står til', 'side']] },
  image: { name: 'Billede', fields: [['image', 'Billede', 'image'], ['alt', 'Billedtekst til skærmlæsere', 'text'], ['caption', 'Billedtekst under billedet', 'text'], ['wide', 'Fuld bredde', 'bool']] },
  cards: { name: 'Kort i kolonner', fields: [['title', 'Overskrift', 'text'], ['items', 'Kort (ét pr. linje: Titel | tekst)', 'area']] },
  packages: { name: 'Pakker og priser', fields: [['title', 'Overskrift', 'text']] },
  contact: { name: 'Kontaktformular', fields: [['title', 'Overskrift', 'text'], ['text', 'Tekst over formularen', 'area']] },
  button: { name: 'Knap', fields: [['button', 'Knaptekst', 'text'], ['link', 'Linker til', 'text']] },
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Kun sikre links: /sti, #anker, https://, http://, mailto: og tel:
const safeUrl = (u) => { const s = String(u || '').trim(); return /^(\/(?!\/)|#|https?:\/\/|mailto:|tel:)/i.test(s) ? s : ''; };
// Simpel formatering: **fed**, *kursiv*, [tekst](link), "- " punkter, tom linje = nyt afsnit
function rich(src) {
  const inline = (t) => esc(t)
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, txt, url) => { const u = safeUrl(url.replace(/&amp;/g, '&')); return u ? `<a href="${esc(u)}"${/^https?:/i.test(u) ? ' target="_blank" rel="noopener"' : ''}>${txt}</a>` : txt; });
  return String(src || '').replace(/\r/g, '').split(/\n{2,}/).map((p) => {
    const lines = p.split('\n').filter((l) => l.trim());
    if (!lines.length) return '';
    if (lines.every((l) => /^\s*[-•]\s+/.test(l))) return '<ul>' + lines.map((l) => '<li>' + inline(l.replace(/^\s*[-•]\s+/, '')) + '</li>').join('') + '</ul>';
    return '<p>' + lines.map(inline).join('<br>') + '</p>';
  }).join('');
}

const slugify = (s) => String(s || '').toLowerCase().replace(/æ/g, 'ae').replace(/ø/g, 'oe').replace(/å/g, 'aa').normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'side';
const pages = () => db.prepare('SELECT * FROM site_pages ORDER BY is_home DESC, sort, id').all();
const nav = () => db.prepare('SELECT * FROM site_pages WHERE in_nav=1 AND published=1 ORDER BY is_home DESC, sort, id').all();
const blocks = (pid) => db.prepare('SELECT * FROM site_blocks WHERE page_id=? ORDER BY pos, id').all(pid).map((b) => ({ ...b, d: JSON.parse(b.data || '{}') }));
const home = () => db.prepare('SELECT * FROM site_pages WHERE is_home=1').get();
const url = (p) => (p.is_home ? '/' : '/side/' + p.slug);

// Første gang: forsiden bygges som den gamle faste forside
if (!db.prepare('SELECT 1 FROM site_pages LIMIT 1').get()) {
  const id = db.prepare("INSERT INTO site_pages(slug,title,nav_title,is_home,sort) VALUES ('forside','Forside','Forside',1,0)").run().lastInsertRowid;
  const add = db.prepare('INSERT INTO site_blocks(page_id,pos,type,data) VALUES (?,?,?,?)');
  add.run(id, 1, 'hero', JSON.stringify({ title: 'Stabilt netværk, uden at du skal tænke på det', text: 'Vi drifter og overvåger netværk for små virksomheder og private, primært på Ubiquiti UniFi og TP-Link Omada. Vi ser det, når noget går ned, ofte før du gør.', button: 'Kontakt os', link: '#kontakt' }));
  add.run(id, 2, 'packages', JSON.stringify({ title: 'Vores pakker' }));
  add.run(id, 3, 'contact', JSON.stringify({ title: 'Kontakt os', text: '' }));
}

module.exports = { MEDIA, BLOCKS, esc, safeUrl, rich, slugify, pages, nav, blocks, home, url };
