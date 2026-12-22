// Import af gamle fakturaer fra en CSV-fil (Dinero uden API). To slags filer: Dineros posteringer, hvor kunden ikke står,
// og en almindelig fakturaliste med kunde. Rækkerne ligger i dinero_import, til der er valgt en kunde; så oprettes en faktura
// med source='dinero', som kun tæller i statistikken (ikke i fakturakørsel, eksport, rykkere eller kundeportalen).
// Fakturaer, der er lavet i Numina, går samme vej (pullNumina) med source='numina'. De følger betalingen i Numina og kan rykkes.
const { db } = require('./db');
require('./billing'); // kolonnen invoices.source
const lib = require('./lib');

db.exec(`CREATE TABLE IF NOT EXISTS dinero_import (
  id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT UNIQUE NOT NULL, number TEXT NOT NULL, date TEXT NOT NULL, text TEXT, cname TEXT,
  total REAL NOT NULL, gross REAL, paid INTEGER NOT NULL DEFAULT 1, skip INTEGER NOT NULL DEFAULT 0, dup_of INTEGER,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL, invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL)`);
for (const c of ['guid', 'contact', 'data']) if (!db.prepare('PRAGMA table_info(dinero_import)').all().some((x) => x.name === c)) db.exec(`ALTER TABLE dinero_import ADD COLUMN ${c} TEXT`); // kun fakturaer fra Numina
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

// Dineros posteringer: et bilag med omsætning er en faktura eller kreditnota. Ligner det ikke helt en faktura (ingen postering
// på tilgodehavender og en ukendt bilagstype), kommer det med alligevel med typen i teksten, så brugeren kan vælge det fra.
const isRevenue = (acc, name) => (acc >= 1000 && acc <= 1999) || (!(acc >= 2000) && /omsætning|^salg/i.test(name)) || (acc < 5000 && /^(omsætning|salg af)/i.test(name));
function postings(rows, h) {
  const col = (n) => h.indexOf(n), I = { acc: col('konto'), name: col('kontonavn'), date: col('dato'), no: col('bilag'), type: col('bilagstype'), text: col('tekst'), sum: col('beløb') };
  const by = new Map(), seen = new Map(); let bad = 0, sample = null;
  for (const r of rows) {
    const d = date(r[I.date]), n = amount(r[I.sum]), type = r[I.type] || '', text = r[I.text] || '', name = r[I.name] || '', acc = parseInt(r[I.acc], 10);
    // Oversigt til siden, når der ikke findes noget: konti og bilagstyper, ingen tekster eller beløb
    const sk = [r[I.acc], name, type].join('|'); seen.set(sk, (seen.get(sk) || 0) + 1);
    if (!d || !Number.isFinite(n)) { bad++; sample ||= `${r[I.date] || '–'} / ${String(r[I.sum] ?? '–').replace(/\d/g, '9')}`; continue; }
    if (/^primobeholdning/i.test(text)) continue;
    const no = r[I.no] && r[I.no] !== '0' ? r[I.no] : (text.match(/(?:faktura|kreditnota)\D{0,12}(\d+)/i) || [])[1] || `${d} ${text}`.trim().slice(0, 60);
    const k = [no, type, d].join('|');
    if (!by.has(k)) by.set(k, { number: no, date: d, type, text: '', rev: 0, debt: 0, hasDebt: false });
    const g = by.get(k);
    if (!g.text && text) g.text = text;
    if (isRevenue(acc, name)) g.rev -= n;
    else if (/tilgodehavende|debitor/i.test(name)) { g.debt += n; g.hasDebt = true; }
  }
  const out = []; let other = 0;
  for (const g of by.values()) {
    if (Math.abs(g.rev) < 0.005) continue;
    if (/køb/i.test(g.type)) { other++; continue; }
    const sure = g.hasDebt || /salg|faktura|kreditnota/i.test(g.type);
    out.push({ number: g.number, date: g.date, text: sure ? g.text : [g.type, g.text].filter(Boolean).join(': '), cname: null, cvr: null, total: r2(g.rev), gross: Math.abs(g.debt) > 0.005 ? r2(g.debt) : null, paid: 1 });
  }
  const accounts = [...seen].map(([k, n]) => { const [acc, name, type] = k.split('|'); return { acc, name, type, n }; }).sort((x, y) => x.acc.localeCompare(y.acc, 'da', { numeric: true })).slice(0, 60);
  return { list: out, other, bad, diag: { lines: rows.length, bad, sample, accounts } };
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
  if (!p.list.length) res.diag = p.diag || { lines: p.bad, bad: p.bad, sample: null, accounts: [] };
  const refs = db.prepare("SELECT id, dinero_ref, source, substr(created_at,1,10) d FROM invoices WHERE ((source IS NULL AND ext IS NULL) OR source='numina') AND dinero_ref IS NOT NULL").all();
  db.transaction(() => {
    for (const x of p.list) {
      const key = [x.number, x.date, x.total < 0 ? 'k' : 'f'].join('|'), old = db.prepare('SELECT * FROM dinero_import WHERE key=?').get(key), cust = guess(x, customers);
      if (old) {
        res.known++;
        if (!old.invoice_id) db.prepare('UPDATE dinero_import SET skip=0, cname=COALESCE(?,cname), customer_id=COALESCE(?,customer_id), gross=COALESCE(?,gross), paid=? WHERE id=?').run(x.cname, cust, x.gross, x.cname ? x.paid : old.paid, old.id);
        continue;
      }
      const dup = refs.find((r) => r.dinero_ref.trim() === x.number && x.total > 0 && (!r.source || r.d === x.date));
      db.prepare('INSERT INTO dinero_import(key,number,date,text,cname,total,gross,paid,customer_id,dup_of) VALUES (?,?,?,?,?,?,?,?,?,?)').run(key, x.number, x.date, x.text || null, x.cname, x.total, x.gross, x.paid, cust, dup ? dup.id : null);
      res.added++;
    }
  })();
  return res;
}

const PENDING = 'invoice_id IS NULL AND skip=0';
const pending = () => db.prepare(`SELECT * FROM dinero_import WHERE ${PENDING} ORDER BY cname IS NULL, cname, date DESC, id LIMIT ${PAGE}`).all();
const counts = () => db.prepare(`SELECT COALESCE(SUM(${PENDING}),0) pending, COALESCE(SUM(invoice_id IS NOT NULL),0) done, COALESCE(SUM(invoice_id IS NULL AND skip=1),0) skipped, COALESCE(SUM(invoice_id IS NULL AND guid IS NULL),0) clearable FROM dinero_import`).get();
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
      if (x.guid) {
        const dup = same(x, cid);
        if (dup && !b[`ok_${x.id}`]) { db.prepare('UPDATE dinero_import SET customer_id=?, dup_of=? WHERE id=?').run(cid, dup, x.id); res.dup++; continue; }
        addNumina(x, cid); res.done++; continue;
      }
      const dup = x.dup_of && db.prepare('SELECT 1 FROM invoices WHERE id=?').get(x.dup_of) ? x.dup_of : twin(x, cid);
      if (dup && !b[`ok_${x.id}`]) { db.prepare('UPDATE dinero_import SET customer_id=?, paid=?, dup_of=? WHERE id=?').run(cid, paid, dup, x.id); res.dup++; continue; }
      const id = db.prepare("INSERT INTO invoices(customer_id,period,status,total,dinero_ref,dinero_total,source,created_at) VALUES (?,?,?,?,?,?,'dinero',?)").run(cid, x.date.slice(0, 7), paid ? 'paid' : 'exported', x.total, x.number, x.gross, x.date + ' 12:00:00').lastInsertRowid;
      db.prepare("INSERT INTO invoice_lines(invoice_id,description,qty,unit,unit_price) VALUES (?,?,1,'stk.',?)").run(id, `${x.total < 0 ? 'Kreditnota' : 'Faktura'} ${x.number} fra Dinero, ${lib.fmtDate ? lib.fmtDate(x.date) : x.date}`, x.total);
      db.prepare('UPDATE dinero_import SET customer_id=?, paid=?, invoice_id=? WHERE id=?').run(cid, paid, id, x.id); res.done++;
    }
  })();
  return res;
}
// ---------- Fakturaer lavet i Numina ----------
// Samme beløb til samme kunde i samme måned, som portalen ikke selv har sendt til Numina: måske skrevet ind begge steder
const same = (x, cid) => db.prepare('SELECT id FROM invoices WHERE source IS NULL AND dinero_guid IS NULL AND customer_id=? AND ABS(total-?)<0.01 AND period=?').get(cid, x.total, x.date.slice(0, 7))?.id || null;
function addNumina(x, cid) {
  const NU = require('./numina'), r = JSON.parse(x.data), credit = x.total < 0;
  const id = db.prepare("INSERT INTO invoices(customer_id,period,status,total,dinero_ref,dinero_guid,ext,source,created_at) VALUES (?,?,?,?,?,?,'numina','numina',?)").run(cid, x.date.slice(0, 7), credit ? 'paid' : 'exported', x.total, x.number, x.guid, x.date + ' 12:00:00').lastInsertRowid;
  const line = db.prepare('INSERT INTO invoice_lines(invoice_id,description,qty,unit,unit_price,discount) VALUES (?,?,?,?,?,?)'), unit = Object.fromEntries(Object.entries(NU.UNIT).map(([k, v]) => [v, k]));
  const lines = (r.items || []).map((l) => ({ description: l.description || 'Linje', qty: Number(l.quantity), unit: unit[l.unit] || 'stk.', unit_price: Number(l.unit_price), discount: Number(l.discount_percent) || 0 }));
  // Linjerne bruges kun, når de giver fakturaens beløb (ikke ved kreditnotaer, anden valuta og fakturaer flyttet fra et andet program)
  if (!credit && lines.length && Math.abs(lines.reduce((a, l) => a + require('./billing').net(l), 0) - x.total) < 0.02) for (const l of lines) line.run(id, l.description, l.qty, l.unit, l.unit_price, l.discount);
  else line.run(id, `${credit ? 'Kreditnota' : 'Faktura'} ${x.number} fra Numina`, 1, 'stk.', x.total, 0);
  if (!credit) NU.save({ id }, r);
  db.prepare('UPDATE dinero_import SET customer_id=?, invoice_id=? WHERE id=?').run(cid, id, x.id);
  // Husk koblingen, så kundens næste faktura kommer ind af sig selv
  if (x.contact) db.prepare('UPDATE customers SET numina_contact=COALESCE(numina_contact, ?) WHERE id=?').run(x.contact, cid);
}
async function pullNumina() {
  const NU = require('./numina'), res = { added: 0, waiting: 0 }, contacts = new Map();
  const known = new Set([...db.prepare("SELECT dinero_guid g FROM invoices WHERE ext='numina'").all(), ...db.prepare('SELECT guid g FROM dinero_import WHERE guid IS NOT NULL').all()].map((x) => x.g));
  const fresh = (await NU.booked()).filter((r) => !known.has(r.id) && date(r.issue_date));
  for (const r of fresh) if (r.contact_id && !contacts.has(r.contact_id)) contacts.set(r.contact_id, await NU.contact(r.contact_id).catch((e) => { if (e.status !== 404) throw e; return null; }));
  const customers = db.prepare('SELECT id, name, cvr, numina_contact FROM customers').all().map((c) => ({ ...c, n: norm(c.name) }));
  db.transaction(() => {
    for (const r of fresh) {
      if (db.prepare("SELECT 1 FROM invoices WHERE ext='numina' AND dinero_guid=?").get(r.id)) continue;
      const credit = r.type === 'creditNote', number = String(r.invoice_number), d = date(r.issue_date), rate = r.currency && r.currency !== 'DKK' ? Number(r.currency_rate) || 1 : 1;
      const total = r2(Math.abs(Number(r.subtotal) || 0) * rate * (credit ? -1 : 1));
      // Flyttet til Numina fra Dinero, og allerede i portalen
      if (r.imported_from && (db.prepare('SELECT 1 FROM dinero_import WHERE guid IS NULL AND key=?').get([number, d, credit ? 'k' : 'f'].join('|')) || (!credit && db.prepare('SELECT 1 FROM invoices WHERE ext IS NULL AND source IS NULL AND dinero_ref=? AND ABS(total-?)<0.01').get(number, total)))) continue;
      const ct = contacts.get(r.contact_id), linked = customers.filter((c) => r.contact_id && c.numina_contact === r.contact_id);
      const cid = linked.length === 1 ? linked[0].id : guess({ cname: r.contact_name || ct?.name, cvr: ct?.cvr ? String(ct.cvr) : null }, customers);
      const id = db.prepare('INSERT OR IGNORE INTO dinero_import(key,number,date,cname,total,paid,customer_id,guid,contact,data) VALUES (?,?,?,?,?,1,?,?,?,?)').run('numina|' + r.id, number, d, r.contact_name || ct?.name || null, total, cid, r.id, r.contact_id || null, JSON.stringify(r)).lastInsertRowid;
      const x = db.prepare('SELECT * FROM dinero_import WHERE guid=? AND id=?').get(r.id, id);
      if (!x) continue;
      const dup = cid && same(x, cid);
      if (cid && !dup) { addNumina(x, cid); res.added++; }
      else { if (dup) db.prepare('UPDATE dinero_import SET dup_of=? WHERE id=?').run(dup, x.id); res.waiting++; }
    }
  })();
  return res;
}
const waiting = () => db.prepare(`SELECT COUNT(*) n FROM dinero_import WHERE guid IS NOT NULL AND ${PENDING}`).get().n;
const clear = () => db.prepare('DELETE FROM dinero_import WHERE guid IS NULL AND invoice_id IS NULL').run().changes;
// Fortryd én importeret faktura; den kommer tilbage på listen, så en anden kunde kan vælges
const undo = (id) => db.transaction(() => {
  const x = db.prepare('SELECT * FROM dinero_import WHERE invoice_id=?').get(id);
  if (x?.contact) db.prepare('UPDATE customers SET numina_contact=NULL, numina_sent=NULL WHERE id=? AND numina_contact=?').run(x.customer_id, x.contact);
  if (x) db.prepare('UPDATE dinero_import SET customer_id=NULL WHERE id=?').run(x.id);
  return db.prepare("DELETE FROM invoices WHERE id=? AND source IN ('dinero','numina')").run(id).changes;
})();

module.exports = { PAGE, parse, stage, pending, counts, commit, clear, undo, pullNumina, waiting };
