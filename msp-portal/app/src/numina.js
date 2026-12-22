// Numina (regnskabsprogram, https://developers.numina.app): godkendte fakturaer oprettes hos Numina, og status hentes tilbage.
// Bruges kun gennem billing.js, der vælger mellem Dinero og Numina. Fakturaens ID ligger i invoices.dinero_guid med ext='numina'.
const { db, getSettings } = require('./db');
const { vatExempt } = require('./lib');
const A = require('./address');
const C = require('./config');

// numina_sent: de oplysninger, portalen sidst har sendt (JSON). numina_want=1: kunden skal oprettes i Numina, hvis den ikke findes
for (const [c, d] of [['numina_contact', 'TEXT'], ['numina_sent', 'TEXT'], ['numina_want', 'INTEGER NOT NULL DEFAULT 0']]) if (!db.prepare('PRAGMA table_info(customers)').all().some((x) => x.name === c)) db.exec(`ALTER TABLE customers ADD COLUMN ${c} ${d}`);
const API = () => (process.env.NUMINA_API_URL || 'https://api.numina.app').replace(/\/$/, '');
const configured = () => !!C.cfg('numina_api_key');
const book = () => C.cfg('numina_book') === '1';

const HINT = { insufficient_scope: 'API-nøglen mangler rettigheder. Den skal kunne læse og skrive kontakter og fakturaer, og bogføre fakturaer, hvis de skal bogføres eller sendes til kunden fra portalen.', company_archived: 'Virksomheden er arkiveret i Numina.',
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
  return { name: me.company?.name || '', canBook: has('invoices:book', 'book', 'write:ledger'), sales, no, found: !sales || sales.some((a) => a.no === no) };
}

// ---------- Kunder ----------
// Kundens oplysninger, som Numina skal have dem. Tomme felter er null
function fields(c) {
  const cvr = String(c.cvr || '').replace(/\D/g, ''), t = (v) => String(v || '').trim() || null, a = A.of(c), dk = a.country === 'DK';
  // Numina har intet felt til region: uden for Danmark står den efter byen. Udenlandske momsnumre har deres eget felt
  return { name: t(c.name), cvr: dk && cvr.length === 8 ? Number(cvr) : null, vat_number: dk ? null : t(c.cvr), email: t(c.email), phone: t(c.phone), attn_person: t(c.contact_name), address_street: a.street, address_zip: a.zip, address_city: dk ? a.city : [a.city, a.region].filter(Boolean).join(', ') || null,
    address_country: dk ? null : A.countryName(a.country), country_code: a.country };
}
// customer=1 i numina_sent: kontakten har rollen kunde. Uden den vises kontakten ikke under Salg → Kunder i Numina, før den får en faktura
const link = (c, id, sent) => db.prepare('UPDATE customers SET numina_contact=?, numina_sent=?, numina_want=0 WHERE id=?').run(id, sent ? JSON.stringify({ ...sent, customer: 1 }) : null, c.id);
// Landet hedder address_country, når det sendes, og country, når det læses
const getContact = async (id) => { const r = await call('GET', `/contacts/${encodeURIComponent(id)}`); return { address_country: r.country ?? null, ...r }; };
// Søg på CVR, ellers præcis samme navn
async function findContact(c) {
  const f = fields(c), low = (x) => String(x || '').trim().toLowerCase();
  const find = async (q, ok) => ((await call('GET', `/contacts?limit=500&search=${encodeURIComponent(q)}`)).contacts || []).find((x) => !x.archived && ok(x));
  return (f.cvr && await find(f.cvr, (x) => String(x.cvr || '') === String(f.cvr))) || await find(f.name, (x) => low(x.name) === low(f.name));
}
async function createContact(c) {
  const f = fields(c), body = { roles: ['customer'], ...Object.fromEntries(Object.entries(f).filter((x) => x[1] != null)) };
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
  const changed = sent && Object.keys(f).filter((k) => (k in sent ? sent[k] : k === 'country_code' ? 'DK' : null) !== f[k]);
  if (sent?.customer && !changed.length) { if (c.numina_want) link(c, id, f); return null; }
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
  if (!(cur.roles || []).includes('customer')) patch.roles = ['customer'];
  if (Object.keys(patch).length) await call('PUT', `/contacts/${encodeURIComponent(id)}`, { body: patch });
  link(c, id, f);
  return Object.keys(patch).length ? 'updated' : null;
}
const customersOn = () => configured() && C.cfg('numina_use') === '1' && C.cfg('numina_customers') === '1';
const PAYING = () => `active=1 AND package NOT IN ${require('./lib').PKG.FREE_SQL}`;
let running = null, again = false, last = null;
// Alle aktive, betalende kunder. Kunder, der er sendt før og ikke er ændret, giver ingen kald
// force: brugeren har selv trykket, så kun nøglen kræves
function syncCustomers({ force = false } = {}) {
  if (!(force ? configured() : customersOn())) return Promise.resolve(null);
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
function touchAll() { db.prepare(`UPDATE customers SET numina_want=1 WHERE ${PAYING()}`).run(); return syncCustomers({ force: true }); }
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
const sqlTime = (t) => { const d = t ? new Date(t) : null; return d && !Number.isNaN(+d) ? d.toISOString().slice(0, 19).replace('T', ' ') : null; };
function save(inv, r) {
  const st = state(r), total = Number(r.total);
  db.prepare("UPDATE invoices SET dinero_ref=COALESCE(?, dinero_ref), dinero_status=?, due_date=COALESCE(?, due_date), dinero_total=COALESCE(?, dinero_total), dinero_synced=datetime('now'), status=?, mailed_at=COALESCE(?, mailed_at), mail_status=COALESCE(?, mail_status) WHERE id=?")
    .run(r.invoice_number != null ? String(r.invoice_number) : null, st, r.due_date || null, total > 0 ? total : null, st === 'paid' ? 'paid' : 'exported', sqlTime(r.email_sent_at), r.email_delivery_status || null, inv.id);
  return st === 'paid';
}
const getInvoice = (inv) => call('GET', `/invoices/${encodeURIComponent(inv.dinero_guid)}`);
async function sync(inv) { const r = await getInvoice(inv), paid = save(inv, r); inv.adopted = adopt(inv, r); return paid; }

// Rettelser, der er lavet i Numina på en faktura fra portalen, føres tilbage på linjerne. Hver linje sammenlignes med det, portalen sendte,
// så koblingen til tid, abonnementer m.m. bliver. En linje, der er slettet i Numina, beholdes med antal 0 (removed), så den ikke faktureres igen.
function adopt(inv, r) {
  if (inv.source || r.type === 'creditNote' || !Array.isArray(r.items) || !r.items.length || (r.currency && r.currency !== 'DKK')) return false;
  const B = require('./billing'), txt = (s) => String(s || '').replace(/\s+/g, ' ').trim(), near = (a, b) => Math.abs((Number(a) || 0) - (Number(b) || 0)) < 0.005;
  const lines = db.prepare('SELECT * FROM invoice_lines WHERE invoice_id=? AND removed=0 ORDER BY id').all(inv.id), sent = items(lines, 0);
  const L = lines.map((l, k) => ({ l, s: sent[k], hit: null })), rest = [...r.items];
  const sameNum = (s, i) => near(s.quantity, i.quantity) && near(s.unit_price, i.unit_price) && near(s.discount_percent, i.discount_percent);
  const same = (s, i) => txt(s.description) === txt(i.description) && sameNum(s, i) && (!i.unit || i.unit === s.unit);
  for (const ok of [same, (s, i) => txt(s.description) === txt(i.description), sameNum]) for (const x of L) {
    if (x.hit) continue;
    const k = rest.findIndex((i) => ok(x.s, i));
    if (k >= 0) x.hit = rest.splice(k, 1)[0];
  }
  // Er både tekst og tal rettet, er det kun samme linje, når enheden passer. Ellers er den gamle slettet og en ny skrevet
  const open = L.filter((x) => !x.hit);
  if (open.length === rest.length && open.every((x, k) => !rest[k].unit || rest[k].unit === x.s.unit)) for (const x of open) x.hit = rest.shift();
  if (!rest.length && L.every((x) => x.hit && same(x.s, x.hit))) return false;
  const row = (i) => ({ description: txt(i.description) || 'Linje', qty: Number(i.quantity) || 0, unit: Object.keys(UNIT).find((u) => UNIT[u] === i.unit) || 'stk.', unit_price: Number(i.unit_price) || 0, discount: Number(i.discount_percent) || 0, discount_type: 'pct' });
  const sum = r.items.reduce((a, i) => a + B.net(row(i)), 0);
  if (r.subtotal != null && Math.abs(sum - Number(r.subtotal)) > 0.02 + r.items.length * 0.01) throw new Error('Linjerne i Numina giver ikke fakturaens beløb, så rettelserne er ikke hentet.');
  db.transaction(() => {
    for (const { l, s, hit } of L) {
      if (!hit) { db.prepare('UPDATE invoice_lines SET qty=0, removed=1 WHERE id=?').run(l.id); continue; }
      if (same(s, hit)) continue;
      const n = row(hit);
      if (!(l.discount && l.discount_type === 'kr')) { if (txt(s.description) === txt(hit.description)) n.description = l.description; if (!hit.unit || hit.unit === s.unit) n.unit = l.unit; }
      db.prepare('UPDATE invoice_lines SET description=@description, qty=@qty, unit=@unit, unit_price=@unit_price, discount=@discount, discount_type=@discount_type WHERE id=@id').run({ ...n, id: l.id });
    }
    for (const i of rest) db.prepare('INSERT INTO invoice_lines(invoice_id,description,qty,unit,unit_price,discount,discount_type) VALUES (@id,@description,@qty,@unit,@unit_price,@discount,@discount_type)').run({ ...row(i), id: inv.id });
    const before = db.prepare('SELECT total FROM invoices WHERE id=?').get(inv.id).total;
    B.recalc(inv.id);
    db.prepare("UPDATE invoices SET adopted_at=datetime('now') WHERE id=?").run(inv.id);
    require('./db').audit(null, 'billing.adopted', inv.customer_id, `#${inv.id}: ${before} kr. → ${db.prepare('SELECT total FROM invoices WHERE id=?').get(inv.id).total} kr.`);
  })();
  return true;
}

// Bogfør og send til kunden fra Numina. to = modtager (tom: mailen på kontakten i Numina). Er fakturaen rettet i Numina, siden brugeren så den,
// stoppes der. En faktura, der allerede er sendt, sendes kun igen med again.
async function mail(inv, { to = null, again = false } = {}) {
  let r = await getInvoice(inv);
  save(inv, r);
  if (adopt(inv, r)) throw new Error('Fakturaen er rettet i Numina, og rettelserne er hentet ind. Se den igennem, og tryk igen. Intet er sendt.');
  if (r.status === 'draft') { r = await call('POST', `/invoices/${encodeURIComponent(inv.dinero_guid)}/book`); save(inv, r); }
  const number = r.invoice_number ?? null;
  if (r.email_sent_at && r.email_delivery_status !== 'failed' && !again) return { number, already: true };
  const key = `msp-send-${inv.dinero_guid}-${require('crypto').createHash('sha256').update(to || '').digest('hex').slice(0, 12)}${again ? '-' + Date.now() : ''}`;
  try { await call('POST', `/invoices/${encodeURIComponent(inv.dinero_guid)}/send`, { body: to ? { delivery: { email: { to } } } : undefined, key }); }
  catch (e) { throw new Error(!e.status || e.status >= 500 ? `Fakturaen er bogført, men det er uvist, om mailen kom afsted. Tjek i Numina, før du sender igen. ${e.message}` : `Fakturaen er bogført, men ikke sendt til kunden. ${e.message}`); }
  db.prepare("UPDATE invoices SET mailed_at=datetime('now'), mailed_to=?, mail_status='sent' WHERE id=?").run(to, inv.id);
  return { number, already: false };
}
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
module.exports = { configured, book, test, push, sync, mail, save, booked, contact: getContact, UNIT, pdf, customersOn, syncCustomers, touch, touchAll, missing, state: () => last };
