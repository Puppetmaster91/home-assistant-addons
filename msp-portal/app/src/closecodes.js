// Lukkekoder som en liste pr. sagstype: tilføj, ret, skjul/vis og slet. Sagen gemmer kodens tekst (tickets.close_code).
// En kode, der er brugt på sager, kan kun skjules. Omdøbes den, følger sagerne med, så optællinger passer.
const { db, getSettings, setSetting } = require('./db');
const K = require('./cases');

db.exec(`
CREATE TABLE IF NOT EXISTS close_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, label TEXT NOT NULL, hidden INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0, UNIQUE(kind, label)
);
`);
const ins = db.prepare('INSERT OR IGNORE INTO close_codes(kind,label,sort) VALUES (?,?,?)');
// Første gang: den liste, der gælder i dag (egen liste fra Indstillinger, ellers standardlisten)
{ const s = getSettings();
  if (!s['closecodes.seeded']) db.transaction(() => {
    for (const k of Object.keys(K.KINDS)) { const own = K.parseCodes(s['close_codes_' + k]); (own.length ? own : K.CLOSE_CODES[k] || []).forEach((l, i) => ins.run(k, l, i + 1)); }
    setSetting('closecodes.seeded', '1');
  })(); }

// Koder, portalen selv sætter, må ikke omdøbes, for så ville nye sager få den gamle tekst
const isSystem = (c) => Object.values(K.AUTO_CLOSE).includes(c.label) || (c.kind === 'change' && c.label === 'Afvist');
const used = (c) => db.prepare('SELECT COUNT(*) n FROM tickets WHERE kind=? AND close_code=?').get(c.kind, c.label).n;
const get = (id) => db.prepare('SELECT * FROM close_codes WHERE id=?').get(id);
const list = (kind) => db.prepare('SELECT * FROM close_codes WHERE kind=? ORDER BY hidden, sort, id').all(kind).map((c) => ({ ...c, used: used(c), system: isSystem(c) }));
const visible = (kind) => db.prepare('SELECT label FROM close_codes WHERE kind=? AND hidden=0 ORDER BY sort, id').all(kind).map((c) => c.label);
const missing = (kind) => { const have = new Set(db.prepare('SELECT label FROM close_codes WHERE kind=?').all(kind).map((c) => c.label)); return (K.CLOSE_CODES[kind] || []).filter((l) => !have.has(l)); };
const same = (kind, label, id = 0) => db.prepare('SELECT * FROM close_codes WHERE kind=? AND id!=?').all(kind, id).find((c) => c.label.toLowerCase() === label.toLowerCase());
const clean = (v) => { const l = String(v || '').replace(/\s+/g, ' ').trim().slice(0, 100); if (!l) throw new Error('Skriv en lukkekode.'); return l; };
const nextSort = (kind) => db.prepare('SELECT COALESCE(MAX(sort),0)+1 n FROM close_codes WHERE kind=?').get(kind).n;
const lastVisible = (c) => { if (!c.hidden && visible(c.kind).length < 2) throw new Error('Der skal være mindst én synlig lukkekode pr. sagstype.'); };

function add(kind, v) {
  if (!K.KINDS[kind]) throw new Error('Ukendt sagstype.');
  const label = clean(v), dup = same(kind, label);
  if (dup) throw new Error(dup.hidden ? `"${dup.label}" findes allerede, men er skjult. Tryk Vis for at bruge den igen.` : `"${dup.label}" findes allerede.`);
  ins.run(kind, label, nextSort(kind));
  return label;
}
function rename(id, v) {
  const c = get(id), label = clean(v);
  if (label === c.label) return c;
  if (isSystem(c)) throw new Error('Koden bruges af portalen selv og kan ikke omdøbes. Du kan skjule den.');
  if (same(c.kind, label, c.id)) throw new Error(`"${label}" findes allerede.`);
  db.transaction(() => {
    db.prepare('UPDATE close_codes SET label=? WHERE id=?').run(label, c.id);
    db.prepare('UPDATE tickets SET close_code=? WHERE kind=? AND close_code=?').run(label, c.kind, c.label);
    db.prepare('UPDATE case_templates SET close_code=? WHERE kind=? AND close_code=?').run(label, c.kind, c.label); // svarbiblioteket (src/templates.js)
  })();
  return { ...c, label };
}
function setHidden(id, hidden) { const c = get(id); if (hidden) lastVisible(c); db.prepare('UPDATE close_codes SET hidden=? WHERE id=?').run(hidden ? 1 : 0, id); }
function remove(id) {
  const c = get(id);
  if (used(c)) throw new Error('Koden er brugt på sager og kan kun skjules.');
  lastVisible(c);
  db.prepare('DELETE FROM close_codes WHERE id=?').run(id);
}
// Standardkoder, der ikke er på listen (fx fordi listen tidligere blev overskrevet)
function addMissing(kind) { const m = missing(kind); for (const l of m) if (!same(kind, l)) ins.run(kind, l, nextSort(kind)); return m.length; }

module.exports = { get, list, visible, missing, add, rename, setHidden, remove, addMissing };
