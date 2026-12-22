// Kundeforkortelse (customers.code): erhverv får tre unikke bogstaver ud fra navnet, fx "Bager Hansen ApS" → BHA.
// Privatkunder får et kundenummer: to forbogstaver og et løbenummer, der er unikt på tværs af alle private, fx MA0001.
// Nummeret følger kunden for altid (private_no), også ved nyt navn, og bruges aldrig igen til en anden.
const { db, getSettings, setSetting } = require('./db');
require('./address'); // customers.person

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
if (!db.prepare('PRAGMA table_info(customers)').all().some((c) => c.name === 'private_no')) db.exec('ALTER TABLE customers ADD COLUMN private_no TEXT');
const isPrivateNo = (s) => /^[A-ZÆØÅ]{2}\d{4,}$/.test(clean(s));
// Forbogstav fra første og sidste navn; ét navn giver de to første bogstaver
function initials(name) {
  const words = String(name || '').toUpperCase().replace(/[^ÆØÅ]/g, (x) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '')).split(/[^A-ZÆØÅ]+/).filter(Boolean);
  return ((words.length > 1 ? words[0][0] + words[words.length - 1][0] : words[0] || '') + 'XX').slice(0, 2);
}
// Kode til en privatkunde: det nummer, kunden har eller har haft, ellers det næste ledige
function forPrivate(name, c) {
  let no = c?.private_no;
  if (!no) {
    const used = db.prepare('SELECT private_no FROM customers WHERE private_no IS NOT NULL').pluck().all().map((x) => Number(x.slice(2)));
    const n = used.reduce((a, b) => Math.max(a, b + 1), Number(getSettings()['privateno.next']) || 1);
    setSetting('privateno.next', n + 1);
    no = initials(name) + String(n).padStart(4, '0');
  }
  return { code: no, private_no: no };
}
// Giv alle kunder uden forkortelse en, og alle privatkunder et kundenummer
function fill() {
  for (const c of db.prepare('SELECT id, name, private_no FROM customers WHERE person=1 AND (private_no IS NULL OR code IS NOT private_no) ORDER BY id').all()) db.prepare('UPDATE customers SET code=@code, private_no=@private_no WHERE id=@id').run({ ...forPrivate(c.name, c), id: c.id });
  for (const c of db.prepare('SELECT id, name FROM customers WHERE code IS NULL ORDER BY id').all()) db.prepare('UPDATE customers SET code=? WHERE id=?').run(suggest(c.name, c.id), c.id);
}
fill();

module.exports = { forPrivate, isPrivateNo, initials, suggest, check, fill, candidates };
