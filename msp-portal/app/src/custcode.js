// Kundeforkortelse: tre unikke bogstaver ud fra kundenavnet, fx "Bager Hansen ApS" → BHA
const { db } = require('./db');

if (!db.prepare('PRAGMA table_info(customers)').all().some((c) => c.name === 'code')) db.exec('ALTER TABLE customers ADD COLUMN code TEXT');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS customers_code ON customers(code) WHERE code IS NOT NULL');

const LEGAL = /\b(aps|a\/s|as|i\/s|is|ivs|k\/s|p\/s|smba|amba|fmba|holding|og|&)$/i;
const clean = (s) => String(s || '').toUpperCase().replace(/[^A-ZÆØÅ0-9]/g, '');
const valid = (s) => /^[A-ZÆØÅ0-9]{3}$/.test(s);
const taken = (code, id) => !!db.prepare('SELECT 1 FROM customers WHERE code=? AND id!=?').get(code, id || 0);

// Forslag i rækkefølge: forbogstaver, så første ord + næste, så bogstaver i navnet, til sidst tal
function candidates(name) {
  let words = String(name || '').replace(/[-_.,/]+/g, ' ').split(/\s+/).filter(Boolean);
  while (words.length > 1 && LEGAL.test(words[words.length - 1])) words.pop();
  words = words.map(clean).filter(Boolean);
  if (!words.length) words = ['KUNDE'];
  const all = words.join(''), out = [];
  const add = (s) => { if (valid(s) && !out.includes(s)) out.push(s); };
  if (words.length >= 3) add(words[0][0] + words[1][0] + words[2][0]);
  if (words.length >= 2) { add(words[0][0] + words[1].slice(0, 2)); add(words[0].slice(0, 2) + words[1][0]); }
  add(all.slice(0, 3));
  // første bogstav + to senere bogstaver i rækkefølge
  for (let i = 1; i < all.length; i++) for (let j = i + 1; j < all.length; j++) add(all[0] + all[i] + all[j]);
  const base = all[0] + (all[1] || 'X');
  for (let n = 1; n <= 9; n++) add(base + n);
  for (let n = 10; n <= 99; n++) add(all[0] + n);
  return out;
}
const suggest = (name, id) => candidates(name).find((c) => !taken(c, id)) || null;
function check(code, id) {
  const c = clean(code);
  if (!valid(c)) return { ok: false, code: c, text: 'Forkortelsen skal være præcis 3 bogstaver eller tal.' };
  if (taken(c, id)) { const o = db.prepare('SELECT name FROM customers WHERE code=?').get(c); return { ok: false, code: c, text: `${c} bruges allerede af ${o.name}.` }; }
  return { ok: true, code: c, text: '' };
}
// Giv alle kunder uden forkortelse en
function fill() {
  for (const c of db.prepare('SELECT id, name FROM customers WHERE code IS NULL ORDER BY id').all()) db.prepare('UPDATE customers SET code=? WHERE id=?').run(suggest(c.name, c.id), c.id);
}
fill();

module.exports = { suggest, check, fill, candidates };
