// Numina (regnskabsprogram, https://developers.numina.app): godkendte fakturaer oprettes hos Numina, og status hentes tilbage.
// Bruges kun gennem billing.js, der vælger mellem Dinero og Numina. Fakturaens ID ligger i invoices.dinero_guid med ext='numina'.
const { db, getSettings } = require('./db');
const { vatExempt } = require('./lib');
const C = require('./config');

if (!db.prepare('PRAGMA table_info(customers)').all().some((x) => x.name === 'numina_contact')) db.exec('ALTER TABLE customers ADD COLUMN numina_contact TEXT');
const API = () => (process.env.NUMINA_API_URL || 'https://api.numina.app').replace(/\/$/, '');
const configured = () => !!C.cfg('numina_api_key');
const book = () => C.cfg('numina_book') === '1';

const HINT = { insufficient_scope: 'API-nøglen mangler rettigheder. Den skal kunne læse og skrive kontakter og fakturaer, og bogføre fakturaer, hvis det er slået til.', company_archived: 'Virksomheden er arkiveret i Numina.',
  payment_details_required: 'Numina mangler en bankkonto til fakturaer. Vælg en standardkonto i Numina.', idempotency_key_reused: 'Fakturaen ser ud til at være sendt for nylig. Tjek i Numina, om den findes, før du prøver igen.' };
async function call(method, path, { body, key, pdf } = {}) {
  const r = await fetch(API() + '/v1' + path, { method, signal: AbortSignal.timeout(30000), body: body ? JSON.stringify(body) : undefined,
    headers: { Authorization: 'Bearer ' + C.cfg('numina_api_key'), Accept: pdf ? 'application/pdf' : 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(key ? { 'Idempotency-Key': key } : {}) } });
  if (r.ok) return pdf ? Buffer.from(await r.arrayBuffer()) : r.status === 204 ? {} : r.json();
  const j = await r.json().catch(() => ({}));
  const e = new Error(r.status === 401 ? 'Numina afviste login. Tjek API-nøglen.' : r.status === 429 ? 'Numina beder os vente (for mange kald). Prøv igen om et minut.'
    : HINT[j.error] || `Numina svarede ${r.status}: ${[j.error_description || j.error, ...(j.details || []).map((d) => `${d.field}: ${d.message}`)].filter(Boolean).join(' ').slice(0, 300)}`);
  e.status = r.status; throw e;
}

async function test() {
  if (!configured()) throw new Error('Udfyld API-nøglen.');
  const me = await call('GET', '/me'), has = (...s) => s.some((x) => (me.scopes || []).includes(x));
  const missing = [['læse kontakter', has('contacts:read', 'read', 'read:ledger')], ['oprette kontakter', has('contacts:write', 'write', 'write:draft', 'write:ledger')], ['læse fakturaer', has('invoices:read', 'read', 'read:ledger')],
    ['oprette fakturaer', has('invoices:write', 'write', 'write:draft', 'write:ledger')], ['bogføre fakturaer', !book() || has('invoices:book', 'book', 'write:ledger')]].filter((x) => !x[1]).map((x) => x[0]);
  if (missing.length) throw new Error(`API-nøglen må ikke: ${missing.join(', ')}. Opret en ny nøgle i Numina med flere rettigheder.`);
  // Salgskontiene vises, så brugeren kan finde nummeret. Kræver adgang til kontoplanen, som ellers ikke bruges
  const all = await call('GET', '/accounts').catch((e) => { if (e.status !== 403) throw e; return null; });
  const sales = all && (all.accounts || []).filter((a) => a.sales_account).map((a) => ({ no: a.account_number, name: a.name, vat: a.default_vat_code || null })), no = Number(C.cfg('numina_account')) || 1000;
  return { name: me.company?.name || '', sales, no, found: !sales || sales.some((a) => a.no === no) };
}

// Find kunden i Numina (gemt ID, CVR eller præcis samme navn), ellers opret den
async function contactFor(c) {
  // Det gemte ID gælder kun i den virksomhed, nøglen hører til (fx ikke efter en testvirksomhed)
  if (c.numina_contact) {
    const known = await call('GET', `/contacts/${encodeURIComponent(c.numina_contact)}`).catch((e) => { if (e.status !== 404) throw e; });
    if (known && !known.archived) return c.numina_contact;
  }
  const cvr = String(c.cvr || '').replace(/\D/g, ''), low = (s) => String(s || '').trim().toLowerCase();
  const find = async (q, ok) => ((await call('GET', `/contacts?limit=500&search=${encodeURIComponent(q)}`)).contacts || []).find((x) => !x.archived && ok(x));
  const hit = (cvr.length === 8 && await find(cvr, (x) => String(x.cvr || '') === cvr)) || await find(c.name.trim(), (x) => low(x.name) === low(c.name));
  let id = hit?.id;
  if (!id) {
    const m = String(c.address || '').match(/^(.*?),\s*(\d{4})\s+(.+)$/), body = { name: c.name, country_code: 'DK' };
    if (cvr.length === 8) body.cvr = Number(cvr);
    for (const [k, v] of Object.entries({ email: c.email, phone: c.phone, attn_person: c.contact_name, address_street: m ? m[1] : c.address, address_zip: m && m[2], address_city: m && m[3] })) if (v) body[k] = v;
    id = (await call('POST', '/contacts', { body, key: `msp-contact-${c.id}-${Date.parse(c.created_at) || 0}` })).id;
    if (!id) throw new Error('Numina oprettede ikke kontakten.');
  }
  db.prepare('UPDATE customers SET numina_contact=? WHERE id=?').run(id, c.id);
  return id;
}

// Momskoden udelades, så salgskontoens egen kode bruges. Rabat i kr. findes ikke hos Numina: linjen sendes med prisen efter rabat.
const UNIT = { timer: 'hour', 'mdr.': 'month', km: 'kilometer', 'stk.': 'unit' };
function items(lines, account) {
  const B = require('./billing'), num = (n) => String(n).replace('.', ',');
  return lines.map((l) => {
    const it = { description: l.description, quantity: l.qty, unit: UNIT[l.unit] || 'unit', unit_price: l.unit_price, sales_account_number: account };
    if (l.discount && l.discount_type !== 'kr') it.discount_percent = Math.min(l.discount, 100);
    if (l.discount && l.discount_type === 'kr') Object.assign(it, { description: `${l.description} (${num(l.qty)} ${l.unit || 'stk.'} à ${num(l.unit_price)} kr., rabat ${B.discountLabel(l)})`, quantity: 1, unit: 'unit', unit_price: B.net(l) });
    if (vatExempt(getSettings())) it.vat_code = null;
    return it;
  });
}
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: process.env.TZ || 'Europe/Copenhagen' });
// Opret fakturaen som kladde, og bogfør den, hvis det er slået til. ID'et gemmes før bogføringen, så en fejl dér ikke giver to fakturaer.
async function push(inv, c, lines) {
  const body = { contact_id: await contactFor(c), issue_date: today(), currency: 'DKK', memo: `Periode ${inv.period}`, items: items(lines, Number(C.cfg('numina_account')) || 1000) };
  const r = await call('POST', '/invoices', { body, key: `msp-invoice-${inv.id}-${Date.parse(inv.created_at) || 0}` });
  if (!r.id) throw new Error('Numina returnerede ikke et faktura-ID.');
  db.prepare("UPDATE invoices SET dinero_guid=?, ext='numina', status='exported', dinero_status='draft' WHERE id=?").run(r.id, inv.id);
  if (!book()) return { guid: r.id, booked: null };
  try { const b = await call('POST', `/invoices/${r.id}/book`); save(inv, b); return { guid: r.id, booked: b.invoice_number ?? null }; }
  catch (e) { throw new Error(`Fakturaen ligger som kladde i Numina, men blev ikke bogført. ${e.message}`); }
}

// Numinas felter til portalens: draft, booked, overdue, paid, credited (krediteret eller afskrevet) og covered (betalt, men ikke afstemt)
function state(r) {
  if (r.status === 'draft') return 'draft';
  const s = r.settlement || {}, settled = r.status === 'paid' || r.status === 'closed' || ['paid', 'exchange_difference'].includes(r.payment_state);
  if (settled) return !(s.paid > 0) && (s.credited > 0 || s.written_off > 0) ? 'credited' : 'paid';
  if (r.payment_state === 'covered_by_unmatched_payments') return 'covered';
  return r.is_overdue ? 'overdue' : 'booked';
}
function save(inv, r) {
  const st = state(r), total = Number(r.total);
  db.prepare("UPDATE invoices SET dinero_ref=COALESCE(?, dinero_ref), dinero_status=?, due_date=COALESCE(?, due_date), dinero_total=COALESCE(?, dinero_total), dinero_synced=datetime('now'), status=? WHERE id=?")
    .run(r.invoice_number != null ? String(r.invoice_number) : null, st, r.due_date || null, total > 0 ? total : null, st === 'paid' ? 'paid' : 'exported', inv.id);
  return st === 'paid';
}
const sync = async (inv) => save(inv, await call('GET', `/invoices/${encodeURIComponent(inv.dinero_guid)}`));
// Alle bogførte fakturaer og kreditnotaer i Numina (kladder og tilbud er ikke sendt til kunden)
async function booked() {
  const out = [];
  for (const type of ['invoice', 'creditNote']) for (let offset = 0, more = true; more;) {
    const r = await call('GET', `/invoices?type=${type}&limit=500&offset=${offset}`), list = r.invoices || [];
    out.push(...list.filter((i) => i.type === type && i.status !== 'draft' && i.invoice_number != null));
    more = !!r.has_more && r.next_offset > offset; offset = r.next_offset;
  }
  return out;
}
const contact = (id) => call('GET', `/contacts/${encodeURIComponent(id)}`);
async function pdf(guid) {
  const buf = await call('GET', `/invoices/${encodeURIComponent(guid)}/pdf`, { pdf: true });
  return buf.subarray(0, 5).toString() === '%PDF-' ? buf : null;
}
module.exports = { configured, book, test, push, sync, save, booked, contact, UNIT, pdf };
