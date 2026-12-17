// iCal-abonnement (RFC 5545): egen ferie, fravær, overarbejde og vagter, og for ledere teamets fravær.
// Adressen indeholder en hemmelig nøgle pr. medarbejder, som kan nulstilles.
const crypto = require('crypto');
const { db, getSettings } = require('./db');
const H = require('./hr');

const ucols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
if (!ucols.includes('ical_token')) db.exec('ALTER TABLE users ADD COLUMN ical_token TEXT');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_ical ON users(ical_token) WHERE ical_token IS NOT NULL');

const TZ = 'Europe/Copenhagen';
const VTZ = ['BEGIN:VTIMEZONE', 'TZID:Europe/Copenhagen',
  'BEGIN:DAYLIGHT', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200', 'TZNAME:CEST', 'DTSTART:19700329T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'END:DAYLIGHT',
  'BEGIN:STANDARD', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100', 'TZNAME:CET', 'DTSTART:19701025T030000', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD',
  'END:VTIMEZONE'];

const newToken = () => crypto.randomBytes(20).toString('hex');
function tokenFor(uid) {
  const u = db.prepare('SELECT ical_token FROM users WHERE id=?').get(uid);
  if (u?.ical_token) return u.ical_token;
  const t = newToken(); db.prepare('UPDATE users SET ical_token=? WHERE id=?').run(t, uid); return t;
}
function reset(uid) { const t = newToken(); db.prepare('UPDATE users SET ical_token=? WHERE id=?').run(t, uid); return t; }
const byToken = (t) => (/^[0-9a-f]{40}$/.test(String(t || '')) ? db.prepare('SELECT * FROM users WHERE ical_token=? AND deleted_at IS NULL').get(t) : null);

const base = (req) => (getSettings().public_url || process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
const urls = (req, uid) => { const u = `${base(req)}/ical/${tokenFor(uid)}.ics`; return { https: u, webcal: u.replace(/^https?:/, 'webcal:'), team: u + '?team=1' }; };

// ---------- Formattering ----------
const esc = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
function fold(line) { // højst 75 bytes pr. linje, fortsættes med mellemrum
  const out = []; let cur = '', n = 0;
  for (const ch of line) { const b = Buffer.byteLength(ch); if (n + b > (out.length ? 74 : 75)) { out.push(cur); cur = ''; n = 0; } cur += ch; n += b; }
  out.push(cur); return out.join('\r\n ');
}
const dval = (d) => d.replace(/-/g, '');
const dtval = (d, t) => dval(d) + 'T' + t.replace(':', '') + '00';
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');

function ev(e) {
  const L = ['BEGIN:VEVENT', `UID:${e.uid}`, `DTSTAMP:${stamp()}`];
  if (e.allDay) L.push(`DTSTART;VALUE=DATE:${dval(e.from)}`, `DTEND;VALUE=DATE:${dval(H.addDays(e.to, 1))}`);
  else L.push(`DTSTART;TZID=${TZ}:${dtval(...e.start.split('T'))}`, `DTEND;TZID=${TZ}:${dtval(...e.end.split('T'))}`);
  L.push(`SUMMARY:${esc(e.summary)}`);
  if (e.desc) L.push(`DESCRIPTION:${esc(e.desc)}`);
  L.push(`STATUS:${e.tentative ? 'TENTATIVE' : 'CONFIRMED'}`, `TRANSP:${e.busy ? 'OPAQUE' : 'TRANSPARENT'}`, 'END:VEVENT');
  return L;
}

// ---------- Indhold ----------
const PAST = 120; // dage bagud
// Begivenhederne som objekter (bruges også af kalendersynkroniseringen). start/end er 'YYYY-MM-DDTHH:MM'.
function personal(u) {
  const from = H.addDays(new Date().toISOString().slice(0, 10), -PAST), E = [];
  for (const r of db.prepare("SELECT * FROM leave_requests WHERE user_id=? AND status IN ('approved','pending') AND to_date>=?").all(u.id, from)) {
    const pend = r.status === 'pending';
    E.push({ key: `leave-${r.id}`, kind: 'leave', allDay: true, from: r.from_date, to: r.to_date, busy: true, tentative: pend,
      summary: `${H.LEAVE[r.type] || 'Fravær'}${r.half ? ' (halv dag)' : ''}${pend ? ' (afventer)' : ''}`, desc: r.note });
  }
  for (const o of db.prepare("SELECT * FROM overtime WHERE user_id=? AND status IN ('approved','pending','paid') AND date>=?").all(u.id, from)) {
    const endDate = o.end_time <= o.start_time ? H.addDays(o.date, 1) : o.date;
    E.push({ key: `ot-${o.id}`, kind: 'ot', start: `${o.date}T${o.start_time}`, end: `${endDate}T${o.end_time}`, busy: true, tentative: o.status === 'pending',
      summary: `Overarbejde${o.status === 'pending' ? ' (afventer)' : ''}`, desc: o.note });
  }
  for (const s of db.prepare('SELECT s.*, d.name dname FROM oncall_shifts s JOIN departments d ON d.id=s.department_id WHERE s.user_id=? AND s.ends_at>=?').all(u.id, from)) {
    const [sd, st] = s.starts_at.split('T'), [ed, et] = s.ends_at.split('T');
    if (st && et) E.push({ key: `oncall-${s.id}`, kind: 'oncall', start: `${sd}T${st.slice(0, 5)}`, end: `${ed}T${et.slice(0, 5)}`, busy: false, summary: `Vagt: ${s.dname}`, desc: s.note });
    else E.push({ key: `oncall-${s.id}`, kind: 'oncall', allDay: true, from: sd, to: ed, busy: false, summary: `Vagt: ${s.dname}`, desc: s.note });
  }
  return E;
}
// Fravær for de medarbejdere, man er nærmeste leder for (samme regel som kalenderen)
function team(u) {
  const c = H.ctx(), mine = c.users.filter((x) => c.managerOf(x.id) === u.id);
  if (!mine.length) return [];
  const from = H.addDays(new Date().toISOString().slice(0, 10), -PAST), E = [];
  const rows = db.prepare(`SELECT * FROM leave_requests WHERE status='approved' AND to_date>=? AND user_id IN (${mine.map(() => '?').join(',')})`).all(from, ...mine.map((x) => x.id));
  for (const r of rows) {
    const who = c.byId.get(r.user_id);
    E.push({ key: `team-leave-${r.id}`, kind: 'team', allDay: true, from: r.from_date, to: r.to_date, busy: false,
      summary: `${who?.name || 'Medarbejder'}: ${H.LEAVE[r.type] || 'Fravær'}${r.half ? ' (halv dag)' : ''}` });
  }
  return E;
}

function feed(u, { withTeam, host }) {
  const name = withTeam ? `Teamets fravær (${u.name})` : `Min kalender (${u.name})`;
  const body = (withTeam ? team(u) : personal(u)).map((e) => ev({ ...e, uid: `${e.key}@${host}` }));
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//MSP-portal//Kalender//DA', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${esc(name)}`, `X-WR-TIMEZONE:${TZ}`, 'REFRESH-INTERVAL;VALUE=DURATION:PT1H', 'X-PUBLISHED-TTL:PT1H', ...VTZ, ...body.flat(), 'END:VCALENDAR'];
  return L.map(fold).join('\r\n') + '\r\n';
}

module.exports = { tokenFor, reset, byToken, urls, feed, fold, esc, personal, team };
