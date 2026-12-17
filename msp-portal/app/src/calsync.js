// Kalendersynkronisering: lægger hver medarbejders ferie, fravær, overarbejde og vagter direkte i deres
// egen kalender i Microsoft 365 (Graph, app-adgang) eller Google Workspace (servicekonto med domain-wide delegation).
// Envejs: portalen er kilden. Begivenhederne markeres som private, så kolleger kun ser "optaget".
const crypto = require('crypto');
const { db, getSettings, setSetting } = require('./db');
const C = require('./config');
const H = require('./hr');
const IC = require('./ical');
const U = require('./users');

db.exec(`CREATE TABLE IF NOT EXISTS cal_sync (
  user_id INTEGER NOT NULL, key TEXT NOT NULL, provider TEXT NOT NULL, ext_id TEXT NOT NULL,
  hash TEXT NOT NULL, end_date TEXT NOT NULL, PRIMARY KEY (user_id, key))`);
const ucols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
if (!ucols.includes('calsync')) db.exec('ALTER TABLE users ADD COLUMN calsync INTEGER NOT NULL DEFAULT 1');

const TZ = 'Europe/Copenhagen';
const BACK = 30; // dage bagud, der lægges i kalenderen
const MS_LOGIN = () => (process.env.MS_LOGIN_URL || 'https://login.microsoftonline.com').replace(/\/$/, '');
const GRAPH = () => (process.env.GRAPH_URL || 'https://graph.microsoft.com/v1.0').replace(/\/$/, '');
const G_TOKEN = () => process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token';
const G_CAL = () => (process.env.GOOGLE_CAL_URL || 'https://www.googleapis.com/calendar/v3').replace(/\/$/, '');

const provider = () => (C.cfg('calsync_provider') === 'google' ? 'google' : 'm365');
function sa() {
  const raw = C.cfg('google_sa_json'); if (!raw) return null;
  try { const j = JSON.parse(raw); return j.client_email && j.private_key ? j : null; } catch (e) { return null; }
}
const configured = () => (provider() === 'google' ? !!sa() : !!(C.cfg('m365_tenant') && C.cfg('m365_client_id') && C.cfg('m365_client_secret')));
const on = () => C.cfg('calsync_enabled') === '1' && configured();

async function body(r) { const t = await r.text(); try { return t ? JSON.parse(t) : {}; } catch (e) { return { raw: t.slice(0, 200) }; } }
function fail(r, j, what) {
  const m = j?.error?.message || j?.error_description || (typeof j?.error === 'string' ? j.error : '') || j?.raw || '';
  const e = new Error(`${what}: HTTP ${r.status}${m ? ' ' + String(m).slice(0, 200) : ''}`); e.status = r.status; return e;
}

// ---------- Microsoft 365 ----------
let msTok = null;
async function msToken() {
  if (msTok && msTok.exp > Date.now() + 60e3) return msTok.t;
  const r = await fetch(`${MS_LOGIN()}/${encodeURIComponent(C.cfg('m365_tenant'))}/oauth2/v2.0/token`, { method: 'POST', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: C.cfg('m365_client_id'), client_secret: C.cfg('m365_client_secret'), scope: 'https://graph.microsoft.com/.default', grant_type: 'client_credentials' }) });
  const j = await body(r); if (!r.ok || !j.access_token) throw fail(r, j, 'Login hos Microsoft');
  msTok = { t: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 }; return msTok.t;
}
async function graph(method, path, data) {
  const r = await fetch(GRAPH() + path, { method, signal: AbortSignal.timeout(20000),
    headers: { Authorization: 'Bearer ' + await msToken(), 'Content-Type': 'application/json', Accept: 'application/json' }, body: data ? JSON.stringify(data) : undefined });
  const j = await body(r); if (!r.ok) throw fail(r, j, 'Microsoft Graph'); return j;
}
function msEvent(e) {
  const dt = (d, t) => ({ dateTime: `${d}T${t}:00`, timeZone: TZ });
  const ev = { subject: e.summary, body: { contentType: 'text', content: e.desc || '' }, sensitivity: 'private', isReminderOn: false,
    showAs: e.tentative ? 'tentative' : e.kind === 'leave' ? 'oof' : e.busy ? 'busy' : 'free', categories: ['MSP-portal'] };
  if (e.allDay) Object.assign(ev, { isAllDay: true, start: dt(e.from, '00:00'), end: dt(H.addDays(e.to, 1), '00:00') });
  else Object.assign(ev, { isAllDay: false, start: dt(...e.start.split('T')), end: dt(...e.end.split('T')) });
  return ev;
}
const MS = {
  create: async (u, ev) => (await graph('POST', `/users/${encodeURIComponent(u.email)}/calendar/events`, ev)).id,
  update: (u, id, ev) => graph('PATCH', `/users/${encodeURIComponent(u.email)}/events/${encodeURIComponent(id)}`, ev),
  remove: (u, id) => graph('DELETE', `/users/${encodeURIComponent(u.email)}/events/${encodeURIComponent(id)}`),
  check: (u) => graph('GET', `/users/${encodeURIComponent(u.email)}/calendar?$select=id,name`),
  event: msEvent,
};

// ---------- Google Workspace ----------
const gTok = new Map();
const b64u = (x) => Buffer.from(typeof x === 'string' ? x : JSON.stringify(x)).toString('base64url');
async function gToken(email) {
  const c = gTok.get(email); if (c && c.exp > Date.now() + 60e3) return c.t;
  const s = sa(); if (!s) throw new Error('Servicekontoens JSON-nøgle mangler eller kan ikke læses.');
  const now = Math.floor(Date.now() / 1000), aud = G_TOKEN();
  const unsigned = b64u({ alg: 'RS256', typ: 'JWT', kid: s.private_key_id }) + '.' + b64u({ iss: s.client_email, sub: email, aud, scope: 'https://www.googleapis.com/auth/calendar.events', iat: now, exp: now + 3600 });
  const sig = crypto.createSign('RSA-SHA256').update(unsigned).sign(s.private_key).toString('base64url');
  const r = await fetch(aud, { method: 'POST', signal: AbortSignal.timeout(15000), headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${sig}` }) });
  const j = await body(r); if (!r.ok || !j.access_token) throw fail(r, j, `Login hos Google for ${email}`);
  gTok.set(email, { t: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000 }); return j.access_token;
}
async function gcal(u, method, path, data) {
  const r = await fetch(G_CAL() + '/calendars/primary' + path, { method, signal: AbortSignal.timeout(20000),
    headers: { Authorization: 'Bearer ' + await gToken(u.email), 'Content-Type': 'application/json', Accept: 'application/json' }, body: data ? JSON.stringify(data) : undefined });
  const j = await body(r); if (!r.ok) throw fail(r, j, 'Google Kalender'); return j;
}
function gEvent(e) {
  const ev = { summary: e.summary, description: e.desc || '', visibility: 'private', transparency: e.busy ? 'opaque' : 'transparent',
    status: e.tentative ? 'tentative' : 'confirmed', reminders: { useDefault: false, overrides: [] }, extendedProperties: { private: { mspPortal: e.key } } };
  if (e.allDay) Object.assign(ev, { start: { date: e.from }, end: { date: H.addDays(e.to, 1) } });
  else Object.assign(ev, { start: { dateTime: e.start + ':00', timeZone: TZ }, end: { dateTime: e.end + ':00', timeZone: TZ } });
  return ev;
}
const GO = {
  create: async (u, ev) => (await gcal(u, 'POST', '/events', ev)).id,
  update: (u, id, ev) => gcal(u, 'PATCH', '/events/' + encodeURIComponent(id), ev),
  remove: (u, id) => gcal(u, 'DELETE', '/events/' + encodeURIComponent(id)),
  check: (u) => gcal(u, 'GET', ''),
  event: gEvent,
};
const api = () => (provider() === 'google' ? GO : MS);

// ---------- Synkronisering ----------
const endOf = (e) => (e.allDay ? e.to : e.end.slice(0, 10));
const hashOf = (x) => crypto.createHash('sha1').update(JSON.stringify(x)).digest('hex');
const eligible = (u) => U.canLogin(u) && U.isStaff(u) && u.calsync !== 0 && /@/.test(u.email || '');
const gone = (e) => e && (e.status === 404 || e.status === 410);

function items(u) {
  const from = H.addDays(U.today(), -BACK);
  const list = [...IC.personal(u), ...(C.cfg('calsync_team') !== '0' ? IC.team(u) : [])];
  return list.filter((e) => endOf(e) >= from);
}

async function syncUser(u, st = { created: 0, updated: 0, deleted: 0 }) {
  const A = api(), P = provider(), from = H.addDays(U.today(), -BACK);
  const rows = new Map(db.prepare('SELECT * FROM cal_sync WHERE user_id=?').all(u.id).map((r) => [r.key, r]));
  const want = eligible(u) ? items(u) : [];
  const ins = db.prepare('INSERT INTO cal_sync(user_id,key,provider,ext_id,hash,end_date) VALUES (?,?,?,?,?,?) ON CONFLICT(user_id,key) DO UPDATE SET provider=excluded.provider, ext_id=excluded.ext_id, hash=excluded.hash, end_date=excluded.end_date');
  const del = db.prepare('DELETE FROM cal_sync WHERE user_id=? AND key=?');
  for (const e of want) {
    const ev = A.event(e), h = hashOf(ev), r = rows.get(e.key); rows.delete(e.key);
    if (r && r.provider === P && r.hash === h) continue;
    if (r && r.provider === P) {
      try { await A.update(u, r.ext_id, ev); ins.run(u.id, e.key, P, r.ext_id, h, endOf(e)); st.updated++; continue; }
      catch (err) { if (!gone(err)) throw err; } // slettet i kalenderen: opret den igen
    }
    const id = await A.create(u, ev); ins.run(u.id, e.key, P, String(id), h, endOf(e)); st.created++;
  }
  // Det, der er tilbage, findes ikke længere i portalen (eller er for gammelt)
  for (const r of rows.values()) {
    if (r.provider === P && r.end_date >= from) {
      try { await A.remove(u, r.ext_id); st.deleted++; } catch (err) { if (!gone(err)) throw err; }
    }
    del.run(u.id, r.key);
  }
  return st;
}

let running = null;
async function sync() {
  if (running) return running;
  running = (async () => {
    const st = { at: new Date().toISOString(), ok: true, users: 0, created: 0, updated: 0, deleted: 0, errors: [] };
    if (!configured()) { st.ok = false; st.errors.push('Kalendersynkroniseringen er ikke sat op.'); return st; }
    const ids = new Set([...db.prepare('SELECT DISTINCT user_id FROM cal_sync').all().map((r) => r.user_id)]);
    const users = db.prepare("SELECT * FROM users WHERE role!='customer'").all();
    for (const u of users) {
      if (!eligible(u) && !ids.has(u.id)) continue;
      try { await syncUser(u, st); if (eligible(u)) st.users++; }
      catch (e) { st.errors.push(`${u.name}: ${e.message}`); }
    }
    st.ok = !st.errors.length;
    setSetting('calsync_state', JSON.stringify({ ...st, errors: st.errors.slice(0, 20) }));
    return st;
  })();
  try { return await running; } finally { running = null; }
}
function state() { try { return JSON.parse(getSettings().calsync_state || 'null'); } catch (e) { return null; } }

// Forbindelsestest: login og adgang til kalenderen for den bruger, der tester (eller første medarbejder)
async function test(me) {
  if (!configured()) throw new Error(provider() === 'google' ? 'Indsæt servicekontoens JSON-nøgle (hele filen). Den mangler eller kan ikke læses.' : 'Udfyld tenant, Client ID og Client secret.');
  msTok = null; gTok.clear();
  const u = (me && /@/.test(me.email || '') && me) || db.prepare("SELECT * FROM users WHERE role!='customer' AND deleted_at IS NULL AND email LIKE '%@%' LIMIT 1").get();
  await api().check(u);
  return u.email;
}

let last = 0;
function tick() {
  if (!on()) return;
  const every = Math.max(5, Number(C.cfg('calsync_minutes')) || 10) * 60e3;
  if (Date.now() - last < every) return;
  last = Date.now();
  sync().catch((e) => console.error('Kalendersynk-fejl:', e.message));
}
// Efter en ændring (ferie, overarbejde, vagt) køres en runde lidt efter, så kalenderen hurtigt følger med.
// Kun ændrede begivenheder sendes, så en ekstra runde koster næsten intet.
let nudgeT = null, again = false;
function nudge() {
  if (!on()) return;
  if (running) { again = true; return; }
  clearTimeout(nudgeT);
  nudgeT = setTimeout(() => { last = Date.now(); sync().catch((e) => console.error('Kalendersynk-fejl:', e.message)).finally(() => { if (again) { again = false; nudge(); } }); }, Number(process.env.CALSYNC_NUDGE_MS) || 5000);
}

module.exports = { on, configured, provider, sync, syncUser, state, test, tick, nudge, msEvent, gEvent };
