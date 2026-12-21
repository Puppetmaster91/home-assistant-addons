// Notifikationer: SMS (GatewayAPI eller egen SMS-adresse) og push (ntfy eller Pushover) ved kritiske incidents,
// som standard kun uden for kontortid (aften, weekend og helligdage). Modtagere: dem, der har vagt lige nu
// (telefonnummer på brugeren), plus faste numre. Hver sag får besked én gang og evt. én påmindelse, hvis ingen har taget den.
const { db, getSettings, setSetting } = require('./db');
const { cfg } = require('./config');
const K = require('./cases');

{ const tc = db.prepare('PRAGMA table_info(tickets)').all().map((c) => c.name);
  if (!tc.includes('notified_at')) db.exec('ALTER TABLE tickets ADD COLUMN notified_at TEXT');
  if (!tc.includes('notify_state')) db.exec('ALTER TABLE tickets ADD COLUMN notify_state TEXT'); } // sent, office, repeated, failed

const TZ = () => process.env.TZ || 'Europe/Copenhagen';
const on = () => cfg('notify_enabled') === '1';
const msg = (id, body) => db.prepare('INSERT INTO ticket_messages(ticket_id,user_id,body,internal) VALUES (?,?,?,1)').run(id, null, body);

// Kontortid: fx "08:00-16:00" på dagene "1,2,3,4,5" (1 = mandag), og ikke på helligdage
function parseHours(v) { const m = String(v || '').match(/^\s*(\d{1,2})[:.]?(\d{2})?\s*-\s*(\d{1,2})[:.]?(\d{2})?\s*$/); if (!m) return ['08:00', '16:00']; const p = (h, mi) => `${String(Math.min(24, Number(h))).padStart(2, '0')}:${mi || '00'}`; return [p(m[1], m[2]), p(m[3], m[4])]; }
function officeHours(d = new Date()) {
  const date = d.toLocaleDateString('sv-SE', { timeZone: TZ() }), time = d.toLocaleTimeString('sv-SE', { timeZone: TZ(), hour12: false }).slice(0, 5);
  const wd = ((new Date(date + 'T12:00:00Z').getUTCDay() + 6) % 7) + 1; // 1 = mandag … 7 = søndag
  const days = String(cfg('notify_days') || '1,2,3,4,5').split(/[,\s]+/).map(Number).filter((x) => x >= 1 && x <= 7);
  if (!days.includes(wd)) return false;
  try { if (require('./hr').holiday(date)) return false; } catch { /* ingen helligdagskalender */ }
  const [a, b] = parseHours(cfg('notify_hours'));
  return time >= a && time < b;
}

// Danske numre uden landekode får 45 foran
const msisdn = (p) => { let d = String(p || '').replace(/[^\d+]/g, ''); if (d.startsWith('+')) d = d.slice(1); else if (d.startsWith('00')) d = d.slice(2); else if (d.length === 8) d = '45' + d; return /^\d{8,15}$/.test(d) ? d : null; };
function recipients() {
  const out = new Map();
  if (cfg('notify_oncall') !== '0') {
    try { for (const s of require('./hr').onCallNow()) { const n = msisdn(s.phone); if (n && !out.has(n)) out.set(n, s.name); } } catch { /* ingen vagtplan */ }
  }
  for (const p of String(cfg('notify_phones') || '').split(/[,;\n]+/)) { const n = msisdn(p); if (n && !out.has(n)) out.set(n, null); }
  return [...out].map(([n, name]) => ({ n, name }));
}

async function post(url, body, headers = {}) {
  const r = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`${new URL(url).host} svarede ${r.status}: ${(await r.text()).slice(0, 120)}`);
}
async function sms(to, text) {
  const p = cfg('notify_sms_provider');
  if (!to.length || !p || p === 'none') return 0;
  if (p === 'gatewayapi') {
    if (!cfg('gatewayapi_token')) throw new Error('GatewayAPI: der er intet token.');
    const sender = String(cfg('notify_sms_sender') || 'MSP').replace(/[^\w ]/g, '').slice(0, 11) || 'MSP';
    await post(process.env.GATEWAYAPI_URL || 'https://gatewayapi.com/rest/mtsms', JSON.stringify({ sender, message: text.slice(0, 600), recipients: to.map((x) => ({ msisdn: Number(x.n) })) }),
      { 'Content-Type': 'application/json', Authorization: 'Token ' + cfg('gatewayapi_token') });
  } else if (p === 'url') {
    const tpl = cfg('notify_sms_url');
    if (!/^https?:\/\//.test(tpl) || !tpl.includes('{to}')) throw new Error('SMS-adressen skal starte med http(s):// og indeholde {to} og {msg}.');
    for (const x of to) {
      const r = await fetch(tpl.replace(/\{to\}/g, encodeURIComponent(x.n)).replace(/\{msg\}/g, encodeURIComponent(text.slice(0, 600))), { signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new Error(`SMS-adressen svarede ${r.status}.`);
    }
  }
  return to.length;
}
async function push({ title, text, link, urgent }) {
  const sent = [];
  const nu = cfg('ntfy_url');
  if (nu) {
    let u; try { u = new URL(nu); } catch { throw new Error('ntfy-adressen er ugyldig.'); }
    const topic = u.pathname.replace(/^\/+|\/+$/g, '');
    if (!topic) throw new Error('ntfy-adressen skal slutte med et emne, fx https://ntfy.sh/mit-emne.');
    const h = { 'Content-Type': 'application/json' }; if (cfg('ntfy_token')) h.Authorization = 'Bearer ' + cfg('ntfy_token');
    await post(u.origin + '/', JSON.stringify({ topic, title, message: text, priority: urgent ? 5 : 3, tags: [urgent ? 'rotating_light' : 'bell'], ...(link ? { click: link } : {}) }), h);
    sent.push('ntfy');
  }
  if (cfg('pushover_token') && cfg('pushover_user')) {
    const f = new URLSearchParams({ token: cfg('pushover_token'), user: cfg('pushover_user'), title, message: text, priority: urgent ? '1' : '0', ...(link ? { url: link } : {}) });
    await post(process.env.PUSHOVER_URL || 'https://api.pushover.net/1/messages.json', f.toString(), { 'Content-Type': 'application/x-www-form-urlencoded' });
    sent.push('Pushover');
  }
  return sent;
}

// Sender på alle kanaler; fejl på én kanal stopper ikke de andre
async function send({ title, text, link, urgent = true }) {
  const to = recipients(), res = { sms: 0, push: [], to, errors: [] };
  try { res.sms = await sms(to, `${title}\n${text}${link ? '\n' + link : ''}`); } catch (e) { res.errors.push(e.message); }
  try { res.push = await push({ title, text, link, urgent }); } catch (e) { res.errors.push(e.message); }
  return res;
}
const summary = (r) => [r.sms ? `SMS til ${r.to.map((x) => x.name ? `${x.name} (${x.n})` : x.n).join(', ')}` : '', r.push.length ? 'push via ' + r.push.join(' og ') : ''].filter(Boolean).join(', ');

const PRIOS = () => (cfg('notify_priority') === 'high' ? ['critical', 'high'] : ['critical']);
const base = () => (getSettings().public_url || process.env.PUBLIC_URL || '').replace(/\/$/, '');
// Ingen har taget sagen: stadig første status, ingen ansvarlig og ingen har skrevet på den
const untouched = (t) => t.status === K.FIRST[t.kind] && !t.assigned_to && !db.prepare("SELECT 1 FROM ticket_messages m JOIN users u ON u.id=m.user_id WHERE m.ticket_id=? AND u.role!='customer' AND m.created_at > ?").get(t.id, t.created_at);

let busy = false;
async function tick() {
  if (busy || !on()) return;
  busy = true;
  try {
    const pr = PRIOS(), always = cfg('notify_when') === 'always';
    // Nye (eller nyligt opprioriterede) incidents fra det sidste døgn, som ikke er behandlet
    const fresh = db.prepare(`SELECT t.*, c.name cname FROM tickets t JOIN customers c ON c.id=t.customer_id WHERE t.kind='incident' AND t.notified_at IS NULL
      AND t.priority IN (${pr.map(() => '?').join(',')}) AND t.status NOT IN ${K.closedSql} AND t.created_at >= datetime('now','-1 day') ORDER BY t.id`).all(...pr);
    for (const t of fresh) {
      if (!always && officeHours()) { db.prepare("UPDATE tickets SET notified_at=datetime('now'), notify_state='office' WHERE id=?").run(t.id); continue; }
      db.prepare("UPDATE tickets SET notified_at=datetime('now'), notify_state='sent' WHERE id=?").run(t.id); // før afsendelse, så en langsom kanal ikke sender to gange
      const r = await send({ title: `${t.priority === 'critical' ? 'Kritisk' : 'Høj'}: ${K.ref(t)} ${t.cname}`, text: t.subject, link: base() ? `${base()}/tickets/${t.id}` : '' });
      const s = summary(r);
      if (!s) db.prepare("UPDATE tickets SET notify_state='failed' WHERE id=?").run(t.id);
      msg(t.id, s ? `Besked sendt: ${s}.${r.errors.length ? ' Fejl: ' + r.errors.join(' · ') : ''}` : `Der kunne ikke sendes besked${r.errors.length ? ': ' + r.errors.join(' · ') : ': ingen modtagere eller kanaler er sat op'}.`);
    }
    // Påmindelse én gang, hvis ingen har taget sagen
    const rep = Math.max(0, Number(cfg('notify_repeat_minutes')) || 0);
    if (rep) {
      for (const t of db.prepare(`SELECT t.*, c.name cname FROM tickets t JOIN customers c ON c.id=t.customer_id WHERE t.notify_state='sent' AND t.notified_at <= datetime('now', ?) AND t.status NOT IN ${K.closedSql}`).all(`-${rep} minutes`)) {
        db.prepare("UPDATE tickets SET notify_state='repeated' WHERE id=?").run(t.id);
        if (!untouched(t)) continue;
        const r = await send({ title: `Påmindelse: ${K.ref(t)} ${t.cname}`, text: `Ingen har taget sagen endnu: ${t.subject}`, link: base() ? `${base()}/tickets/${t.id}` : '' });
        const s = summary(r);
        msg(t.id, s ? `Påmindelse sendt, fordi ingen havde taget sagen efter ${rep} minutter: ${s}.` : 'Påmindelsen kunne ikke sendes.');
      }
    }
    setSetting('notify_last', new Date().toISOString());
  } catch (e) { console.error('Notifikations-fejl:', e.message); }
  finally { busy = false; }
}

async function test() {
  const r = await send({ title: `Test fra ${getSettings().company_name || 'MSP-portalen'}`, text: 'Sådan ser en besked om en kritisk incident ud.', urgent: false });
  if (!summary(r) && !r.errors.length) throw new Error('Der er ingen kanaler eller modtagere. Udfyld SMS eller push, og læg en vagt eller et fast nummer ind.');
  if (r.errors.length && !summary(r)) throw new Error(r.errors.join(' · '));
  return `Sendt: ${summary(r)}.${r.errors.length ? ' Fejl: ' + r.errors.join(' · ') : ''}${officeHours() ? ' Det er kontortid lige nu.' : ' Det er uden for kontortid lige nu.'}`;
}

module.exports = { on, officeHours, recipients, send, tick, test, msisdn, parseHours };
