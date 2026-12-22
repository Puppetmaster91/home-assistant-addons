// Import af gamle fakturaer fra en CSV-fil (Dinero uden API). To slags filer: Dineros posteringer, hvor kunden ikke står,
// og en almindelig fakturaliste med kunde. Rækkerne ligger i dinero_import, til der er valgt en kunde; så oprettes en faktura
// med source='dinero', som kun tæller i statistikken (ikke i fakturakørsel, eksport, rykkere eller kundeportalen).
const { db } = require('./db');
require('./billing'); // kolonnen invoices.source
const lib = require('./lib');

db.exec(`CREATE TABLE IF NOT EXISTS dinero_import (
  id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT UNIQUE NOT NULL, number TEXT NOT NULL, date TEXT NOT NULL, text TEXT, cname TEXT,
  total REAL NOT NULL, gross REAL, paid INTEGER NOT NULL DEFAULT 1, skip INTEGER NOT NULL DEFAULT 0, dup_of INTEGER,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL, invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL)`);
const PAGE = 100;
const r2 = (n) => Math.round(n * 100) / 100;

const decode = (buf) => { const t = buf.toString('utf8'); return (t.includes('\uFFFD') ? buf.toString('latin1') : t).replace(/^\uFEFF/, ''); };
function csv(text) {
  const head = text.split(/\r?\n/).slice(0, 5).join('\n'), n = (c) => head.split(c).length;
  const sep = [';', '\t', ','].sort((a, b) => n(b) - n(a))[0], rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; }
    else if (ch === '"' && !cell) q = true;
    else if (ch === sep) { row.push(cell.trim()); cell = ''; }
    else if (ch === '\n') { row.push(cell.trim()); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  if (cell || row.length) { row.push(cell.trim()); rows.push(row); }
  return rows.filter((r) => r.some(Boolean));
}
function amount(v) {
  let t = String(v ?? '').replace(/\s|kr\.?|DKK/gi, '').replace(/^\u2212/, '-');
  if (t.includes(',')) t = t.lastIndexOf('.') > t.lastIndexOf(',') ? t.replace(/,/g, '') : t.replace(/\./g, '').replace(',', '.');
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
  return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
}
function date(v) {
  const t = String(v || '').trim();
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/), a = m && [m[1], m[2], m[3]];
  if (!a) { m = t.match(/^(\d{1,2})[-./](\d{1,2})[-./](\d{4})/); a = m && [m[3], m[2], m[1]]; }
  if (!a) return null;
  const d = `${a[0]}-${a[1].padStart(2, '0')}-${a[2].padStart(2, '0')}`, x = new Date(d + 'T12:00:00Z');
  return !isNaN(x) && x.toISOString().slice(0, 10) === d ? d : null;
}

// Dineros posteringer: et bilag med omsætning (konto 1000-1999) og en postering på tilgodehavender er en faktura eller kreditnota
function postings(rows, h) {
  const col = (n) => h.indexOf(n), I = { acc: col('konto'), name: col('kontonavn'), date: col('dato'), no: col('bilag'), type: col('bilagstype'), text: col('tekst'), sum: col('beløb') };
  const by = new Map(); let bad = 0;
  for (const r of rows) {
    const d = date(r[I.date]), n = amount(r[I.sum]), no = r[I.no];
    if (!d || !Number.isFinite(n)) { bad++; continue; }
    if (!no || no === '0') continue; // primobeholdning
    const type = r[I.type] || '', k = [no, type, d].join('|');
    if (!by.has(k)) by.set(k, { number: no, date: d, type, text: '', rev: 0, debt: 0, hasDebt: false });
    const g = by.get(k), acc = Number(r[I.acc]);
    if (!g.text && r[I.text]) g.text = r[I.text];
    if (acc >= 1000 && acc <= 1999) g.rev -= n;
    else if (/tilgodehavende|debitor/i.test(r[I.name] || '')) { g.debt += n; g.hasDebt = true; }
  }
  const out = []; let other = 0;
  for (const g of by.values()) {
    if (Math.abs(g.rev) < 0.005) continue;
    if (/køb|betaling/i.test(g.type) || !(g.hasDebt || /salg|faktura|kreditnota/i.test(g.type))) { other++; continue; }
    out.push({ number: g.number, date: g.date, text: g.text, cname: null, cvr: null, total: r2(g.rev), gross: Math.abs(g.debt) > 0.005 ? r2(g.debt) : null, paid: 1 });
  }
  return { list: out, other, bad };
}
// En liste med én række pr. faktura
const NAMES = { number: /^(faktura|fakturanr\.?|fakturanummer|nummer|nr\.?)$/, date: /^(dato|fakturadato)$/, cname: /^(kunde|kundenavn|kontakt|kontaktnavn)$/, cvr: /^cvr/, total: /^(beløb|total)?\s*(ekskl\.?|uden|excl\.?)\s*moms$|^beløb$/, gross: /(inkl\.?|med|incl\.?)\s*moms$/, paid: /^(betalt|status)$/, text: /^(tekst|beskrivelse)$/ };
function plain(rows, h) {
  const I = Object.fromEntries(Object.entries(NAMES).map(([k, re]) => [k, h.findIndex((x) => re.test(x))])), list = []; let bad = 0;
  const v = (r, k) => (I[k] >= 0 ? r[I[k]] || '' : '');
  for (const r of rows) {
    const d = date(v(r, 'date')), total = amount(v(r, 'total')), number = v(r, 'number').replace(/^#/, ''), gross = amount(v(r, 'gross'));
    if (!d || !number || !Number.isFinite(total) || Math.abs(total) < 0.005) { bad++; continue; }
    list.push({ number, date: d, text: v(r, 'text'), cname: v(r, 'cname') || null, cvr: v(r, 'cvr').replace(/\D/g, '') || null, total: r2(total), gross: Number.isFinite(gross) ? r2(gross) : null,
      paid: /^(nej|ubetalt|ikke betalt|sendt|bogført|forfalden|booked|overdue|0|false|no)$/i.test(v(r, 'paid')) ? 0 : 1 });
  }
  return { list, other: 0, bad };
}
function parse(buf) {
  const rows = csv(decode(buf));
  for (let i = 0; i < Math.min(rows.length, 5); i++) {
    const h = rows[i].map((x) => x.toLowerCase()), has = (...n) => n.every((x) => h.includes(x));
    if (has('konto', 'kontonavn', 'dato', 'bilag', 'bilagstype', 'beløb')) return postings(rows.slice(i + 1), h);
    if (['number', 'date', 'total'].every((k) => h.some((x) => NAMES[k].test(x)))) return plain(rows.slice(i + 1), h);
  }
  return null;
}

// Gæt kunden ud fra CVR, navn eller et kundenavn i posteringens tekst. Brugeren bekræfter altid.
const norm = (s) => ` ${String(s || '').toLowerCase().replace(/\b(aps|a\/s|ivs|i\/s|p\/s|k\/s)(?=\s|$|[,.])/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `;
function guess(x, customers) {
  const one = (l) => (l.length === 1 ? l[0].id : null), n = norm(x.cname), t = norm(x.text);
  return (x.cvr && one(customers.filter((c) => c.cvr && c.cvr.replace(/\D/g, '') === x.cvr))) || (n.trim() && one(customers.filter((c) => c.n === n)))
    || (t.trim() && one(customers.filter((c) => c.n.trim().length >= 4 && t.includes(c.n)))) || null;
}
// Læg filens fakturaer på listen. Den samme fil kan lægges ind igen; en fakturaliste kan sætte navne på posteringerne.
function stage(buf) {
  const p = parse(buf);
  if (!p) throw new Error('Filen kan ikke genkendes. Brug posteringerne fra Dinero som CSV eller en liste med kolonnerne Fakturanr., Dato, Kunde og Beløb ekskl. moms.');
  const customers = db.prepare('SELECT id, name, cvr FROM customers').all().map((c) => ({ ...c, n: norm(c.name) })), res = { added: 0, known: 0, other: p.other, bad: p.bad };
  const refs = db.prepare("SELECT id, dinero_ref FROM invoices WHERE source IS NULL AND dinero_ref IS NOT NULL").all();
  db.transaction(() => {
    for (const x of p.list) {
      const key = [x.number, x.date, x.total < 0 ? 'k' : 'f'].join('|'), old = db.prepare('SELECT * FROM dinero_import WHERE key=?').get(key), cust = guess(x, customers);
      if (old) {
        res.known++;
        if (!old.invoice_id) db.prepare('UPDATE dinero_import SET skip=0, cname=COALESCE(?,cname), customer_id=COALESCE(?,customer_id), gross=COALESCE(?,gross), paid=? WHERE id=?').run(x.cname, cust, x.gross, x.cname ? x.paid : old.paid, old.id);
        continue;
      }
      const dup = refs.find((r) => r.dinero_ref.trim() === x.number && x.total > 0);
      db.prepare('INSERT INTO dinero_import(key,number,date,text,cname,total,gross,paid,customer_id,dup_of) VALUES (?,?,?,?,?,?,?,?,?,?)').run(key, x.number, x.date, x.text || null, x.cname, x.total, x.gross, x.paid, cust, dup ? dup.id : null);
      res.added++;
    }
  })();
  return res;
}

const PENDING = 'invoice_id IS NULL AND skip=0';
const pending = () => db.prepare(`SELECT * FROM dinero_import WHERE ${PENDING} ORDER BY cname IS NULL, cname, date DESC, id LIMIT ${PAGE}`).all();
const counts = () => db.prepare(`SELECT COALESCE(SUM(${PENDING}),0) pending, COALESCE(SUM(invoice_id IS NOT NULL),0) done, COALESCE(SUM(invoice_id IS NULL AND skip=1),0) skipped FROM dinero_import`).get();
// En faktura fra portalen med samme kunde og beløb i samme eller nærmeste måned er sandsynligvis den samme
function twin(x, cid) {
  const [y, m] = x.date.split('-').map(Number), near = [-1, 0, 1].map((k) => new Date(Date.UTC(y, m - 1 + k, 1)).toISOString().slice(0, 7));
  return db.prepare('SELECT id FROM invoices WHERE source IS NULL AND customer_id=? AND ABS(total-?)<0.01 AND period IN (?,?,?)').get(cid, x.total, ...near)?.id || null;
}
// Gem valgene fra siden: c_<id> = kunde-id, tom (vent) eller 'skip'; u_<id> = ikke betalt; ok_<id> = importér, selv om den ligner en anden
function commit(b) {
  const res = { done: 0, dup: 0, skipped: 0 };
  db.transaction(() => {
    for (const x of pending()) {
      const v = b[`c_${x.id}`];
      if (v === undefined) continue;
      if (v === 'skip') { db.prepare('UPDATE dinero_import SET skip=1 WHERE id=?').run(x.id); res.skipped++; continue; }
      const cid = Number(v), paid = x.total < 0 || !b[`u_${x.id}`] ? 1 : 0;
      if (!cid || !db.prepare('SELECT 1 FROM customers WHERE id=?').get(cid)) { db.prepare('UPDATE dinero_import SET customer_id=NULL, paid=? WHERE id=?').run(paid, x.id); continue; }
      const dup = x.dup_of && db.prepare('SELECT 1 FROM invoices WHERE id=?').get(x.dup_of) ? x.dup_of : twin(x, cid);
      if (dup && !b[`ok_${x.id}`]) { db.prepare('UPDATE dinero_import SET customer_id=?, paid=?, dup_of=? WHERE id=?').run(cid, paid, dup, x.id); res.dup++; continue; }
      const id = db.prepare("INSERT INTO invoices(customer_id,period,status,total,dinero_ref,dinero_total,source,created_at) VALUES (?,?,?,?,?,?,'dinero',?)").run(cid, x.date.slice(0, 7), paid ? 'paid' : 'exported', x.total, x.number, x.gross, x.date + ' 12:00:00').lastInsertRowid;
      db.prepare("INSERT INTO invoice_lines(invoice_id,description,qty,unit,unit_price) VALUES (?,?,1,'stk.',?)").run(id, `${x.total < 0 ? 'Kreditnota' : 'Faktura'} ${x.number} fra Dinero, ${lib.fmtDate ? lib.fmtDate(x.date) : x.date}`, x.total);
      db.prepare('UPDATE dinero_import SET customer_id=?, paid=?, invoice_id=? WHERE id=?').run(cid, paid, id, x.id); res.done++;
    }
  })();
  return res;
}
const clear = () => db.prepare('DELETE FROM dinero_import WHERE invoice_id IS NULL').run().changes;
// Fortryd én importeret faktura; den kommer tilbage på listen, så en anden kunde kan vælges
const undo = (id) => db.prepare("DELETE FROM invoices WHERE id=? AND source='dinero'").run(id).changes;

module.exports = { PAGE, parse, stage, pending, counts, commit, clear, undo };
