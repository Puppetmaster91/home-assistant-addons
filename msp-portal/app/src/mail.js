// E-mail: SMTP sender mails fra sager, IMAP henter svar og lægger dem i den rigtige sag.
// En sag genkendes på Message-ID (In-Reply-To/References) og ellers på [INC-12] i emnet.
const crypto = require('crypto');
const { db, audit, getSettings } = require('./db');
const { cfg } = require('./config');

db.exec(`CREATE TABLE IF NOT EXISTS mail_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT DEFAULT (datetime('now')), direction TEXT NOT NULL,   -- out | in
  ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
  message_id TEXT, addr TEXT, subject TEXT, status TEXT, error TEXT
);
CREATE INDEX IF NOT EXISTS idx_mail_msgid ON mail_log(message_id);`);
db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES ('public_url','')").run();
{
  const tc = db.prepare('PRAGMA table_info(tickets)').all().map((c) => c.name);
  if (!tc.includes('notify_email')) db.exec('ALTER TABLE tickets ADD COLUMN notify_email TEXT');
  const mc = db.prepare('PRAGMA table_info(ticket_messages)').all().map((c) => c.name);
  if (!mc.includes('via')) db.exec('ALTER TABLE ticket_messages ADD COLUMN via TEXT');
  const cc = db.prepare('PRAGMA table_info(contact_requests)').all().map((c) => c.name);
  if (!cc.includes('to_addr')) db.exec('ALTER TABLE contact_requests ADD COLUMN to_addr TEXT');
}

const on = () => cfg('mail_enabled') === '1' && !!cfg('smtp_host');
const K = () => require('./cases');
const fromAddr = () => {
  const f = cfg('mail_from') || cfg('smtp_user') || '';
  return /<([^>]+)>/.exec(f)?.[1] || f;
};
const domain = () => (fromAddr().split('@')[1] || 'msp-portal.local').toLowerCase();
const baseUrl = () => (getSettings().public_url || process.env.PUBLIC_URL || '').replace(/\/$/, '');

let transport = null, transportKey = '';
function smtp() {
  const port = Number(cfg('smtp_port')) || 587;
  const key = [cfg('smtp_host'), port, cfg('smtp_user'), cfg('smtp_pass'), cfg('smtp_insecure')].join('|');
  if (!transport || key !== transportKey) {
    transport = require('nodemailer').createTransport({
      host: cfg('smtp_host'), port, secure: port === 465, requireTLS: port === 587,
      auth: cfg('smtp_user') ? { user: cfg('smtp_user'), pass: cfg('smtp_pass') } : undefined,
      connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000,
      ...(cfg('smtp_insecure') === '1' ? { tls: { rejectUnauthorized: false } } : {}),
    });
    transportKey = key;
  }
  return transport;
}

async function send({ to, subject, text, ticketId = null, inReplyTo = null, references = [], attachments }) {
  const list = [...new Set([].concat(to).filter(Boolean).map((x) => String(x).trim().toLowerCase()))];
  if (!on() || !list.length) return null;
  const messageId = `<${ticketId ? 't' + ticketId + '.' : ''}${crypto.randomBytes(8).toString('hex')}@${domain()}>`;
  try {
    await smtp().sendMail({
      from: cfg('mail_from') || cfg('smtp_user'), to: list.join(', '), subject, text, messageId, attachments,
      inReplyTo: inReplyTo || undefined, references: references.length ? references : undefined,
      headers: { 'Auto-Submitted': 'auto-generated', 'X-MSP-Ticket': ticketId ? String(ticketId) : undefined },
    });
    db.prepare("INSERT INTO mail_log(direction,ticket_id,message_id,addr,subject,status) VALUES ('out',?,?,?,?, 'sent')").run(ticketId, messageId, list.join(', '), subject);
    return messageId;
  } catch (e) {
    db.prepare("INSERT INTO mail_log(direction,ticket_id,message_id,addr,subject,status,error) VALUES ('out',?,?,?,?, 'failed',?)").run(ticketId, messageId, list.join(', '), subject, e.message.slice(0, 300));
    console.error('Mail fejlede:', e.message);
    return null;
  }
}

// ---------- Mails fra sager ----------
// Modtagere hos kunden: den der oprettede sagen (hvis det er en kundebruger), kundens kontakt-e-mail og logins, der følger alle sager.
// Kunden vælger selv under Min profil (users.case_mail): off, own (egne sager) eller all. NULL = standard: egne sager, og alle for kontakt-e-mailen.
// must: mails, der kræver et svar (godkendelse af en change), sendes uanset valget.
const CASE_MAIL = { all: 'Alle firmaets sager', own: 'Kun sager, jeg selv har oprettet', off: 'Ingen mails om sager' };
function caseMailOf(u) {
  if (CASE_MAIL[u.case_mail]) return u.case_mail;
  const c = db.prepare('SELECT email FROM customers WHERE id=?').get(u.customer_id);
  return c?.email && c.email.trim().toLowerCase() === u.email.toLowerCase() ? 'all' : 'own';
}
function customerRecipients(t, { must = false } = {}) {
  const out = [];
  const logins = db.prepare("SELECT id, email, customer_id, case_mail, active FROM users WHERE customer_id=? AND role='customer' AND deleted_at IS NULL").all(t.customer_id);
  const wants = (u) => { const m = caseMailOf(u); return m === 'all' || (m === 'own' && u.id === t.created_by); };
  for (const u of logins) if (u.active && (wants(u) || (must && u.id === t.created_by))) out.push(u.email);
  const c = db.prepare('SELECT email FROM customers WHERE id=?').get(t.customer_id);
  if (c?.email) { const u = logins.find((x) => x.email.toLowerCase() === c.email.trim().toLowerCase()); if (!u || must || wants(u)) out.push(c.email); }
  if (t.notify_email) out.push(...String(t.notify_email).split(/[,;\s]+/));
  return out.filter((x) => /@/.test(x));
}
function threadRefs(ticketId) {
  const ids = db.prepare("SELECT message_id FROM mail_log WHERE ticket_id=? AND message_id IS NOT NULL ORDER BY id").all(ticketId).map((r) => r.message_id);
  return { last: ids[ids.length - 1] || null, refs: ids.slice(-10) };
}
const subjectFor = (t) => `[${K().ref(t)}] ${t.subject}`;
function footer(t, forCustomer = true) {
  const url = baseUrl();
  const link = url ? `${url}${forCustomer ? '/portal/tickets/' : '/tickets/'}${t.id}` : '';
  return `\n\n--\n${forCustomer ? 'Svar på denne mail for at skrive i sagen. Lad sagsnummeret i emnet stå.' : 'Sagen i portalen:'}${link ? '\n' + link : ''}\n${getSettings().company_name || ''}`;
}

async function notifyCustomer(ticketId, body, { intro = '', must = false } = {}) {
  const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(ticketId);
  if (!t || !on() || t.kind === 'problem') return null; // problemsager er interne
  const r = threadRefs(t.id);
  return send({ to: customerRecipients(t, { must }), subject: subjectFor(t), text: `${intro ? intro + '\n\n' : ''}${body}${footer(t)}`, ticketId: t.id, inReplyTo: r.last, references: r.refs });
}
async function notifyStaff(ticketId, body, who) {
  if (!on() || cfg('mail_notify_staff') === '0') return null;
  const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(ticketId);
  if (!t) return null;
  const to = t.assigned_to ? db.prepare('SELECT email FROM users WHERE id=? AND active=1').all(t.assigned_to)
    : require('./rbac').usersWith({ area: 'director' });
  const c = db.prepare('SELECT name FROM customers WHERE id=?').get(t.customer_id);
  return send({ to: to.map((u) => u.email), subject: `${subjectFor(t)} · svar fra ${c?.name || 'kunden'}`, text: `${who} skrev:\n\n${body}${footer(t, false)}`, ticketId: null });
}

// ---------- Indgående mail ----------
// Fjerner citeret tekst ("Den ... skrev:", "On ... wrote:", "> ...", Outlook-hoveder)
function stripQuoted(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const out = [];
  for (const l of lines) {
    if (/^\s*(Den|On|Le|Am|El)\s.+\b(skrev|wrote|a écrit|schrieb|escribió)\b.*:\s*$/i.test(l)) break;
    if (/^\s*-{2,}\s*(Original Message|Oprindelig meddelelse|Videresendt|Forwarded)/i.test(l)) break;
    if (/^\s*(Fra|From)\s*:\s.+/i.test(l) && out.length) break; // Outlook-citat
    if (/^\s*_{10,}\s*$/.test(l)) break;
    if (/^\s*>/.test(l)) continue;
    out.push(l);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
const isAuto = (h) => {
  const as = String(h.get('auto-submitted') || '').toLowerCase();
  const prec = String(h.get('precedence') || '').toLowerCase();
  return (as && as !== 'no') || ['bulk', 'junk', 'list', 'auto_reply'].includes(prec) || h.has('x-autoreply') || h.has('x-autorespond') || h.has('list-id');
};

function findTicket(parsed) {
  const ids = [].concat(parsed.inReplyTo || [], parsed.references || []).join(' ').match(/<[^>]+>/g) || [];
  for (const id of ids.reverse()) {
    const r = db.prepare("SELECT ticket_id FROM mail_log WHERE message_id=? AND ticket_id IS NOT NULL").get(id);
    if (r) return r.ticket_id;
    const m = /^<t(\d+)\.[a-f0-9]+@/.exec(id);
    if (m) return Number(m[1]);
  }
  // Sagsnummeret i emnet, fx [INC-12] eller [INC2026012] (formatet fra Indstillinger)
  for (const m of String(parsed.subject || '').matchAll(/\[([^\]]{2,40})\]/g)) { const id = K().parseRef(m[1]); if (id) return id; }
  return null;
}

// Til-adresser: hvilke mails i postkassen portalen skal kigge på. Tomme felter = alle mails (som før).
const addrList = (k) => String(cfg(k) || '').toLowerCase().split(/[\s,;]+/).map((x) => x.trim()).filter((x) => x.includes('@'));
const routing = () => ({ cases: addrList('mail_case_addrs'), leads: addrList('mail_lead_addrs') });
const routingOn = (r = routing()) => r.cases.length > 0 || r.leads.length > 0;
// Modtagerne af en mail: To, Cc, Delivered-To og X-Original-To (aliaser og videresendelse)
function recipientsOf(parsedOrHeaders) {
  const out = new Set();
  const addAll = (v) => { for (const m of String(v || '').toLowerCase().matchAll(/[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}/g)) out.add(m[0]); };
  const p = parsedOrHeaders;
  if (p.to || p.cc) for (const k of ['to', 'cc']) [].concat(p[k] || []).forEach((x) => (x.value || []).forEach((v) => addAll(v.address)));
  if (p.headers?.get) for (const h of ['delivered-to', 'x-original-to']) addAll([].concat(p.headers.get(h) || []).map((x) => (x && typeof x === 'object' ? x.text || (x.value || []).map((v) => v.address).join(' ') : x)).join(' '));
  if (p.raw) addAll(p.raw);
  return [...out];
}
// 'case' | 'lead' | null (ikke til os). Sagsadressen vinder, hvis mailen er sendt til begge.
function routeFor(recipients, r = routing()) {
  if (!routingOn(r)) return 'case';
  if (recipients.some((a) => r.cases.includes(a))) return 'case';
  if (recipients.some((a) => r.leads.includes(a))) return 'lead';
  return null;
}
// Rå mailhoveder (Buffer) til { navn: værdi }, med foldede linjer samlet
function parseHeaders(buf) {
  const out = {};
  for (const line of String(buf || '').replace(/\r?\n[ \t]+/g, ' ').split(/\r?\n/)) {
    const m = /^([\w-]+):\s*(.*)$/.exec(line);
    if (m) { const k = m[1].toLowerCase(); out[k] = out[k] ? out[k] + ' ' + m[2] : m[2]; }
  }
  return out;
}
// Er mailen et svar i en tråd, portalen kender (svar på en sagsmail)?
function isKnownReply(ids) {
  for (const id of String(ids || '').match(/<[^>]+>/g) || []) {
    if (/^<t\d+\.[a-f0-9]+@/.test(id)) return true;
    if (db.prepare("SELECT 1 FROM mail_log WHERE message_id=? AND ticket_id IS NOT NULL").get(id)) return true;
  }
  return false;
}

// Behandler én rå mail. Returnerer hvad der skete (til log og test).
async function processInbound(raw) {
  const { simpleParser } = require('mailparser');
  const p = await simpleParser(raw);
  const from = (p.from?.value?.[0]?.address || '').toLowerCase();
  const name = p.from?.value?.[0]?.name || from;
  const msgId = p.messageId || null;
  const log = (status, ticketId = null, error = null) => db.prepare("INSERT INTO mail_log(direction,ticket_id,message_id,addr,subject,status,error) VALUES ('in',?,?,?,?,?,?)").run(ticketId, msgId, from, (p.subject || '').slice(0, 200), status, error);
  if (!from) { log('ignored', null, 'ingen afsender'); return { status: 'ignored' }; }
  if (msgId && db.prepare("SELECT 1 FROM mail_log WHERE direction='in' AND message_id=?").get(msgId)) return { status: 'duplicate' };
  if (from === fromAddr().toLowerCase() || isAuto(p.headers)) { log('ignored', null, 'autosvar eller egen mail'); return { status: 'ignored' }; }

  const body = stripQuoted(p.text || (p.html ? p.html.replace(/<[^>]+>/g, ' ') : '')).slice(0, 20000) || '(tom besked)';
  // Vedhæftninger og indsatte billeder (ikke små logoer i signaturen) gemmes på sagen
  const files = (p.attachments || []).filter((a) => a.contentDisposition === 'attachment' || (/^image\//.test(a.contentType || '') && (a.size || a.content?.length || 0) > 15000));
  const att = files.map((a) => a.filename || 'vedhaeftning');
  const note = att.length ? `\n\n[Vedhæftet i mailen, ikke gemt i portalen: ${att.join(', ')}]` : '';
  const keep = (ticketId, messageId) => { const r = require('./attachments').saveBuffers(files, { ticketId, messageId, userId: user?.id || null });
    if (r.skipped.length) db.prepare("UPDATE ticket_messages SET body=body||? WHERE id=?").run(`\n\n[For store eller for mange filer, ikke gemt: ${r.skipped.join(', ')}]`, messageId); };
  const user = db.prepare('SELECT * FROM users WHERE lower(email)=? AND deleted_at IS NULL').get(from);
  const cust = user?.customer_id ? db.prepare('SELECT * FROM customers WHERE id=?').get(user.customer_id) : db.prepare('SELECT * FROM customers WHERE lower(email)=?').get(from);

  const route = routeFor(recipientsOf(p));
  const tid = findTicket(p);
  const t = tid && db.prepare('SELECT * FROM tickets WHERE id=?').get(tid);
  if (!t && !route) { log('ignored', null, 'ikke sendt til en af portalens adresser'); return { status: 'ignored' }; }
  const toAddr = (() => { const r = routing(); const rc = recipientsOf(p); return rc.find((a) => r.cases.includes(a) || r.leads.includes(a)) || null; })();
  if (t) {
    // Kun afsendere, der hører til kunden (eller medarbejdere), må skrive i sagen
    const staff = user && user.role !== 'customer';
    const belongs = staff || (user && user.customer_id === t.customer_id) || (cust && cust.id === t.customer_id) || customerRecipients(t).includes(from);
    if (!belongs) { log('rejected', t.id, 'afsenderen hører ikke til kunden'); return { status: 'rejected', ticketId: t.id }; }
    const mid = db.prepare("INSERT INTO ticket_messages(ticket_id,user_id,body,internal,via) VALUES (?,?,?,0,'email')").run(t.id, user?.id || null, (user ? '' : `${name} <${from}> skrev:\n`) + require('./vault').scrub(t.customer_id, body)).lastInsertRowid;
    keep(t.id, mid);
    const reopen = K().isClosed(t) && t.kind === 'incident';
    if (!staff && (t.status === 'waiting' || reopen)) db.prepare("UPDATE tickets SET status='open', resolved_at=NULL, closed_at=NULL, close_code=NULL, close_note=NULL WHERE id=?").run(t.id);
    if (staff && t.kind === 'incident' && !t.first_response_at) db.prepare("UPDATE tickets SET first_response_at=datetime('now') WHERE id=?").run(t.id);
    audit(user?.id || null, 'mail.received', t.customer_id, `${K().ref(t)} fra ${from}`);
    log('added', t.id);
    if (!staff) notifyStaff(t.id, body, name).catch(() => {});
    return { status: 'added', ticketId: t.id, reopened: reopen };
  }
  if (cust && route === 'case') {
    // Ny mail fra en kendt kunde til sagsadressen: ny incident
    const { createTicket } = require('./routes/tickets');
    const id = createTicket({ customerId: cust.id, subject: (p.subject || 'Mail fra kunden').replace(/^(re|sv|fw|fwd|vs)\s*:\s*/i, '').slice(0, 200), body: (user ? '' : `${name} <${from}> skrev:\n`) + body, priority: 'normal', userId: user?.id || null, source: 'email' });
    db.prepare("UPDATE ticket_messages SET via='email' WHERE ticket_id=?").run(id);
    const first = db.prepare('SELECT id FROM ticket_messages WHERE ticket_id=? ORDER BY id LIMIT 1').get(id);
    if (first && files.length) keep(id, first.id);
    if (!user) db.prepare('UPDATE tickets SET notify_email=? WHERE id=?').run(from, id);
    log('created', id);
    notifyCustomer(id, `Tak for din henvendelse. Vi har oprettet sagen og vender tilbage hurtigst muligt.`).catch(() => {});
    notifyStaff(id, body, name).catch(() => {});
    return { status: 'created', ticketId: id };
  }
  // Ukendt afsender, eller mail til henvendelsesadressen: lægges under Henvendelser
  db.prepare('INSERT INTO contact_requests(name,email,message,to_addr) VALUES (?,?,?,?)').run(name.slice(0, 120), from, `${p.subject ? 'Emne: ' + p.subject + '\n\n' : ''}${body}${note}`, toAddr);
  log('contact');
  return { status: 'contact' };
}

// ---------- IMAP ----------
let polling = false, lastPoll = 0, lastError = null;
async function poll({ force = false } = {}) {
  if (!on() || !cfg('imap_host') || polling) return { skipped: true };
  const every = Math.max(1, Number(cfg('imap_poll_minutes')) || 2) * 60e3;
  if (!force && Date.now() - lastPoll < every) return { skipped: true };
  polling = true; lastPoll = Date.now();
  const client = imapClient({ socketTimeout: 60000 });
  const res = { fetched: 0, results: [] };
  try {
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    try {
      let uids = (await client.search({ seen: false }, { uid: true })) || [];
      // Med til-adresser: kig kun på hovederne, og lad andre mails stå urørte og ulæste
      if (routingOn() && uids.length) {
        const keep = [];
        for await (const m of client.fetch({ seen: false }, { uid: true, headers: ['to', 'cc', 'delivered-to', 'x-original-to', 'in-reply-to', 'references'] }, { uid: true })) {
          const h = parseHeaders(m.headers);
          if (routeFor(recipientsOf({ raw: [h.to, h.cc, h['delivered-to'], h['x-original-to']].join(' ') })) || isKnownReply(`${h['in-reply-to'] || ''} ${h.references || ''}`)) keep.push(m.uid);
          else res.skipped = (res.skipped || 0) + 1;
        }
        uids = keep.sort((a, b) => a - b);
      }
      for (const uid of uids.slice(0, 50)) {
        const m = await client.fetchOne(String(uid), { source: true }, { uid: true });
        if (!m?.source) continue;
        res.fetched++;
        try { res.results.push(await processInbound(m.source)); } catch (e) { res.results.push({ status: 'error', error: e.message }); console.error('Indgående mail fejlede:', e.message); }
        await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
      }
    } finally { lock.release(); }
    await client.logout();
    lastError = null;
  } catch (e) {
    lastError = e.message; res.error = e.message;
    try { client.close(); } catch {}
  } finally { polling = false; }
  return res;
}

// IMAP-forbindelse. Kryptering: automatisk (993 = SSL, ellers STARTTLS hvis serveren tilbyder det), SSL, krævet STARTTLS
// eller ingen. Proton Bridge bruger STARTTLS på 1143 med et selvsigneret certifikat.
function imapClient(extra = {}) {
  const { ImapFlow } = require('imapflow');
  const port = Number(cfg('imap_port')) || 993, mode = cfg('imap_security') || 'auto';
  const tls = { ...(require('net').isIP(cfg('imap_host')) ? {} : { servername: cfg('imap_host') }), ...(cfg('imap_insecure') === '1' ? { rejectUnauthorized: false } : {}) };
  const sec = mode === 'ssl' ? { secure: true } : mode === 'starttls' ? { secure: false, doSTARTTLS: true } : mode === 'none' ? { secure: false, doSTARTTLS: false } : { secure: port === 993 };
  return new ImapFlow({ host: cfg('imap_host'), port, ...sec, tls, logger: false,
    auth: { user: cfg('imap_user') || cfg('smtp_user'), pass: cfg('imap_pass') || cfg('smtp_pass') }, ...extra });
}

async function testSmtp(to) {
  await smtp().verify();
  const id = await send({ to, subject: `Testmail fra ${getSettings().company_name}`, text: 'Hvis du kan læse denne mail, virker SMTP-opsætningen i MSP-portalen.' });
  if (!id) throw new Error('Mailen blev ikke sendt. Se mailloggen.');
}
async function testImap() {
  const client = imapClient({ socketTimeout: 30000 });
  try { await client.connect(); } catch (e) {
    if (/SELF_SIGNED|self-signed|UNABLE_TO_VERIFY/i.test(`${e.code} ${e.message}`)) throw new Error(`IMAP-serveren bruger et selvsigneret certifikat (fx Proton Bridge). Slå "Acceptér selvsigneret certifikat" til. (${e.message})`);
    throw e;
  }
  const st = await client.status('INBOX', { messages: true, unseen: true });
  await client.logout();
  return st;
}

module.exports = { CASE_MAIL, caseMailOf, routeFor, recipientsOf, routing, on, send, notifyCustomer, notifyStaff, processInbound, poll, testSmtp, testImap, stripQuoted, lastError: () => lastError };
