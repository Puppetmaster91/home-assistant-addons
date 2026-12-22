// Numina (regnskabsprogram, https://developers.numina.app): godkendte fakturaer oprettes hos Numina, og status hentes tilbage.
// Bruges kun gennem billing.js, der vælger mellem Dinero og Numina. Fakturaens ID ligger i invoices.dinero_guid med ext='numina'.
const { db, getSettings } = require('./db');
const { vatExempt } = require('./lib');
const C = require('./config');

// numina_sent: de oplysninger, portalen sidst har sendt (JSON). numina_want=1: kunden skal oprettes i Numina, hvis den ikke findes
for (const [c, d] of [['numina_contact', 'TEXT'], ['numina_sent', 'TEXT'], ['numina_want', 'INTEGER NOT NULL DEFAULT 0']]) if (!db.prepare('PRAGMA table_info(customers)').all().some((x) => x.name === c)) db.exec(`ALTER TABLE customers ADD COLUMN ${c} ${d}`);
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

// ---------- Kunder ----------
// Kundens oplysninger, som Numina skal have dem. Tomme felter er null
function fields(c) {
  const cvr = String(c.cvr || '').replace(/\D/g, ''), t = (v) => String(v || '').trim() || null, m = String(c.address || '').match(/^(.*?),\s*(\d{4})\s+(.+)$/);
  return { name: t(c.name), cvr: cvr.length === 8 ? Number(cvr) : null, email: t(c.email), phone: t(c.phone), attn_person: t(c.contact_name), address_street: t(m ? m[1] : c.address), address_zip: m ? m[2] : null, address_city: m ? t(m[3]) : null };
}
const link = (c, id, sent) => db.prepare('UPDATE customers SET numina_contact=?, numina_sent=?, numina_want=0 WHERE id=?').run(id, sent ? JSON.stringify(sent) : null, c.id);
const getContact = (id) => call('GET', `/contacts/${encodeURIComponent(id)}`);
// Søg på CVR, ellers præcis samme navn
async function findContact(c) {
  const f = fields(c), low = (x) => String(x || '').trim().toLowerCase();
  const find = async (q, ok) => ((await call('GET', `/contacts?limit=500&search=${encodeURIComponent(q)}`)).contacts || []).find((x) => !x.archived && ok(x));
  return (f.cvr && await find(f.cvr, (x) => String(x.cvr || '') === String(f.cvr))) || await find(f.name, (x) => low(x.name) === low(f.name));
}
async function createContact(c) {
  const f = fields(c), body = { country_code: 'DK', ...Object.fromEntries(Object.entries(f).filter((x) => x[1] != null)) };
  const id = (await call('POST', '/contacts', { body, key: `msp-contact-${c.id}-${Date.parse(c.created_at) || 0}-${Date.now()}` })).id;
  if (!id) throw new Error('Numina oprettede ikke kontakten.');
  link(c, id, f);
  return id;
}
// Kundens kontakt til en faktura: gemt ID, fundet eller oprettet
async function contactFor(c) {
  // Det gemte ID gælder kun i den virksomhed, nøglen hører til (fx ikke efter en testvirksomhed)
  if (c.numina_contact) {
    const known = await getContact(c.numina_contact).catch((e) => { if (e.status !== 404) throw e; });
    if (known && !known.archived) return c.numina_contact;
  }
  const hit = await findContact(c);
  if (hit) { link(c, hit.id, null); return hit.id; }
  return createContact(c);
}

// Hold én kunde ved lige. Portalen styrer: kun det, der er ændret i portalen siden sidst, sendes. Første gang en kunde kobles til en
// kontakt, der allerede findes, udfyldes kun felter, der er tomme i Numina. Kontakter slettes og arkiveres aldrig.
async function syncCustomer(c) {
  const f = fields(c);
  let id = c.numina_contact, cur = null;
  if (!id) {
    cur = await findContact(c);
    if (!cur) { if (!c.numina_want) return null; await createContact(c); return 'created'; }
    if (db.prepare('SELECT 1 FROM customers WHERE numina_contact=? AND id!=?').get(cur.id, c.id)) { db.prepare('UPDATE customers SET numina_want=0 WHERE id=?').run(c.id); return null; } // to kunder med samme CVR
    id = cur.id;
  }
  const sent = c.numina_contact && c.numina_sent ? JSON.parse(c.numina_sent) : null, patch = {};
  const changed = sent && Object.keys(f).filter((k) => (sent[k] ?? null) !== f[k]);
  if (sent && !changed.length) { if (c.numina_want) link(c, id, f); return null; }
  try { cur = await getContact(id); }
  catch (e) { if (e.status !== 404) throw e; link(c, null, null); db.prepare('UPDATE customers SET numina_want=1 WHERE id=?').run(c.id); return null; } // slettet i Numina: findes eller oprettes næste gang
  const empty = (v) => v == null || v === '';
  if (!sent) { for (const k in f) if (k !== 'name' && f[k] != null && k in cur && empty(cur[k])) patch[k] = f[k]; }
  else for (const k of changed) {
    if (f[k] != null) patch[k] = f[k];
    else if (k in cur && String(cur[k] ?? '') === String(sent[k] ?? '')) patch[k] = null; // tømt i portalen, og ingen har rettet det i Numina
  }
  // Har kontakten flere modtagere i Numina, udskiftes kun portalens egen adresse
  if ('email' in patch && String(cur.email || '').includes(',')) {
    const list = cur.email.split(',').map((x) => x.trim()).filter((x) => x && x !== sent?.email && x !== patch.email);
    patch.email = [...(patch.email ? [patch.email] : []), ...list].join(', ') || null;
  }
  for (const k in patch) if (String(patch[k] ?? '') === String(cur[k] ?? '')) delete patch[k];
  if (Object.keys(patch).length) await call('PUT', `/contacts/${encodeURIComponent(id)}`, { body: patch });
  link(c, id, f);
  return Object.keys(patch).length ? 'updated' : null;
}
const customersOn = () => configured() && C.cfg('numina_use') === '1' && C.cfg('numina_customers') === '1';
const PAYING = () => `active=1 AND package NOT IN ${require('./lib').PKG.FREE_SQL}`;
let running = null, again = false, last = null;
// Alle aktive, betalende kunder. Kunder, der er sendt før og ikke er ændret, giver ingen kald
function syncCustomers() {
  if (!customersOn()) return Promise.resolve(null);
  if (running) { again = true; return running; }
  running = (async () => {
    const res = { at: new Date().toISOString(), created: 0, updated: 0, errors: [] };
    do {
      again = false;
      for (const c of db.prepare(`SELECT * FROM customers WHERE ${PAYING()} ORDER BY id`).all()) {
        try { const r = await syncCustomer(c); if (r) { res[r]++; require('./db').audit(null, `billing.contact_${r}`, c.id, c.name); } }
        catch (e) { res.errors.push(`${c.name}: ${e.message}`); if (!e.status || [401, 403, 429].includes(e.status)) break; }
      }
    } while (again && !res.errors.length);
    return (last = res);
  })().finally(() => { running = null; });
  return running;
}
// Kaldes, når en kunde oprettes eller rettes i portalen
function touch(id) {
  if (!customersOn()) return;
  db.prepare(`UPDATE customers SET numina_want=1 WHERE id=? AND ${PAYING()}`).run(id);
  setImmediate(() => syncCustomers().catch((e) => console.error('Numina-kunder:', e.message)));
}
function touchAll() { db.prepare(`UPDATE customers SET numina_want=1 WHERE ${PAYING()}`).run(); return syncCustomers(); }
const missing = () => db.prepare(`SELECT COUNT(*) n FROM customers WHERE numina_contact IS NULL AND ${PAYING()}`).get().n;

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
async function pdf(guid) {
  const buf = await call('GET', `/invoices/${encodeURIComponent(guid)}/pdf`, { pdf: true });
  return buf.subarray(0, 5).toString() === '%PDF-' ? buf : null;
}
module.exports = { configured, book, test, push, sync, save, booked, contact: getContact, UNIT, pdf, customersOn, syncCustomers, touch, touchAll, missing, state: () => last };
