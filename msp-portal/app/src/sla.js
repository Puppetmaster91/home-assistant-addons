// SLA på incidents: frister ud fra kundens pakke eller egen aftale og sagens prioritet, svar- og løsningstider,
// advarsel (mail og webhook) før en frist brydes og tal til SLA-overblikket og månedsrapporten.
const { db, getSettings } = require('./db');
const lib = require('./lib');
require('./cases');

{
  const cc = db.prepare('PRAGMA table_info(customers)').all().map((c) => c.name);
  // Egen aftale pr. kunde (timer). Tom = pakkens frister.
  if (!cc.includes('sla_response')) db.exec('ALTER TABLE customers ADD COLUMN sla_response REAL');
  if (!cc.includes('sla_resolve')) db.exec('ALTER TABLE customers ADD COLUMN sla_resolve REAL');
}

const ms = (s) => (s ? Date.parse(String(s).replace(' ', 'T') + (/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? '' : 'Z')) : null);
const sqlAt = (t) => new Date(t).toISOString().replace('T', ' ').slice(0, 19);
const num = (v) => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) && n > 0 ? n : null; };

// Prioritet ganger fristen: høj = halv tid, kritisk = kvart tid (kan ændres under Indstillinger)
const MULT = { low: 1, normal: 1, high: 0.5, critical: 0.25 };
const mult = (p, s = getSettings()) => num(s[`sla_mult_${p}`]) ?? MULT[p] ?? 1;
const warnPct = (s = getSettings()) => Math.min(Math.max(num(s.sla_warn_pct) ?? 75, 10), 99);

function targets(c, s = getSettings()) {
  const p = lib.slaFor(c.package, s);
  return { response: num(c.sla_response) ?? p.response, resolve: num(c.sla_resolve) ?? p.resolve, own: !!(num(c.sla_response) || num(c.sla_resolve)) };
}
// Frister for en ny (eller genberegnet) incident
function dues(c, priority, from = Date.now()) {
  const t = targets(c), m = mult(priority);
  return { response_due: sqlAt(from + t.response * m * 3600e3), resolve_due: sqlAt(from + t.resolve * m * 3600e3) };
}

const hasSla = (t) => (!t.kind || t.kind === 'incident') && !t.sla_excluded && !!(t.response_due || t.resolve_due);
// Tider og overholdelse for én sag. respOk/resOk: true, false eller null (endnu ikke afgjort / ingen frist).
function detail(t, now = Date.now()) {
  const c0 = ms(t.created_at), end = ms(t.resolved_at || t.closed_at);
  const rAt = ms(t.first_response_at) || end; // løst uden svar tæller som svar ved løsningen
  const rd = ms(t.response_due), sd = ms(t.resolve_due), sla = hasSla(t);
  const respOk = !sla || !rd ? null : rAt ? rAt <= rd : now > rd ? false : null;
  const resOk = !sla || !sd ? null : end ? end <= sd : now > sd ? false : null;
  const next = !sla || end ? null : !rAt ? rd : sd;
  return { sla, respMin: rAt ? Math.max(0, (rAt - c0) / 60e3) : null, resMin: end ? Math.max(0, (end - c0) / 60e3) : null, respOk, resOk,
    next: next ? sqlAt(next) : null, nextKind: next ? (!rAt ? 'response' : 'resolve') : null, leftMin: next ? (next - now) / 60e3 : null };
}
// none | ok | warning | breached | met (samme værdier som før, så eksisterende sider virker)
function state(t, now = Date.now()) {
  if ((t.kind && t.kind !== 'incident') || t.sla_excluded) return 'none';
  const d = detail(t, now);
  if (t.status === 'resolved') return d.respOk === false || d.resOk === false ? 'breached' : 'met';
  if (d.respOk === false || d.resOk === false) return 'breached';
  if (!d.next) return 'ok';
  const due = ms(d.next), win = due - ms(t.created_at);
  return due - now < win * (1 - warnPct() / 100) ? 'warning' : 'ok';
}

// "2 t 15 min", "3 d 4 t"
function dur(min) {
  if (min == null) return '–';
  const m = Math.round(Math.abs(min));
  if (m < 60) return `${m} min`;
  if (m < 48 * 60) return `${Math.floor(m / 60)} t${m % 60 ? ` ${m % 60} min` : ''}`;
  const h = Math.round(m / 60);
  return `${Math.floor(h / 24)} d${h % 24 ? ` ${h % 24} t` : ''}`;
}
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y), i = s.length >> 1; return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2; };
const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
// Samlede tal for en liste sager. Overholdelse tæller kun afgjorte sager (løst, eller frist allerede overskredet).
function stats(list, now = Date.now()) {
  const ds = list.map((t) => ({ t, d: detail(t, now) }));
  const resp = ds.map((x) => x.d.respMin).filter((v) => v != null), res = ds.map((x) => x.d.resMin).filter((v) => v != null);
  const decided = ds.filter((x) => x.d.sla && (x.d.resMin != null || x.d.respOk === false || x.d.resOk === false));
  const ok = decided.filter((x) => x.d.respOk !== false && x.d.resOk !== false).length;
  return { n: list.length, closed: res.length, respAvg: avg(resp), respMed: median(resp), resAvg: avg(res), resMed: median(res),
    slaN: decided.length, slaOk: ok, slaPct: decided.length ? (ok / decided.length) * 100 : null, breached: decided.length - ok };
}

const OPEN = "t.kind='incident' AND t.sla_excluded=0 AND t.status!='resolved' AND (t.response_due IS NOT NULL OR t.resolve_due IS NOT NULL)";
// Åbne incidents med frist, med status og tid til næste frist (mest presserende først)
function open(customerId = null) {
  return db.prepare(`SELECT t.*, c.name cname, c.package, u.name aname FROM tickets t JOIN customers c ON c.id=t.customer_id LEFT JOIN users u ON u.id=t.assigned_to
    WHERE ${OPEN}${customerId ? ' AND t.customer_id=?' : ''}`).all(...(customerId ? [customerId] : []))
    .map((t) => ({ ...t, sla: state(t), d: detail(t) })).sort((a, b) => (a.d.leftMin ?? 1e12) - (b.d.leftMin ?? 1e12));
}
// Til menuen: antal åbne sager, der er tæt på fristen eller over den
const badCount = () => open().filter((t) => t.sla === 'warning' || t.sla === 'breached').length;

const monthRange = (month) => {
  const [y, m] = month.split('-').map(Number);
  return [sqlAt(Date.UTC(y, m - 1, 1)), sqlAt(Date.UTC(y, m, 1))];
};
// Overblikket for en måned: sager oprettet i måneden, fordelt på sagstype og kunde
function overview(month) {
  const [from, to] = monthRange(month);
  const rows = db.prepare(`SELECT t.*, c.name cname, c.package, c.no_sla FROM tickets t JOIN customers c ON c.id=t.customer_id WHERE t.created_at>=? AND t.created_at<? ORDER BY t.created_at`).all(from, to);
  const K = require('./cases');
  const byKind = Object.keys(K.KINDS).map((k) => ({ kind: k, ...stats(rows.filter((t) => t.kind === k)) })).filter((x) => x.n);
  const inc = rows.filter((t) => t.kind === 'incident');
  const byCust = [...new Map(inc.map((t) => [t.customer_id, t])).values()]
    .map((t) => ({ id: t.customer_id, name: t.cname, package: t.package, no_sla: t.no_sla, tg: targets(db.prepare('SELECT * FROM customers WHERE id=?').get(t.customer_id)), ...stats(inc.filter((x) => x.customer_id === t.customer_id)) }))
    .sort((a, b) => (a.slaPct ?? 101) - (b.slaPct ?? 101) || b.n - a.n || a.name.localeCompare(b.name, 'da'));
  const breached = inc.map((t) => ({ ...t, sla: state(t), d: detail(t) })).filter((t) => t.sla === 'breached');
  const byPrio = Object.keys(lib.PRIORITIES).map((p) => ({ p, ...stats(inc.filter((t) => t.priority === p)) })).filter((x) => x.n);
  return { month, total: stats(inc), byKind, byCust, byPrio, breached };
}

// ---------- Advarsler ----------
// sla_notified er bits: 1 = advarsel svar, 2 = svar overskredet, 4 = advarsel løsning, 8 = løsning overskredet
{ const tc = db.prepare('PRAGMA table_info(tickets)').all().map((c) => c.name);
  if (!tc.includes('sla_notified')) {
    db.exec('ALTER TABLE tickets ADD COLUMN sla_notified INTEGER NOT NULL DEFAULT 0');
    // Ved opgradering: sager, der allerede er over en frist, giver ikke en bunke advarsler på én gang
    for (const t of db.prepare(`SELECT t.* FROM tickets t WHERE ${OPEN}`).all()) db.prepare('UPDATE tickets SET sla_notified=? WHERE id=?').run(passedBits(t), t.id);
  }
}
function passedBits(t) {
  const d = detail(t), st = state(t);
  let b = 0;
  if (d.respOk === false) b |= 3; else if (st === 'warning' && d.nextKind === 'response') b |= 1;
  if (d.resOk === false) b |= 15; else if (st === 'warning' && d.nextKind === 'resolve') b |= 5;
  if (t.first_response_at) b |= 1;
  return b;
}
// Efter ændrede frister (fx ny aftale på kunden): stadier, der allerede er passeret, meldes ikke igen
const resetNotified = (id) => { const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(id); if (t) db.prepare('UPDATE tickets SET sla_notified=? WHERE id=?').run(passedBits(t), id); };

function recipients(t) {
  if (t.assigned_to) { const u = db.prepare('SELECT email FROM users WHERE id=? AND active=1 AND deleted_at IS NULL').get(t.assigned_to); if (u) return [u.email]; }
  const R = require('./rbac');
  const list = R.usersWith({ area: 'support' });
  return (list.length ? list : R.usersWith({ area: 'director' })).map((u) => u.email);
}
async function notify(t, bit, d) {
  const K = require('./cases'), s = getSettings(), { cfg } = require('./config');
  const what = bit === 1 ? `Svarfristen udløber om ${dur(d.leftMin)}` : bit === 4 ? `Løsningsfristen udløber om ${dur(d.leftMin)}`
    : bit === 2 ? `Svarfristen er overskredet (frist ${lib.fmtDate(t.response_due)})` : `Løsningsfristen er overskredet (frist ${lib.fmtDate(t.resolve_due)})`;
  const base = String(s.public_url || process.env.PUBLIC_URL || '').replace(/\/$/, '');
  const line = `SLA: ${what} · ${K.ref(t)} ${t.subject} · ${t.cname}`;
  const url = cfg('alert_webhook_url');
  if (url) fetch(url, { method: 'POST', signal: AbortSignal.timeout(10000), headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: line, content: line }) }).catch(() => {});
  const mail = require('./mail');
  if (mail.on()) await mail.send({ to: recipients(t), subject: `[${K.ref(t)}] SLA: ${bit === 2 || bit === 8 ? 'frist overskredet' : 'frist nærmer sig'} · ${t.cname}`,
    text: `${what}.\n\nSag: ${K.ref(t)} ${t.subject}\nKunde: ${t.cname}\nPrioritet: ${lib.PRIORITIES[t.priority] || t.priority}\nSvarfrist: ${lib.fmtDate(t.response_due)}\nLøsningsfrist: ${lib.fmtDate(t.resolve_due)}${base ? `\n\n${base}/tickets/${t.id}` : ''}\n\n--\n${s.company_name || ''}` });
}
// Hvert minut fra server.js
function tick() {
  if (getSettings().sla_notify === '0') return;
  for (const t of open()) {
    const flags = t.sla_notified || 0;
    let bit = 0;
    if (t.d.respOk === false && !(flags & 2)) bit = 2;
    else if (t.d.resOk === false && !(flags & 8)) bit = 8;
    else if (t.sla === 'warning' && t.d.nextKind === 'response' && !(flags & 1)) bit = 1;
    else if (t.sla === 'warning' && t.d.nextKind === 'resolve' && !(flags & 4)) bit = 4;
    if (!bit) continue;
    db.prepare('UPDATE tickets SET sla_notified=? WHERE id=?').run(flags | bit | (bit === 2 ? 1 : bit === 8 ? 4 : 0), t.id);
    notify(t, bit, t.d).catch((e) => console.error('SLA-advarsel:', e.message));
  }
}

module.exports = { MULT, mult, warnPct, targets, dues, detail, state, stats, open, badCount, overview, monthRange, dur, tick, resetNotified, ms };
