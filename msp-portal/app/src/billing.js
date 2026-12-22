// Fakturering: generér månedlige fakturakladder og send til Dinero eller Numina (numina.js).
const { db, getSettings } = require('./db');
const { driftPrice, hourlyRate, PKG } = require('./lib');

// Ekstra kolonner: Dinero-ID'er og fakturering af abonnementer (licenser og aftaler)
const has = (t, c) => db.prepare(`PRAGMA table_info(${t})`).all().some((x) => x.name === c);
if (!has('invoices', 'dinero_guid')) db.exec('ALTER TABLE invoices ADD COLUMN dinero_guid TEXT');
if (!has('customers', 'dinero_contact')) db.exec('ALTER TABLE customers ADD COLUMN dinero_contact TEXT');
require('./renewals');
if (!has('invoice_lines', 'renewal_id')) db.exec('ALTER TABLE invoice_lines ADD COLUMN renewal_id INTEGER');
// Timepris pr. tidsregistrering (tom = kundens timepris) og rabat pr. fakturalinje (procent eller kr.)
if (!has('time_entries', 'rate')) db.exec('ALTER TABLE time_entries ADD COLUMN rate REAL');
if (!has('invoice_lines', 'discount')) db.exec('ALTER TABLE invoice_lines ADD COLUMN discount REAL NOT NULL DEFAULT 0');
// Godkendelse (låser kladden) og status fra Dinero (betaling, forfald)
for (const [c, d] of [['approved_at', 'TEXT'], ['approved_by', 'INTEGER'], ['dinero_status', 'TEXT'], ['dinero_synced', 'TEXT'], ['due_date', 'TEXT']]) if (!has('invoices', c)) db.exec(`ALTER TABLE invoices ADD COLUMN ${c} ${d}`);
const SUBS = require('./subscriptions');
const HC = require('./hourcards');
const MI = require('./mileage');
if (!has('invoice_lines', 'discount_type')) db.exec("ALTER TABLE invoice_lines ADD COLUMN discount_type TEXT NOT NULL DEFAULT 'pct'");
// Hvilket materiale eller klippekort linjen kommer fra (bruges af fortjenesten i economy.js). Ældre linjer findes ud fra teksten.
if (!has('invoice_lines', 'material_id')) db.transaction(() => {
  db.exec('ALTER TABLE invoice_lines ADD COLUMN material_id INTEGER; ALTER TABLE invoice_lines ADD COLUMN hour_card_id INTEGER');
  const free = 'invoice_id=? AND material_id IS NULL AND hour_card_id IS NULL';
  for (const m of db.prepare('SELECT * FROM materials WHERE invoice_id IS NOT NULL').all()) db.prepare(`UPDATE invoice_lines SET material_id=? WHERE id=(SELECT id FROM invoice_lines WHERE ${free} AND description=? AND qty=? LIMIT 1)`).run(m.id, m.invoice_id, `${m.date}: ${m.description}`, m.qty);
  for (const h of db.prepare('SELECT * FROM hour_cards WHERE invoice_id IS NOT NULL').all()) db.prepare(`UPDATE invoice_lines SET hour_card_id=? WHERE id=(SELECT id FROM invoice_lines WHERE ${free} AND unit='stk.' AND substr(description,1,length(?))=? LIMIT 1)`).run(h.id, h.invoice_id, h.name, h.name);
})();
// Udskudt fakturering: 'manual' = udskudt af en bruger, 'min' = holdt tilbage under mindste fakturabeløb, NULL = kommer med næste gang
for (const t of ['time_entries', 'materials', 'mileage']) if (!has(t, 'deferred')) db.exec(`ALTER TABLE ${t} ADD COLUMN deferred TEXT`);
for (const c of ['time_entry_id', 'mileage_id']) if (!has('invoice_lines', c)) db.exec(`ALTER TABLE invoice_lines ADD COLUMN ${c} INTEGER`);
if (!has('invoices', 'dinero_total')) db.exec('ALTER TABLE invoices ADD COLUMN dinero_total REAL'); // beløb inkl. moms fra Dinero
if (!has('invoices', 'source')) db.exec('ALTER TABLE invoices ADD COLUMN source TEXT'); // 'dinero' = gammel faktura fra dineroimport.js, tæller kun i statistikken; 'numina' = lavet i Numina og hentet ind
if (!has('invoices', 'ext')) db.exec('ALTER TABLE invoices ADD COLUMN ext TEXT'); // hvilket program dinero_guid/-ref/-status hører til: NULL = Dinero, 'numina' = Numina
// Oprindelig måned for en linje, der er flyttet med fra en ældre kladde (NULL = fakturaens periode). removed=1: slettet i Numina, står med antal 0,
// så det ikke faktureres igen; vises ikke for kunden. mailed_*: sendt til kunden af Numina. adopted_at: rettelser hentet fra Numina
for (const [c, d] of [['period', 'TEXT'], ['removed', 'INTEGER NOT NULL DEFAULT 0']]) if (!has('invoice_lines', c)) db.exec(`ALTER TABLE invoice_lines ADD COLUMN ${c} ${d}`);
for (const c of ['mailed_at', 'mailed_to', 'mail_status', 'adopted_at']) if (!has('invoices', c)) db.exec(`ALTER TABLE invoices ADD COLUMN ${c} TEXT`);
const r2 = (n) => Math.round(n * 100) / 100;
const gross = (l) => r2(l.qty * l.unit_price);
const discountOf = (l) => !l.discount ? 0 : l.discount_type === 'kr' ? r2(Math.min(l.discount, gross(l))) : r2(gross(l) * Math.min(l.discount, 100) / 100);
const net = (l) => r2(gross(l) - discountOf(l));
const discountLabel = (l) => !l.discount ? '' : l.discount_type === 'kr' ? `${String(l.discount).replace('.', ',')} kr.` : `${String(l.discount).replace('.', ',')} %`;
// Fakturaens total er summen af linjerne efter rabat
function recalc(id) {
  const t = db.prepare('SELECT * FROM invoice_lines WHERE invoice_id=?').all(id).reduce((a, l) => a + net(l), 0);
  db.prepare('UPDATE invoices SET total=? WHERE id=?').run(r2(t), id);
}
// Timepris for en tidsregistrering: egen pris, hvis den er sat, ellers kundens
const rateOf = (t, c, s) => (t.rate != null && t.rate !== '' ? Number(t.rate) : hourlyRate(c, s));
const addMonths = (d, n) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCMonth(x.getUTCMonth() + n); return x.toISOString().slice(0, 10); };

// Mindste fakturabeløb uden moms (0 = slået fra)
const minInvoice = (s = getSettings()) => { const n = Number(String(s.min_invoice || '').replace(',', '.')); return n > 0 ? n : 0; };
const OWED = [['time_entries', 'billable=1'], ['materials', '1=1'], ['mileage', 'billable=1']];
// Udskyd alt, kunden skylder nu. Det kommer med, når der er andet at fakturere (se generate), eller med "Fakturér nu".
const defer = (cid) => db.transaction(() => OWED.reduce((a, [t, w]) => a + db.prepare(`UPDATE ${t} SET deferred='manual' WHERE customer_id=? AND invoice_id IS NULL AND ${w}`).run(cid).changes, 0))();
// En kladde kan udskydes, når den kun består af tid, materialer og kørsel. Resten hører til en bestemt periode eller er skrevet i hånden.
const canDefer = (inv, ls) => inv.status === 'draft' && !inv.dinero_guid && ls.length > 0 && ls.every((l) => l.time_entry_id || l.material_id || l.mileage_id);
// Slet en kladde, så det på den kan faktureres igen
const discard = (inv) => db.transaction(() => {
  for (const l of db.prepare('SELECT renewal_id FROM invoice_lines WHERE invoice_id=? AND renewal_id IS NOT NULL').all(inv.id)) db.prepare('UPDATE renewals SET billed_to=NULL WHERE id=?').run(l.renewal_id);
  for (const t of ['time_entries', 'materials']) db.prepare(`UPDATE ${t} SET invoice_id=NULL WHERE invoice_id=?`).run(inv.id);
  HC.release(inv.id); MI.release(inv.id);
  db.prepare("DELETE FROM invoices WHERE id=? AND status='draft'").run(inv.id);
})();

// Flyt alt fra en ældre kladde over på en nyere, med rettede priser, rabatter og egne linjer. Linjerne husker deres egen måned.
function carry(from, to) {
  db.prepare('UPDATE invoice_lines SET invoice_id=?, period=COALESCE(period, ?) WHERE invoice_id=?').run(to, from.period, from.id);
  for (const t of ['time_entries', 'materials', 'mileage', 'hour_cards', 'hour_card_use']) db.prepare(`UPDATE ${t} SET invoice_id=? WHERE invoice_id=?`).run(to, from.id);
  db.prepare("DELETE FROM invoices WHERE id=? AND status='draft'").run(from.id);
}

// Lav fakturakladder for en periode (YYYY-MM) for alle betalende kunder, eller kun for customerId.
// Tid, materialer og kørsel holdes tilbage, når de er udskudt og der ikke er andet nyt, eller når de tilsammen er under
// mindste fakturabeløb. force fakturerer alligevel. Kunder, der er holdt tilbage, står i listens egenskab held.
// Ældre kladder, der ikke er godkendt, lægges sammen med den nye (antallet står i merged). Godkendte røres ikke.
function generate(period, { customerId = null, force = false } = {}) {
  const s = getSettings();
  const created = [], min = minInvoice(s); created.held = []; created.merged = 0;
  const customers = db.prepare(`SELECT * FROM customers WHERE package NOT IN ${PKG.FREE_SQL}`).all().filter((c) => !customerId || c.id === customerId);
  const [y, m] = period.split('-').map(Number);
  const to = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
  db.transaction(() => {
    for (const c of customers) {
      // Findes der allerede en faktura for perioden, kommer kun det nye med (driften faktureres én gang).
      // Er den stadig en kladde i portalen, lægges linjerne på den, ellers laves en ny.
      const prev = db.prepare('SELECT * FROM invoices WHERE customer_id=? AND period=? AND source IS NULL ORDER BY id').all(c.id, period);
      const open = prev.find((i) => i.status === 'draft' && !i.dinero_guid);
      const old = db.prepare("SELECT * FROM invoices WHERE customer_id=? AND period<? AND status='draft' AND dinero_guid IS NULL AND source IS NULL ORDER BY period, id").all(c.id, period);
      // Periodens linjer kan være flyttet med over på en senere kladde
      const moved = !!db.prepare('SELECT 1 FROM invoice_lines l JOIN invoices i ON i.id=l.invoice_id WHERE i.customer_id=? AND l.period=?').get(c.id, period);
      const lines = [];
      if (PKG.billing(c.package) === 'monthly' && !prev.length && !moved) lines.push({ d: c.package === 'drift' ? `Drift af netværk ${period} (${PKG.NAMES.drift})` : `${PKG.NAMES[c.package]} ${period}`, q: 1, u: 'mdr.', p: driftPrice(c) });
      // Faste abonnementer (antal hentes fra enheder, checks og brugere i det øjeblik, kørslen laves)
      lines.push(...SUBS.linesFor(c.id, period));
      // Klippekort: købet faktureres én gang
      for (const h of HC.unbilled(c.id)) if (h.bought_on < to) lines.push({ d: `${h.name}${/timer/i.test(h.name) ? '' : ` (${String(h.hours).replace('.', ',')} timer)`}${h.expires_on ? `, gælder til ${h.expires_on}` : ''}`, q: 1, u: 'stk.', p: h.price, hc: h.id });
      // Abonnementer: næste periode faktureres forud i den måned, hvor den nuværende udløber (eller er udløbet uden at være faktureret)
      const subs = db.prepare('SELECT * FROM renewals WHERE customer_id=? AND bill=1 AND price>0 AND period_months>0 AND expires_on<? AND (billed_to IS NULL OR billed_to<=expires_on)').all(c.id, to);
      for (const r of subs) { const next = addMonths(r.expires_on, r.period_months); lines.push({ d: `${r.name}${r.quantity ? ` (${r.quantity} stk.)` : ''}, ${r.expires_on} til ${next}`, q: r.quantity || 1, u: 'stk.', p: r.quantity ? r.price / r.quantity : r.price, rn: r.id, to: next }); }
      const times = db.prepare('SELECT t.*, k.kind tkind, k.subject ttitle FROM time_entries t LEFT JOIN tickets k ON k.id=t.ticket_id WHERE t.customer_id=? AND t.billable=1 AND t.invoice_id IS NULL AND t.date<? ORDER BY t.date').all(c.id, to);
      for (const t of times) lines.push({ d: `${t.date}: ${t.ttitle ? `${require('./cases').ref({ kind: t.tkind, id: t.ticket_id })} ${t.ttitle}: ` : ''}${t.description || 'Arbejde'}`, q: Math.round((t.minutes / 60) * 100) / 100, u: 'timer', p: rateOf(t, c, s), te: t.id, t, df: t.deferred });
      const mats = db.prepare('SELECT * FROM materials WHERE customer_id=? AND invoice_id IS NULL AND date<?').all(c.id, to);
      for (const mm of mats) lines.push({ d: `${mm.date}: ${mm.description}`, q: mm.qty, u: mm.unit || 'stk.', p: mm.unit_price, ma: mm.id, df: mm.deferred });
      // Godkendt kørsel til kunden, pris pr. km fra indstillingerne
      for (const k of MI.unbilled(c.id, to)) lines.push({ d: `${k.date}: Kørsel, ${k.from_addr} til ${k.to_addr}`.slice(0, 250), q: k.km, u: 'km', p: MI.billRate(), mi: k.id, df: k.deferred });
      if (lines.length && !force && lines.every((l) => l.te || l.ma || l.mi)) {
        // Klippekort er trukket fra beløbet, så det er det, kunden faktisk skal betale
        const owed = () => { const p = require('./economy').pending(c, s); return [...p.times, ...p.mats, ...p.trips].filter((x) => x.date < to).reduce((a, x) => a + x.value, 0); };
        const small = min > 0 && !open && !old.length && owed() < min;
        if (small || lines.every((l) => l.df === 'manual')) {
          if (small) for (const l of lines) if (!l.df) db.prepare(`UPDATE ${l.te ? 'time_entries' : l.ma ? 'materials' : 'mileage'} SET deferred='min' WHERE id=?`).run(l.te || l.ma || l.mi);
          created.held.push(c.id); lines.length = 0;
        }
      }
      if (!lines.length && !old.length) continue;
      const inv = open ? open.id : db.prepare('INSERT INTO invoices(customer_id,period,total) VALUES (?,?,?)').run(c.id, period, 0).lastInsertRowid;
      for (const o of old) { carry(o, inv); created.merged++; }
      if (old.length) require('./db').audit(null, 'billing.merged', c.id, `${old.map((o) => `#${o.id} (${o.period})`).join(', ')} lagt på #${inv} (${period})`);
      const hrs = (m) => String(Math.round((m / 60) * 100) / 100).replace('.', ',');
      for (const l of lines) {
        if (l.hc) db.prepare('UPDATE hour_cards SET invoice_id=? WHERE id=?').run(inv, l.hc);
        // Tid trækkes fra klippekort (ældste først); den dækkede del står med 0 kr., resten faktureres
        if (l.t) {
          const used = HC.draw(l.t, inv), covered = used.reduce((a, u) => a + u.minutes, 0);
          for (const u of used) {
            const left = Math.round(u.card.hours * 60) - HC.usedMin(u.card.id);
            db.prepare('INSERT INTO invoice_lines(invoice_id,description,qty,unit,unit_price,time_entry_id) VALUES (?,?,?,?,?,?)').run(inv, `${l.d} (trukket fra ${u.card.name}, rest ${hrs(left)} timer)`, Math.round((u.minutes / 60) * 100) / 100, 'timer', 0, l.te);
          }
          db.prepare('UPDATE time_entries SET invoice_id=?, deferred=NULL WHERE id=?').run(inv, l.te);
          if (covered >= l.t.minutes) continue;
          l.q = Math.round(((l.t.minutes - covered) / 60) * 100) / 100;
        }
        db.prepare('INSERT INTO invoice_lines(invoice_id,description,qty,unit,unit_price,renewal_id,subscription_id,material_id,hour_card_id,time_entry_id,mileage_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)').run(inv, l.d, l.q, l.u, l.p, l.rn || null, l.su || null, l.ma || null, l.hc || null, l.te || null, l.mi || null);
        if (l.rn) db.prepare('UPDATE renewals SET billed_to=? WHERE id=?').run(l.to, l.rn);
        if (l.ma) db.prepare('UPDATE materials SET invoice_id=?, deferred=NULL WHERE id=?').run(inv, l.ma);
        if (l.mi) db.prepare('UPDATE mileage SET invoice_id=?, deferred=NULL WHERE id=?').run(inv, l.mi);
      }
      recalc(inv);
      created.push(inv);
    }
  })();
  return created;
}

// ---------- Automatiske kladder ----------
// Den 1. i måneden (settings auto_drafts: prev = måneden, der lige er gået, cur = den nye måned, tom = fra). auto_drafts_month er
// den sidste måned, der er kørt i; var portalen slukket den 1., køres der, når den er tændt igen.
const monthAdd = (p, n) => { const [y, m] = p.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7); };
function autoDrafts(now = new Date().toLocaleString('sv-SE', { timeZone: process.env.TZ || 'Europe/Copenhagen' })) {
  const s = getSettings(), { setSetting, audit } = require('./db'), cur = now.slice(0, 7), last = s.auto_drafts_month, mode = s.auto_drafts;
  if (!last || !['prev', 'cur'].includes(mode)) { if (last !== cur) setSetting('auto_drafts_month', cur); return null; }
  if (last >= cur || now.slice(11, 16) < '06:00') return null;
  const ids = new Set(); let merged = 0, period;
  for (let m = monthAdd(last, 1) < monthAdd(cur, -11) ? monthAdd(cur, -11) : monthAdd(last, 1); m <= cur; m = monthAdd(m, 1)) {
    period = mode === 'prev' ? monthAdd(m, -1) : m;
    const r = generate(period); r.forEach((id) => ids.add(id)); merged += r.merged;
  }
  setSetting('auto_drafts_month', cur);
  const list = [...ids].map((id) => db.prepare('SELECT i.*, c.name cname FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.id=?').get(id)).filter(Boolean);
  audit(null, 'billing.generated', null, `${period}: ${list.length} kladder (automatisk)`);
  if (list.length) mailDrafts(period, list, merged).catch((e) => console.error('Mail om kladder:', e.message));
  return { period, n: list.length, merged };
}
async function mailDrafts(period, list, merged) {
  const mail = require('./mail'), U = require('./users'), s = getSettings(), base = String(s.public_url || process.env.PUBLIC_URL || '').replace(/\/$/, ''), kr = (n) => n.toLocaleString('da-DK', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' kr.';
  if (!mail.on()) return;
  await mail.send({ to: require('./rbac').usersWith({ perm: 'billing' }).filter((u) => U.canLogin(u)).map((u) => u.email), subject: `${list.length} ${list.length === 1 ? 'fakturakladde er klar' : 'fakturakladder er klar'} til godkendelse (${period})`,
    text: `Portalen har lavet kladder for ${period}. Intet er sendt til kunderne.\n\n${list.map((i) => `${i.cname}: ${kr(i.total)}`).join('\n')}\n\nI alt ${kr(list.reduce((a, i) => a + i.total, 0))}${require('./lib').exVat(s)}.${merged ? `\n${merged === 1 ? 'En ældre kladde er' : `${merged} ældre kladder er`} lagt med ind i dem.` : ''}\n\nSe dem igennem, og godkend dem${base ? `: ${base}/billing?p=${period}` : ' under Fakturering'}` });
}
// Det, der venter på brugeren: kladder, godkendte, der ikke er sendt, og kladder, der ligger i regnskabsprogrammet
const waiting = () => db.prepare(`SELECT COALESCE(SUM(status='draft' AND dinero_guid IS NULL),0) drafts, COALESCE(SUM(status='approved' AND dinero_guid IS NULL),0) approved,
  COALESCE(SUM(dinero_guid IS NOT NULL AND status='exported' AND lower(dinero_status)='draft'),0) ext FROM invoices WHERE source IS NULL`).get();

// CSV til manuel import / genindtastning i Dinero (semikolon, dansk talformat).
function toCsv(invoiceIds) {
  const rows = [['Fakturanr. (portal)', 'Periode', 'Kunde', 'CVR', 'E-mail', 'Beskrivelse', 'Antal', 'Enhed', 'Stykpris' + require('./lib').exVat(), 'Rabat', 'Beløb' + require('./lib').exVat()]];
  const num = (n) => String(Math.round(n * 100) / 100).replace('.', ',');
  for (const id of invoiceIds) {
    const inv = db.prepare('SELECT i.*, c.name, c.cvr, c.email FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.id=?').get(id);
    for (const l of db.prepare('SELECT * FROM invoice_lines WHERE invoice_id=? AND removed=0').all(id)) {
      rows.push([inv.id, inv.period, inv.name, inv.cvr || '', inv.email || '', l.description, num(l.qty), l.unit || '', num(l.unit_price), l.discount ? `${discountLabel(l)} (${num(discountOf(l))})` : '', num(net(l))]);
    }
  }
  return '﻿' + rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\r\n');
}

// ---------- Dinero API ----------
// Personlig integration: token fra authz.dinero.dk (client id/secret + API-nøgle), derefter
// kontakter og fakturaer under api.dinero.dk/v1/{organisation}. Tokenet gælder en time.
const C = () => require('./config');
const API = () => (process.env.DINERO_API_URL || 'https://api.dinero.dk').replace(/\/$/, '');
const AUTH = () => process.env.DINERO_AUTH_URL || 'https://authz.dinero.dk/dineroapi/oauth/token';
const dineroConfigured = () => ['dinero_client_id', 'dinero_client_secret', 'dinero_api_key', 'dinero_org_id'].every((k) => C().cfg(k));
let tok = null;
async function token() {
  if (tok && tok.until > Date.now() && tok.key === C().cfg('dinero_api_key')) return tok.value;
  const key = C().cfg('dinero_api_key');
  const r = await fetch(AUTH(), { method: 'POST', signal: AbortSignal.timeout(15000),
    headers: { Authorization: 'Basic ' + Buffer.from(C().cfg('dinero_client_id') + ':' + C().cfg('dinero_client_secret')).toString('base64'), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'password', scope: 'read write', username: key, password: key }) });
  if (!r.ok) throw new Error(`Dinero afviste login (${r.status}). Tjek Client ID, secret og API-nøgle.`);
  const j = await r.json();
  tok = { value: j.access_token, until: Date.now() + ((j.expires_in || 3600) - 60) * 1000, key };
  return tok.value;
}
async function api(method, p, body) {
  const r = await fetch(`${API()}/v1/${encodeURIComponent(C().cfg('dinero_org_id'))}${p}`, { method, signal: AbortSignal.timeout(20000),
    headers: { Authorization: 'Bearer ' + (await token()), 'Content-Type': 'application/json', Accept: 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const txt = await r.text();
  if (r.status === 429) throw new Error('Dinero beder os vente (for mange kald). Prøv igen om et minut.');
  if (!r.ok) { let m = txt; try { const j = JSON.parse(txt); m = j.message || j.Message || j.error || txt; if (j.validationErrors || j.ValidationErrors) m += ' ' + JSON.stringify(j.validationErrors || j.ValidationErrors); } catch {} throw new Error(`Dinero svarede ${r.status}: ${String(m).slice(0, 300)}`); }
  return txt ? JSON.parse(txt) : {};
}
// Find kunden i Dinero (gemt GUID, CVR, e-mail eller navn), ellers opret den
async function contactFor(c) {
  if (c.dinero_contact) return c.dinero_contact;
  const all = (await api('GET', '/contacts?fields=Name,ContactGuid,Email,VatNumber&pageSize=1000')).Collection || [];
  const low = (s) => String(s || '').trim().toLowerCase();
  let hit = (c.cvr && all.find((x) => low(x.VatNumber).replace(/\D/g, '') === low(c.cvr).replace(/\D/g, ''))) || (c.email && all.find((x) => low(x.Email) === low(c.email))) || all.find((x) => low(x.Name) === low(c.name));
  let guid = hit?.ContactGuid || hit?.contactGuid;
  if (!guid) {
    const m = String(c.address || '').match(/^(.*?),\s*(\d{4})\s+(.+)$/);
    const r = await api('POST', '/contacts', { Name: c.name, CountryKey: 'DK', IsPerson: !c.cvr, VatNumber: c.cvr || null, Email: c.email || null, Phone: c.phone || null,
      Street: m ? m[1] : c.address || null, ZipCode: m ? m[2] : null, City: m ? m[3] : null, ExternalReference: 'msp-' + c.id });
    guid = r.ContactGuid || r.contactGuid;
    if (!guid) throw new Error('Dinero oprettede ikke kontakten.');
  }
  db.prepare('UPDATE customers SET dinero_contact=? WHERE id=?').run(guid, c.id);
  return guid;
}
// Linjer til Dinero. Procentrabat sendes som linjens rabat (Discount er i procent i Dinero).
// Rabat i kr. sendes som en linje med negativt beløb lige under, så beløbet passer på øren.
function dineroLines(lines, account) {
  const out = [];
  for (const l of lines) {
    const pl = { Description: l.description.slice(0, 250), Quantity: l.qty, BaseAmountValue: l.unit_price, AccountNumber: account, Unit: UNIT[l.unit] || 'parts', LineType: 'Product' };
    if (l.discount && l.discount_type !== 'kr') pl.Discount = Math.min(l.discount, 100);
    out.push(pl);
    if (l.discount && l.discount_type === 'kr' && discountOf(l) > 0) out.push({ Description: `Rabat: ${l.description}`.slice(0, 250), Quantity: 1, BaseAmountValue: -discountOf(l), AccountNumber: account, Unit: 'parts', LineType: 'Product' });
  }
  return out;
}
const UNIT = { 'mdr.': 'month', timer: 'hours', 'stk.': 'parts', km: 'km' };
// Send én kladde til Dinero. Bogføres, hvis det er slået til.
async function pushToDinero(id) {
  if (!dineroConfigured()) throw new Error('Dinero API er ikke sat op endnu. Brug CSV-eksport.');
  const inv = db.prepare('SELECT * FROM invoices WHERE id=?').get(id);
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(inv.customer_id);
  const lines = db.prepare('SELECT * FROM invoice_lines WHERE invoice_id=?').all(id);
  const account = Number(C().cfg('dinero_account')) || 1000;
  const r = await api('POST', '/invoices', { ContactGuid: await contactFor(c), Currency: 'DKK', Language: 'da-DK', ShowLinesInclVat: false,
    Date: new Date().toISOString().slice(0, 10), ExternalReference: `MSP-${id}`, Description: `Faktura ${inv.period}`, Comment: `Portalens faktura #${id}`,
    ProductLines: dineroLines(lines, account) });
  const guid = r.Guid || r.guid; if (!guid) throw new Error('Dinero returnerede ikke et faktura-ID.');
  db.prepare("UPDATE invoices SET dinero_guid=?, status='exported' WHERE id=?").run(guid, id);
  let booked = null;
  if (C().cfg('dinero_book') === '1') {
    const b = await api('POST', `/invoices/${guid}/book`, { Timestamp: r.TimeStamp || r.Timestamp || r.timestamp });
    booked = b.Number ?? b.number ?? null;
    db.prepare('UPDATE invoices SET dinero_ref=? WHERE id=?').run(booked != null ? String(booked) : 'bogført', id);
  }
  return { guid, booked };
}
// Bogført faktura som PDF fra Dinero (til mail sammen med månedsrapporten). null, hvis Dinero ikke leverer en PDF.
async function dineroPdf(guid) {
  if (!dineroConfigured()) return null;
  const r = await fetch(`${API()}/v1/${encodeURIComponent(C().cfg('dinero_org_id'))}/invoices/${encodeURIComponent(guid)}`, { signal: AbortSignal.timeout(30000),
    headers: { Authorization: 'Bearer ' + (await token()), Accept: 'application/octet-stream' } });
  if (!r.ok) return null;
  const buf = Buffer.from(await r.arrayBuffer());
  return buf.subarray(0, 5).toString() === '%PDF-' ? buf : null;
}
// Hent status for sendte fakturaer: fakturanummer, når den er bogført, og betaling (Paid, Overdue m.fl.)
const pick = (o, k) => o[k] ?? o[k[0].toLowerCase() + k.slice(1)];
async function syncOne(inv) {
  const r = await api('GET', `/invoices/${inv.dinero_guid}`);
  const number = pick(r, 'Number'), st = pick(r, 'Status'), pay = pick(r, 'PaymentStatus'), total = Number(pick(r, 'TotalInclVat'));
  const isPaid = /^(paid|overpaid)$/i.test(pay || '') || /^(paid|overpaid)$/i.test(st || '');
  db.prepare("UPDATE invoices SET dinero_ref=COALESCE(?, dinero_ref), dinero_status=?, due_date=COALESCE(?, due_date), dinero_total=COALESCE(?, dinero_total), dinero_synced=datetime('now'), status=? WHERE id=?")
    .run(number != null && number !== 0 ? String(number) : null, pay || st || null, pick(r, 'PaymentDate') || null, total > 0 ? total : null, isPaid ? 'paid' : inv.status, inv.id);
  return isPaid;
}

// ---------- Valg af regnskabsprogram ----------
// Nye fakturaer går til Numina, når nøglen er udfyldt og valgt, ellers til Dinero. Sendte fakturaer følger det program, de er sendt til (ext).
const NU = require('./numina');
const useNumina = () => NU.configured() && C().cfg('numina_use') === '1';
const system = () => (useNumina() ? 'Numina' : 'Dinero');
const systemOf = (inv) => (inv.ext === 'numina' ? 'Numina' : inv.dinero_guid || inv.source ? 'Dinero' : system());
const configured = () => useNumina() || dineroConfigured();
const canSync = (inv) => !!inv.dinero_guid && (inv.ext === 'numina' ? NU.configured() : dineroConfigured());
async function push(id) {
  const inv = db.prepare('SELECT * FROM invoices WHERE id=?').get(id);
  if (!inv) throw new Error('Fakturaen findes ikke.');
  if (inv.dinero_guid) throw new Error(`Faktura #${id} er allerede sendt til ${systemOf(inv)}.`);
  if (inv.status !== 'approved') throw new Error(`Faktura #${id} skal godkendes, før den sendes.`);
  if (!useNumina()) return pushToDinero(id);
  return NU.push(inv, db.prepare('SELECT * FROM customers WHERE id=?').get(inv.customer_id), db.prepare('SELECT * FROM invoice_lines WHERE invoice_id=? ORDER BY id').all(id));
}
const syncInvoice = (inv) => (inv.ext === 'numina' ? NU.sync(inv) : syncOne(inv));
// Bogfør (hvis den ikke er bogført) og lad Numina maile fakturaen til kunden. Kun Numina. Kaldes kun, når en bruger trykker
const canMail = (inv) => !inv.source && !/^credited$/.test(inv.dinero_status || '') && (inv.dinero_guid ? inv.ext === 'numina' && NU.configured() : inv.status === 'approved' && useNumina());
const mailing = new Set();
async function mailInvoice(id, { to = null, again = false } = {}) {
  const get = () => db.prepare('SELECT * FROM invoices WHERE id=?').get(id);
  let inv = get();
  if (!inv || !canMail(inv)) throw new Error(`Faktura #${id} skal være godkendt og høre til Numina, før den kan sendes til kunden.`);
  if (mailing.has(id)) throw new Error(`Faktura #${id} er ved at blive sendt.`);
  mailing.add(id);
  try {
    if (!inv.dinero_guid) { await push(id); inv = get(); }
    return await NU.mail(inv, { to, again });
  } finally { mailing.delete(id); }
}
const pdfOf = (inv) => (!canSync(inv) ? null : inv.ext === 'numina' ? NU.pdf(inv.dinero_guid) : dineroPdf(inv.dinero_guid));
// Én faktura, der fejler (fx slettet i regnskabsprogrammet), må ikke stoppe resten
async function syncAll() {
  const list = db.prepare("SELECT * FROM invoices WHERE dinero_guid IS NOT NULL AND status!='paid' ORDER BY id").all().filter(canSync), errors = [];
  let paid = 0, adopted = 0;
  for (const inv of list) try { if (await syncInvoice(inv)) paid++; if (inv.adopted) adopted++; } catch (e) { errors.push(`#${inv.id}: ${e.message}`); if (/login|for mange/.test(e.message)) break; }
  return { checked: list.length - errors.length, paid, adopted, errors };
}
// Betalingsstatus plus fakturaer, der er lavet i Numina
async function refresh() {
  const r = await syncAll(); r.pulled = { added: 0, waiting: 0 };
  if (useNumina() && C().cfg('numina_pull') === '1') try {
    r.pulled = await require('./dineroimport').pullNumina();
    if (r.pulled.added) require('./db').audit(null, 'billing.pulled', null, `${r.pulled.added} fakturaer fra Numina`);
  } catch (e) { r.errors.push(e.message); }
  if (NU.customersOn()) r.errors.push(...((await NU.syncCustomers())?.errors || []));
  return r;
}
// Hver time med Numina, hver 6. time med Dinero
let lastSync = 0;
function tick() {
  try { autoDrafts(); } catch (e) { console.error('Automatiske kladder:', e.message); }
  if ((!dineroConfigured() && !NU.configured()) || Date.now() - lastSync < (useNumina() ? 1 : 6) * 3600e3) return;
  lastSync = Date.now();
  refresh().then((r) => r.errors.forEach((e) => console.error('Fakturastatus:', e))).catch((e) => console.error('Fakturastatus:', e.message));
}
async function testDinero() {
  if (!dineroConfigured()) throw new Error('Udfyld Client ID, secret, API-nøgle og organisations-ID.');
  tok = null; await token();
  const r = await api('GET', '/contacts?fields=Name&pageSize=1');
  return r.Pagination?.Result ?? r.Pagination?.ResultWithoutFilter ?? (r.Collection || []).length;
}

const cfgBook = () => (useNumina() ? NU.book() : C().cfg('dinero_book') === '1');
const STATUS = { draft: 'kladde', approved: 'godkendt', exported: 'sendt', paid: 'betalt' };
// Dineros betalingsstatus på dansk
const PAY = { paid: 'betalt', overpaid: 'overbetalt', overdue: 'forfalden', booked: 'bogført', partiallypaid: 'delvist betalt', credited: 'krediteret', covered: 'betalt, ikke afstemt' };
const payLabel = (s, inv = {}) => (!s ? '' : /^draft$/i.test(s) ? `kladde i ${systemOf(inv)}` : PAY[String(s).toLowerCase()] || s);
module.exports = { STATUS, payLabel, system, systemOf, configured, canSync, push, syncInvoice, syncAll, refresh, pdfOf, canMail, mailInvoice, autoDrafts, waiting, minInvoice, defer, canDefer, discard, rateOf, tick, generate, recalc, gross, discountOf, net, discountLabel, toCsv, testDinero, cfgBook };
