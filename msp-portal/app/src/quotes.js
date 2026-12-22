// Tilbud: linjetyper (engangsbeløb, timer til timepris, abonnement, klippekort), afsendelse til kundeportalen,
// kundens godkendelse eller afvisning, og omdannelse af et godkendt tilbud til fakturering:
// engangsbeløb og timer → materialer på næste faktura, abonnementer → subscriptions, klippekort → hour_cards.
const { db, getSettings } = require('./db');
const lib = require('./lib');
const SUBS = require('./subscriptions');
const HC = require('./hourcards');
const SV = require('./services');

const has = (t, c) => db.prepare(`PRAGMA table_info(${t})`).all().some((x) => x.name === c);
for (const [c, d] of [['hourly_rate', 'REAL'], ['bill_once', "TEXT NOT NULL DEFAULT 'accept'"], ['sent_at', 'TEXT'], ['decided_at', 'TEXT'], ['decided_by', 'INTEGER'],
  ['decided_name', 'TEXT'], ['decided_via', 'TEXT'], ['decision_note', 'TEXT'], ['billed_at', 'TEXT'], ['project_id', 'INTEGER'], ['order_id', 'INTEGER']]) if (!has('quotes', c)) db.exec(`ALTER TABLE quotes ADD COLUMN ${c} ${d}`);
// Linjer fra før linjetyperne: månedlige bliver abonnementer, men driften faktureres via kundens pakke (billed='package')
if (!has('quote_lines', 'kind')) {
  for (const [c, d] of [['kind', "TEXT NOT NULL DEFAULT 'once'"], ['period_months', 'INTEGER NOT NULL DEFAULT 1'], ['billed', 'TEXT'], ['sort', 'INTEGER NOT NULL DEFAULT 0']]) if (!has('quote_lines', c)) db.exec(`ALTER TABLE quote_lines ADD COLUMN ${c} ${d}`);
  db.exec("UPDATE quote_lines SET kind='sub' WHERE recurring=1");
  db.exec("UPDATE quote_lines SET billed='package' WHERE recurring=1 AND description LIKE 'Drift%'");
}
// Enhed på materialer (timer fra tilbud står som timer på fakturaen)
if (!has('materials', 'unit')) db.exec('ALTER TABLE materials ADD COLUMN unit TEXT');

// Kostpris pr. stk. (fx fra UniFi-priser): kun internt, aldrig til kunden
if (!has('quote_lines', 'cost')) db.exec('ALTER TABLE quote_lines ADD COLUMN cost REAL');

const KINDS = { once: 'Engangsbeløb', hours: 'Timer', sub: 'Abonnement', card: 'Klippekort' };
const STATUS = { draft: ['', 'kladde'], sent: ['warn', 'afventer kunden'], accepted: ['ok', 'godkendt'], rejected: ['bad', 'afvist'] };
const BILL_ONCE = { accept: 'På næste faktura, når kunden godkender', manual: 'Når vi lægger dem på (fx ved levering)' };
const r2 = (n) => Math.round(n * 100) / 100;
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: process.env.TZ || 'Europe/Copenhagen' });

const lines = (quoteId) => db.prepare('SELECT * FROM quote_lines WHERE quote_id=? ORDER BY sort, id').all(quoteId);
// once: engangsbeløb i alt (engang, timer og klippekort); monthly: abonnementer pr. måned
function totals(ls) {
  const sum = (f) => r2(ls.filter(f).reduce((a, l) => a + l.qty * l.unit_price, 0));
  return { once: sum((l) => (l.kind || (l.recurring ? 'sub' : 'once')) !== 'sub'), monthly: sum((l) => (l.kind || (l.recurring ? 'sub' : 'once')) === 'sub'),
    hours: r2(ls.filter((l) => l.kind === 'hours').reduce((a, l) => a + l.qty, 0)) };
}
// Kort beskrivelse af linjens type til tabellen
function kindLabel(l) {
  const n = (v) => String(v).replace('.', ',');
  if (l.kind === 'hours') return `${n(l.qty)} timer à ${lib.kr(l.unit_price)}`;
  if (l.billed === 'package') return 'faktureres via kundens pakke';
  if (l.kind === 'sub') { const T = require('./devices').TYPES, per = l.basis && l.basis !== 'fixed' ? `${SUBS.BASES[l.basis].label.toLowerCase()}${l.device_type ? ` (${(T[l.device_type] || '').toLowerCase()})` : ''}, anslået antal; derefter efter det faktiske antal, ` : '';
    return `abonnement ${per}${(SUBS.PERIODS[l.period_months] || 'Månedlig').toLowerCase()} fakturering`; }
  if (l.kind === 'card') return `klippekort, ${n(l.qty)} timer for ${lib.kr(r2(l.qty * l.unit_price))}`;
  return '';
}
// Timepris på tilbuddet: egen, ellers kundens, ellers standard
const rateFor = (q) => (q.hourly_rate != null ? Number(q.hourly_rate)
  : lib.hourlyRate(q.customer_id ? db.prepare('SELECT * FROM customers WHERE id=?').get(q.customer_id) || {} : {}));
const editable = (q) => q.status === 'draft' || q.status === 'sent';
const expired = (q) => !!(q.valid_until && q.valid_until < today());

const num = (v) => { const t = String(v ?? '').replace(/\s/g, ''); return Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t); };
// Ny linje fra formularen. Timer uden pris får tilbuddets timepris.
function addLine(q, b, cost = null) {
  // Fra prislisten: ydelsens felter er standard, og det, der er skrevet i formularen, vinder
  const sv = b.service_id ? SV.get(b.service_id) : null;
  if (b.service_id && !sv) throw new Error('Ydelsen findes ikke.');
  if (sv) {
    b = { ...b, kind: sv.kind, period_months: sv.period_months };
    if (!String(b.description || '').trim()) b.description = sv.name + (sv.description ? ` – ${sv.description}` : '');
    if (b.qty === undefined || b.qty === '') b.qty = sv.qty;
    if ((b.unit_price === undefined || b.unit_price === '') && (b.total === undefined || b.total === '')) b.unit_price = sv.unit_price;
  }
  const description = String(b.description || '').trim().slice(0, 300);
  if (!description) throw new Error('Skriv en beskrivelse.');
  const kind = KINDS[b.kind] ? b.kind : (b.recurring ? 'sub' : 'once');
  const qty = b.qty === undefined || b.qty === '' ? 1 : num(b.qty);
  let price = b.unit_price === undefined || b.unit_price === '' ? NaN : num(b.unit_price);
  // Klippekort til fast pris: timeprisen er prisen delt med antal timer
  if (kind === 'card' && b.total !== undefined && b.total !== '') price = num(b.total) / qty;
  if (!Number.isFinite(price) && (kind === 'hours' || kind === 'card')) price = rateFor(q);
  if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(price)) throw new Error('Ugyldigt antal eller pris.');
  const pm = SUBS.PERIODS[b.period_months] ? Number(b.period_months) : 1;
  const sort = db.prepare('SELECT COALESCE(MAX(sort),0)+1 n FROM quote_lines WHERE quote_id=?').get(q.id).n;
  const basis = kind === 'sub' && sv ? sv.basis : 'fixed';
  db.prepare('INSERT INTO quote_lines(quote_id,description,qty,unit_price,recurring,kind,period_months,sort,basis,device_type,service_id,cost) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(q.id, description, qty, price, kind === 'sub' ? 1 : 0, kind, kind === 'sub' ? pm : 1, sort, basis, basis === 'devices' ? sv.device_type : null, sv ? sv.id : null, cost);
}
// Avance på de linjer, der har en kostpris
function margin(ls) {
  const w = ls.filter((l) => l.cost != null), sum = (f) => r2(w.reduce((a, l) => a + l.qty * f(l), 0));
  if (!w.length) return null;
  const cost = sum((l) => l.cost), sale = sum((l) => l.unit_price);
  return { lines: w, cost, sale, profit: r2(sale - cost), pct: cost ? (sale / cost - 1) * 100 : null };
}

// Opret kunden ud fra et tilbud til en ny kunde. Returnerer kunde-id.
function ensureCustomer(q) {
  if (q.customer_id) return q.customer_id;
  if (!q.prospect_name) return null;
  const cid = db.prepare('INSERT INTO customers(name,package) VALUES (?,?)').run(q.prospect_name, lib.PACKAGES[q.package] ? q.package : lib.PKG.defaultKey()).lastInsertRowid;
  setImmediate(() => require('./numina').touch(cid)); // når kontaktoplysningerne er skrevet
  require('./custcode').fill();
  db.prepare('UPDATE quotes SET customer_id=? WHERE id=?').run(cid, q.id);
  q.customer_id = cid;
  return cid;
}

// Læg tilbuddets linjer i faktureringen. once=true tager også engangsbeløb og timer med.
// Hver linje faktureres kun én gang (quote_lines.billed). Returnerer en liste over det oprettede.
function bill(q, { once = true } = {}) {
  const cid = q.customer_id;
  if (!cid) throw new Error('Tilbuddet har ingen kunde.');
  const d = today(), done = [];
  // Linjer, der allerede er med på en ordre, som faktureres ved levering, faktureres ikke igen
  const ordered = q.order_id ? new Set(db.prepare("SELECT ol.description FROM order_lines ol JOIN orders o ON o.id=ol.order_id WHERE o.id=? AND o.pay='faktura'").all(q.order_id).map((r) => r.description)) : new Set();
  db.transaction(() => {
    for (const l of lines(q.id)) {
      if (l.billed) continue;
      let ref = null;
      if (l.kind === 'sub') {
        // Abonnement pr. enhed, bruger m.m.: antallet på tilbuddet var et skøn; derefter følger det kundens data
        const id = SUBS.create(cid, { name: l.description, basis: l.basis || 'fixed', device_type: l.device_type || '', qty: l.qty, unit_price: l.unit_price, period_months: l.period_months || 1, start_on: d });
        ref = `subscription:${id}`; done.push(`abonnement "${l.description}"`);
      } else if (l.kind === 'card') {
        const id = HC.create(cid, { name: l.description, hours: l.qty, price: r2(l.qty * l.unit_price), bought_on: d, notes: `Fra tilbud #${q.id}` }, q.created_by);
        ref = `hour_card:${id}`; done.push(`klippekort "${l.description}"`);
      } else if (once) {
        if (ordered.has(l.description)) { ref = `order:${q.order_id}`; }
        else {
          const id = db.prepare('INSERT INTO materials(customer_id,date,description,qty,unit_price,unit) VALUES (?,?,?,?,?,?)')
            .run(cid, d, `Tilbud #${q.id}: ${l.description}`, l.qty, l.unit_price, l.kind === 'hours' ? 'timer' : 'stk.').lastInsertRowid;
          ref = `material:${id}`; done.push(l.kind === 'hours' ? `${String(l.qty).replace('.', ',')} timer` : `"${l.description}"`);
        }
      }
      if (ref) db.prepare('UPDATE quote_lines SET billed=? WHERE id=?').run(ref, l.id);
    }
    db.prepare("UPDATE quotes SET billed_at=COALESCE(billed_at, datetime('now')) WHERE id=?").run(q.id);
  })();
  return done;
}
// Er der engangslinjer, der endnu ikke er faktureret?
const unbilledOnce = (q) => lines(q.id).some((l) => !l.billed && (l.kind === 'once' || l.kind === 'hours'));

// Godkend tilbuddet (af kunden i portalen eller registreret af en medarbejder) og læg det i faktureringen.
function accept(q, { userId = null, name, via, note = null }) {
  const created = !q.customer_id;
  ensureCustomer(q);
  db.prepare("UPDATE quotes SET status='accepted', decided_at=datetime('now'), decided_by=?, decided_name=?, decided_via=?, decision_note=? WHERE id=?")
    .run(userId, name || null, via || null, note || null, q.id);
  const done = q.customer_id ? bill(q, { once: (q.bill_once || 'accept') === 'accept' }) : [];
  return { created, done };
}
function reject(q, { userId = null, name, via, note = null }) {
  db.prepare("UPDATE quotes SET status='rejected', decided_at=datetime('now'), decided_by=?, decided_name=?, decided_via=?, decision_note=? WHERE id=?")
    .run(userId, name || null, via || null, note || null, q.id);
}

// Mail til kunden, når tilbuddet sendes, og til sælgeren, når kunden har svaret
const portalLink = (p) => { const u = (getSettings().public_url || process.env.PUBLIC_URL || '').replace(/\/$/, ''); return u ? u + p : ''; };
function customerEmails(cid) {
  const c = db.prepare('SELECT email FROM customers WHERE id=?').get(cid);
  if (c?.email) return [c.email];
  return db.prepare("SELECT email FROM users WHERE customer_id=? AND role='customer' AND active=1 AND deleted_at IS NULL").all(cid).map((u) => u.email);
}
async function notifySent(q) {
  const mail = require('./mail'); if (!mail.on()) return;
  const t = totals(lines(q.id)), s = getSettings();
  await mail.send({ to: customerEmails(q.customer_id), subject: `Tilbud #${q.id}: ${q.title}`,
    text: [`Vi har sendt jer et tilbud: ${q.title}`, `Engangsbeløb ${lib.kr(t.once)}${lib.exVat()}${t.monthly ? `, ${lib.kr(t.monthly)} pr. måned` : ''}.`,
      q.valid_until ? `Tilbuddet gælder til ${lib.fmtDate(q.valid_until)}.` : '', 'Se tilbuddet, og godkend eller afvis det i portalen:', portalLink(`/portal/quotes/${q.id}`), `--\n${s.company_name || ''}`].filter(Boolean).join('\n\n') });
}
async function notifyDecision(q, ok, name, note) {
  const mail = require('./mail'); if (!mail.on()) return;
  const to = q.created_by ? db.prepare('SELECT email FROM users WHERE id=? AND active=1').all(q.created_by) : require('./rbac').usersWith({ area: 'sales' });
  const c = db.prepare('SELECT name FROM customers WHERE id=?').get(q.customer_id);
  await mail.send({ to: to.map((u) => u.email), subject: `Tilbud #${q.id} er ${ok ? 'godkendt' : 'afvist'} af ${c?.name || 'kunden'}`,
    text: [`${name} har ${ok ? 'godkendt' : 'afvist'} tilbuddet "${q.title}" i portalen.`, note ? `Kommentar: ${note}` : '', ok ? 'Abonnementer og klippekort er oprettet, og engangsbeløb er lagt i faktureringen efter tilbuddets indstilling.' : '', portalLink(`/quotes/${q.id}`)].filter(Boolean).join('\n\n') });
}

module.exports = { KINDS, STATUS, BILL_ONCE, lines, totals, kindLabel, rateFor, editable, expired, addLine, margin, ensureCustomer, bill, unbilledOnce, accept, reject, notifySent, notifyDecision, today };
