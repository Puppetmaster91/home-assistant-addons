// Udløb: licenser, abonnementer, domæner, certifikater og aftaler pr. kunde, samt garanti og service på produkter.
// Et dagligt job sender en samlet mail om det, der nærmer sig udløb, og fornyer automatisk det, der er sat til det.
const { db, getSettings, setSetting } = require('./db');
const lib = require('./lib');

db.exec(`
CREATE TABLE IF NOT EXISTS renewals (
  id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'license', name TEXT NOT NULL, vendor TEXT, quantity INTEGER,
  expires_on TEXT NOT NULL, period_months INTEGER NOT NULL DEFAULT 12, auto_renew INTEGER NOT NULL DEFAULT 0,
  notify_days INTEGER NOT NULL DEFAULT 60, notify_customer INTEGER NOT NULL DEFAULT 0,
  cost REAL, price REAL, reference TEXT, notes TEXT, renewed_at TEXT, created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_renewals_exp ON renewals(expires_on);
CREATE TABLE IF NOT EXISTS renewal_notices (key TEXT NOT NULL, stage TEXT NOT NULL, sent_at TEXT DEFAULT (datetime('now')), PRIMARY KEY (key, stage));
`);
{ const rc = db.prepare('PRAGMA table_info(renewals)').all().map((c) => c.name);
  if (!rc.includes('bill')) db.exec('ALTER TABLE renewals ADD COLUMN bill INTEGER NOT NULL DEFAULT 0'); // faktureres via portalen
  if (!rc.includes('billed_to')) db.exec('ALTER TABLE renewals ADD COLUMN billed_to TEXT');
  if (!rc.includes('auto_check')) db.exec('ALTER TABLE renewals ADD COLUMN auto_check INTEGER NOT NULL DEFAULT 0'); // hent udløbsdatoen selv (domæne/certifikat)
  if (!rc.includes('checked_at')) db.exec('ALTER TABLE renewals ADD COLUMN checked_at TEXT');
  if (!rc.includes('check_error')) db.exec('ALTER TABLE renewals ADD COLUMN check_error TEXT'); }
{ const dc = db.prepare('PRAGMA table_info(devices)').all().map((c) => c.name);
  if (!dc.includes('warranty_end')) db.exec('ALTER TABLE devices ADD COLUMN warranty_end TEXT'); } // garanti på enheder (fx fra UniFi), uden et produkt

const KINDS = { license: 'Licens', subscription: 'Abonnement', domain: 'Domæne', cert: 'Certifikat (SSL)', support: 'Support- og serviceaftale', contract: 'Kundeaftale', other: 'Andet' };
const PERIODS = { 0: 'Engang', 1: 'Månedlig', 3: 'Kvartalsvis', 12: 'Årlig', 24: 'Hvert 2. år', 36: 'Hvert 3. år' };
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: process.env.TZ || 'Europe/Copenhagen' });
const daysTo = (d) => Math.round((Date.parse(d + 'T00:00:00Z') - Date.parse(today() + 'T00:00:00Z')) / 864e5);
const addMonths = (d, n) => { const x = new Date(d + 'T00:00:00Z'), day = x.getUTCDate(); x.setUTCDate(1); x.setUTCMonth(x.getUTCMonth() + n); const last = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).getUTCDate(); x.setUTCDate(Math.min(day, last)); return x.toISOString().slice(0, 10); };
const validDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(Date.parse(s));

function state(r) {
  const daysLeft = daysTo(r.expires_on);
  return { daysLeft, state: daysLeft < 0 ? 'expired' : daysLeft <= r.notify_days ? 'soon' : 'ok' };
}
const forCustomer = (cid) => db.prepare('SELECT * FROM renewals WHERE customer_id=? ORDER BY expires_on').all(cid).map((r) => ({ ...r, s: state(r) }));

const clean = (v, n = 120) => String(v ?? '').trim().slice(0, n) || null;
const num = (v) => (v === '' || v == null || isNaN(Number(v)) ? null : Number(v));
function fields(b) {
  return { kind: KINDS[b.kind] ? b.kind : 'other', name: clean(b.name, 120), vendor: clean(b.vendor, 60), quantity: num(b.quantity) == null ? null : Math.max(0, Math.round(num(b.quantity))),
    expires_on: validDate(b.expires_on) ? b.expires_on : null, period_months: PERIODS[b.period_months] ? Number(b.period_months) : 12, auto_renew: b.auto_renew ? 1 : 0,
    notify_days: Math.min(365, Math.max(0, Math.round(num(b.notify_days) ?? 60))), notify_customer: b.notify_customer ? 1 : 0,
    cost: num(b.cost), price: num(b.price), bill: b.bill ? 1 : 0, auto_check: b.auto_check && ['domain', 'cert'].includes(b.kind) ? 1 : 0, reference: clean(b.reference, 120), notes: clean(b.notes, 1000) };
}

// Fornyer én periode frem (eller til en given dato) og nulstiller advarslerne
function renew(r, to) {
  const next = validDate(to) ? to : addMonths(r.expires_on, r.period_months || 12);
  db.prepare("UPDATE renewals SET expires_on=?, renewed_at=datetime('now') WHERE id=?").run(next, r.id);
  db.prepare('DELETE FROM renewal_notices WHERE key=?').run('r' + r.id);
  return next;
}

// Alt, der udløber inden for `days` dage (og det, der allerede er udløbet inden for 30 dage), på tværs af kunder
function upcoming(days = 90, { customerId } = {}) {
  const cf = customerId ? ' AND x.customer_id=' + Number(customerId) : '';
  const items = [];
  for (const r of db.prepare(`SELECT x.*, c.name cname, c.code ccode FROM renewals x JOIN customers c ON c.id=x.customer_id WHERE 1=1${cf}`).all()) {
    const s = state(r);
    if (s.daysLeft <= days && s.daysLeft >= -30) items.push({ key: 'r' + r.id, id: r.id, cid: r.customer_id, cname: r.cname, ccode: r.ccode, type: KINDS[r.kind], name: r.name + (r.quantity ? ` (${r.quantity} stk.)` : ''), date: r.expires_on, ...s, auto: !!r.auto_renew, notifyDays: r.notify_days, renewal: r });
  }
  for (const p of db.prepare(`SELECT x.*, c.name cname, c.code ccode FROM products x JOIN customers c ON c.id=x.customer_id WHERE 1=1${cf}`).all()) {
    const w = lib.warranty(p);
    if (w.daysLeft <= days && w.daysLeft >= -30) items.push({ key: 'w' + p.id, cid: p.customer_id, cname: p.cname, ccode: p.ccode, type: 'Garanti', name: p.name, date: w.end, daysLeft: w.daysLeft, state: w.daysLeft < 0 ? 'expired' : w.daysLeft <= 90 ? 'soon' : 'ok', notifyDays: 90 });
    if (w.service && w.service.daysLeft <= days && w.service.daysLeft >= -30) items.push({ key: 's' + p.id, cid: p.customer_id, cname: p.cname, ccode: p.ccode, type: 'Serviceaftale', name: `${p.name}${p.service_level ? ' · ' + p.service_level : ''}`, date: w.service.end, daysLeft: w.service.daysLeft, state: w.service.daysLeft < 0 ? 'expired' : w.service.daysLeft <= 60 ? 'soon' : 'ok', notifyDays: 60 });
  }
  // Garanti sat direkte på en enhed (springes over, hvis der er et produkt med samme serienummer)
  for (const d of db.prepare(`SELECT x.*, c.name cname, c.code ccode FROM devices x JOIN customers c ON c.id=x.customer_id WHERE x.warranty_end IS NOT NULL${cf}
    AND NOT EXISTS (SELECT 1 FROM products p WHERE p.customer_id=x.customer_id AND x.serial IS NOT NULL AND upper(p.serial)=x.serial)`).all()) {
    const dl = daysTo(d.warranty_end);
    if (dl <= days && dl >= -30) items.push({ key: 'd' + d.id, cid: d.customer_id, cname: d.cname, ccode: d.ccode, type: 'Garanti (enhed)', name: `${d.name}${d.model ? ' · ' + d.model : ''}`, date: d.warranty_end, daysLeft: dl, state: dl < 0 ? 'expired' : dl <= 90 ? 'soon' : 'ok', notifyDays: 90 });
  }
  return items.sort((a, b) => a.daysLeft - b.daysLeft || a.cname.localeCompare(b.cname, 'da'));
}

// ---------- Automatisk udløbsdato: certifikat fra serveren, domæne via RDAP ----------
// Værten tages fra referencen (eller navnet), fx "www.firma.dk", "https://firma.dk:8443/" eller "firma.dk"
function hostOf(r) {
  for (const v of [r.reference, r.name]) {
    const s = String(v || '').trim(); if (!s) continue;
    try { const u = new URL(/^[a-z]+:\/\//i.test(s) ? s : 'https://' + s); if (/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname) || /^\d+\.\d+\.\d+\.\d+$/.test(u.hostname)) return { host: u.hostname.toLowerCase(), port: Number(u.port) || 443 }; } catch { /* næste */ }
  }
  return null;
}
function certExpiry(host, port = 443) {
  return new Promise((resolve, reject) => {
    const s = require('tls').connect({ host, port, servername: /^\d+\.\d+\.\d+\.\d+$/.test(host) ? undefined : host, rejectUnauthorized: false, timeout: 10000 }, () => {
      const c = s.getPeerCertificate(); s.end();
      if (!c || !c.valid_to) return reject(new Error('Serveren sendte intet certifikat.'));
      resolve(new Date(c.valid_to).toISOString().slice(0, 10));
    });
    s.on('timeout', () => s.destroy(new Error('Timeout')));
    s.on('error', (e) => reject(new Error(e.code === 'ENOTFOUND' ? `${host} findes ikke i DNS.` : e.message)));
  });
}
async function domainExpiry(host) {
  // Registrerbart domæne: de to sidste led (tre for fx co.uk)
  const parts = host.split('.'), two = /^(co|com|org|net|ac|gov)\.[a-z]{2}$/.test(parts.slice(-2).join('.'));
  const domain = parts.slice(two ? -3 : -2).join('.');
  const base = (process.env.RDAP_URL || 'https://rdap.org').replace(/\/$/, '');
  const r = await fetch(`${base}/domain/${encodeURIComponent(domain)}`, { headers: { Accept: 'application/rdap+json, application/json' }, redirect: 'follow', signal: AbortSignal.timeout(15000) });
  if (r.status === 404) throw new Error(`Registret kender ikke ${domain}, eller endelsen har ingen RDAP.`);
  if (!r.ok) throw new Error(`RDAP svarede ${r.status} for ${domain}.`);
  const j = await r.json();
  const ev = (j.events || []).find((e) => /expiration/i.test(e.eventAction));
  if (!ev?.eventDate) throw new Error(`Registret oplyser ikke udløbsdatoen for ${domain}.`);
  return new Date(ev.eventDate).toISOString().slice(0, 10);
}
// Henter datoen for én post og gemmer den. Ændres datoen, nulstilles advarslerne (fx når kunden selv har fornyet).
async function check(r) {
  const h = hostOf(r);
  try {
    if (!h) throw new Error('Skriv domænet eller værten i Reference, fx firma.dk eller www.firma.dk.');
    const d = r.kind === 'cert' ? await certExpiry(h.host, h.port) : await domainExpiry(h.host);
    db.prepare("UPDATE renewals SET checked_at=datetime('now'), check_error=NULL, expires_on=? WHERE id=?").run(d, r.id);
    if (d !== r.expires_on) db.prepare('DELETE FROM renewal_notices WHERE key=?').run('r' + r.id);
    return { ok: true, date: d, changed: d !== r.expires_on };
  } catch (e) {
    db.prepare("UPDATE renewals SET checked_at=datetime('now'), check_error=? WHERE id=?").run(String(e.message).slice(0, 200), r.id);
    return { ok: false, error: e.message };
  }
}
async function checkAll() {
  let ok = 0, failed = 0;
  for (const r of db.prepare("SELECT * FROM renewals WHERE auto_check=1 AND kind IN ('domain','cert')").all()) (await check(r)).ok ? ok++ : failed++;
  return { ok, failed };
}

// Sag om fornyelse: oprettes én gang pr. periode, når noget (som ikke fornyes automatisk) når advarselsgrænsen
function renewalTickets(due) {
  if (getSettings().renew_ticket !== '1') return 0;
  const seen = db.prepare("SELECT 1 FROM renewal_notices WHERE key=? AND stage='ticket'"), ins = db.prepare("INSERT OR IGNORE INTO renewal_notices(key,stage) VALUES (?,'ticket')");
  const { createTicket } = require('./routes/tickets');
  let n = 0;
  for (const it of due.filter((x) => !x.auto && x.daysLeft >= 0 && !(x.renewal?.auto_check && x.renewal.check_error) && !seen.get(x.key))) { // ikke på en dato, der ikke kunne hentes
    const r = it.renewal;
    createTicket({ customerId: it.cid, subject: `Fornyelse: ${it.type} – ${it.name}, udløber ${fmt(it.date)}`, priority: it.daysLeft <= 7 ? 'high' : 'low', userId: null, source: 'renewal', fields: { sla_excluded: 1 },
      body: `Oprettet automatisk, fordi ${it.type.toLowerCase()} "${it.name}" udløber ${fmt(it.date)} (om ${it.daysLeft} dage).${r ? `${r.vendor ? '\nLeverandør: ' + r.vendor : ''}${r.reference ? '\nReference: ' + r.reference : ''}${r.price ? `\nSalgspris pr. periode: ${r.price} kr.${r.bill ? ' Kommer med på næste fakturakladde.' : ''}` : ''}\n\nForny hos leverandøren, og tryk så Forny under kunden → Garanti og licenser, så datoen rykkes frem.` : '\n\nTilbyd kunden en forlængelse eller ny garanti/serviceaftale.'}` });
    ins.run(it.key); n++;
  }
  return n;
}

// ---------- Dagligt job ----------
const stageOf = (it) => (it.daysLeft < 0 ? 'expired' : it.daysLeft <= 7 ? '7' : it.daysLeft <= 30 ? '30' : it.daysLeft <= it.notifyDays ? 'first' : null);
const STAGE_TXT = { first: 'nærmer sig', 30: 'under 30 dage', 7: 'under 7 dage', expired: 'udløbet' };
const fmt = (d) => d.split('-').reverse().join('.');

function recipients() {
  const s = getSettings();
  const list = String(s.renew_mail_to || '').split(/[,;\s]+/).filter((x) => /^[^@\s]+@[^@\s]+$/.test(x));
  if (list.length) return list;
  const rbac = require('./rbac');
  return db.prepare("SELECT * FROM users WHERE role!='customer' AND deleted_at IS NULL").all().filter((u) => require('./users').canLogin(u) && rbac.resolve(u).areas.has('director')).map((u) => u.email);
}

async function run({ force = false } = {}) {
  const t = today(), s = getSettings();
  // Automatisk fornyelse af det, der er udløbet og sat til at forny sig selv
  const auto = [];
  for (const r of db.prepare("SELECT r.*, c.name cname FROM renewals r JOIN customers c ON c.id=r.customer_id WHERE auto_renew=1 AND period_months>0 AND expires_on<?").all(t)) {
    let next = r.expires_on; while (next < t) next = addMonths(next, r.period_months);
    renew(r, next); auto.push(`${r.cname}: ${r.name} er fornyet automatisk til ${fmt(next)}`);
  }
  let checked = null;
  try { checked = await checkAll(); } catch (e) { console.error('Udløbsdato-tjek:', e.message); }
  const due = upcoming(365).map((it) => ({ ...it, stage: stageOf(it) })).filter((it) => it.stage && !(it.auto && it.stage !== 'expired' && it.stage !== 'first'));
  let tickets = 0;
  try { tickets = renewalTickets(due); } catch (e) { console.error('Fornyelsessager:', e.message); }
  const seen = db.prepare('SELECT 1 FROM renewal_notices WHERE key=? AND stage=?');
  const fresh = due.filter((it) => force || !seen.get(it.key, it.stage));
  const mail = require('./mail');
  let sent = 0, cust = 0;
  if ((fresh.length || auto.length) && mail.on() && s.renew_mail_enabled !== '0') {
    const base = (s.public_url || process.env.PUBLIC_URL || '').replace(/\/$/, '');
    const lines = fresh.map((it) => `• ${it.cname}: ${it.type} – ${it.name}, ${it.daysLeft < 0 ? 'udløb' : 'udløber'} ${fmt(it.date)} (${it.daysLeft < 0 ? -it.daysLeft + ' dage siden' : it.daysLeft === 0 ? 'i dag' : 'om ' + it.daysLeft + ' dage'})${it.auto ? ', fornyes automatisk' : ''}`);
    const text = [fresh.length ? `Disse ting nærmer sig udløb:\n\n${lines.join('\n')}` : '', auto.length ? `Fornyet automatisk:\n\n${auto.map((x) => '• ' + x).join('\n')}` : '', base ? `Se alt, der udløber, her: ${base}/renewals` : ''].filter(Boolean).join('\n\n');
    const r = await mail.send({ to: recipients(), subject: `Udløb: ${fresh.length} ${fresh.length === 1 ? 'ting' : 'ting'} kræver opmærksomhed`, text });
    if (r !== null) sent = 1;
    // Kunden får besked én gang, når en licens eller aftale med "giv kunden besked" nærmer sig udløb
    for (const it of fresh.filter((x) => x.renewal?.notify_customer && x.stage === 'first')) {
      const c = db.prepare('SELECT * FROM customers WHERE id=?').get(it.cid);
      if (!c?.email) continue;
      await mail.send({ to: c.email, subject: `${it.type} udløber ${fmt(it.date)}: ${it.renewal.name}`,
        text: `Hej${c.contact_name ? ' ' + c.contact_name.split(' ')[0] : ''}\n\nDin ${it.type.toLowerCase()} "${it.renewal.name}"${it.renewal.quantity ? ` (${it.renewal.quantity} stk.)` : ''} udløber den ${fmt(it.date)}.\n${it.auto ? 'Den fornyes automatisk, så du skal ikke gøre noget.' : 'Vi kontakter dig om fornyelse. Har du spørgsmål, så svar bare på denne mail.'}\n\nVenlig hilsen\n${s.company_name || 'Din IT-partner'}` });
      cust++;
    }
  }
  const ins = db.prepare('INSERT OR IGNORE INTO renewal_notices(key,stage) VALUES (?,?)');
  if (sent) for (const it of fresh) ins.run(it.key, it.stage); // uden mail sendes de, når mail bliver slået til
  setSetting('renew_last', JSON.stringify({ at: new Date().toISOString(), items: fresh.length, auto: auto.length, mailed: !!sent, customers: cust, tickets, checked }));
  return { items: fresh.length, auto: auto.length, mailed: !!sent, customers: cust, tickets, checked };
}

function tick() {
  const s = getSettings(), now = new Date().toLocaleTimeString('sv-SE', { timeZone: process.env.TZ || 'Europe/Copenhagen', hour12: false }).slice(0, 5);
  if (s.renew_auto_date === today() || now < '07:00') return;
  setSetting('renew_auto_date', today());
  run().catch((e) => console.error('Udløbs-fejl:', e.message));
}

module.exports = { KINDS, PERIODS, state, forCustomer, fields, renew, upcoming, run, tick, addMonths, check, checkAll, hostOf };
