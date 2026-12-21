// Personale: afdelinger, ledere, organisationsdiagram, ugesedler, fravær, vagtplan og statistik.
const { db, getSettings } = require('./db');
const U = require('./users');
const { is } = require('./auth');

// ---------- Skema ----------
const ucols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
const addU = (n, d) => { if (!ucols.includes(n)) db.exec(`ALTER TABLE users ADD COLUMN ${n} ${d}`); };
addU('department_id', 'INTEGER'); addU('reports_to', 'INTEGER');
addU('weekly_hours', 'REAL NOT NULL DEFAULT 37'); addU('work_days', "TEXT NOT NULL DEFAULT '12345'");
addU('vacation_days', 'REAL NOT NULL DEFAULT 25'); addU('extra_days', 'REAL NOT NULL DEFAULT 0');
db.exec(`
CREATE TABLE IF NOT EXISTS departments (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT,
  parent_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  manager_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  has_oncall INTEGER NOT NULL DEFAULT 0, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS leave_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL, from_date TEXT NOT NULL, to_date TEXT NOT NULL, half INTEGER NOT NULL DEFAULT 0,
  note TEXT, status TEXT NOT NULL DEFAULT 'pending', approver_id INTEGER, decided_by INTEGER, decided_at TEXT,
  decision_note TEXT, created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_leave_user ON leave_requests(user_id, from_date);
CREATE TABLE IF NOT EXISTS vacation_transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  from_year INTEGER NOT NULL, days REAL NOT NULL, note TEXT, status TEXT NOT NULL DEFAULT 'pending',
  approver_id INTEGER, decided_by INTEGER, decided_at TEXT, decision_note TEXT, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS oncall_shifts (
  id INTEGER PRIMARY KEY AUTOINCREMENT, department_id INTEGER NOT NULL REFERENCES departments(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, starts_at TEXT NOT NULL, ends_at TEXT NOT NULL,
  note TEXT, created_by INTEGER, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS internal_time (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL, minutes INTEGER NOT NULL, category TEXT, description TEXT, created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_itime ON internal_time(user_id, date);
CREATE INDEX IF NOT EXISTS idx_time_user ON time_entries(user_id, date);
CREATE TABLE IF NOT EXISTS hr_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL DEFAULT 'department',
  name TEXT NOT NULL, parent_id INTEGER, manager_id INTEGER, reason TEXT,
  requested_by INTEGER, status TEXT NOT NULL DEFAULT 'pending', decided_by INTEGER, decided_at TEXT,
  decision_note TEXT, department_id INTEGER, created_at TEXT DEFAULT (datetime('now'))
);
`);

const LEAVE = { ferie: 'Ferie', feriefri: 'Feriefridag', afspadsering: 'Afspadsering', sygdom: 'Sygdom', barnsyg: 'Barns 1. sygedag', kursus: 'Kursus', fri: 'Fri uden løn', andet: 'Andet fravær' };
const AUTO_LEAVE = ['sygdom', 'barnsyg']; // meldes, godkendes ikke
const LEAVE_STATUS = { pending: ['warn', 'Afventer'], approved: ['ok', 'Godkendt'], rejected: ['bad', 'Afvist'], cancelled: ['', 'Annulleret'] };
const ICATS = ['Administration', 'Møde', 'Kursus og uddannelse', 'Intern IT', 'Salg og tilbud', 'Transport', 'Andet'];
const INTERNAL = ['staff']; // alle medarbejdere, også uden roller
const WD = ['Søn', 'Man', 'Tir', 'Ons', 'Tor', 'Fre', 'Lør'];
const WDL = ['søndag', 'mandag', 'tirsdag', 'onsdag', 'torsdag', 'fredag', 'lørdag'];

// ---------- Datoer (alle som 'YYYY-MM-DD') ----------
const D = (s) => new Date(s + 'T00:00:00Z');
const iso = (d) => d.toISOString().slice(0, 10);
const addDays = (s, n) => { const d = D(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const dow = (s) => D(s).getUTCDay();
const monday = (s) => addDays(s, -((dow(s) + 6) % 7));
const validDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(D(s));
function weekNo(s) { const d = D(s); d.setUTCDate(d.getUTCDate() + 3 - ((d.getUTCDay() + 6) % 7)); const y = new Date(Date.UTC(d.getUTCFullYear(), 0, 4)); return 1 + Math.round(((d - y) / 864e5 - 3 + ((y.getUTCDay() + 6) % 7)) / 7); }
const monthKey = (s) => String(s).slice(0, 7);
function lastMonths(n) { const t = U.today(); const [y, m] = t.split('-').map(Number); const out = []; for (let i = n - 1; i >= 0; i--) { const d = new Date(Date.UTC(y, m - 1 - i, 1)); out.push(iso(d).slice(0, 7)); } return out; }
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
const monthLabel = (k) => MONTHS[Number(k.slice(5, 7)) - 1] + (k.slice(5, 7) === '01' ? ' ' + k.slice(2, 4) : '');
const fmtDay = (s) => `${WD[dow(s)]} ${Number(s.slice(8, 10))}/${Number(s.slice(5, 7))}`;

// Danske helligdage (Store Bededag er afskaffet fra 2024)
// Firmaets ekstra fridage (ikke officielle helligdage), slås til og fra under Personale → Helligdage og fridage
const DAYS_OFF = { grundlovsdag: ['06-05', 'Grundlovsdag'], juleaften: ['12-24', 'Juleaftensdag'], nytaarsaften: ['12-31', 'Nytårsaftensdag'] };
db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES ('days_off','grundlovsdag,juleaften,nytaarsaften')").run();
let holidayCache = {}, offRead = 0, offVal = null;
function daysOff() {
  if (Date.now() - offRead > 30e3) { const v = db.prepare("SELECT value FROM settings WHERE key='days_off'").get()?.value || ''; if (v !== offVal) { offVal = v; holidayCache = {}; } offRead = Date.now(); }
  return offVal.split(',').filter((k) => DAYS_OFF[k]);
}
const resetHolidays = () => { offRead = 0; };
function holidays(y) {
  const off = daysOff();
  if (holidayCache[y]) return holidayCache[y];
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  const easter = `${y}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const r = { [`${y}-01-01`]: 'Nytårsdag', [addDays(easter, -3)]: 'Skærtorsdag', [addDays(easter, -2)]: 'Langfredag', [easter]: 'Påskedag', [addDays(easter, 1)]: '2. påskedag',
    [addDays(easter, 39)]: 'Kr. himmelfart', [addDays(easter, 49)]: 'Pinsedag', [addDays(easter, 50)]: '2. pinsedag', [`${y}-12-25`]: 'Juledag', [`${y}-12-26`]: '2. juledag' };
  if (y < 2024) r[addDays(easter, 26)] = 'Store bededag';
  for (const k of off) r[`${y}-${DAYS_OFF[k][0]}`] = DAYS_OFF[k][1] + ' (fridag)';
  return (holidayCache[y] = r);
}
const holiday = (s) => holidays(Number(s.slice(0, 4)))[s] || null;

// ---------- Organisation ----------
function ctx() {
  const users = db.prepare(`SELECT id,name,initials,email,role,title,department_id,reports_to,weekly_hours,work_days,vacation_days,extra_days,start_date,end_date,active,locked,deleted_at
    FROM users WHERE role!='customer' AND deleted_at IS NULL ORDER BY name`).all().filter((u) => U.status(u) !== 'ended');
  const depts = db.prepare('SELECT * FROM departments ORDER BY name').all();
  const byId = new Map(users.map((u) => [u.id, u])), dById = new Map(depts.map((d) => [d.id, d]));
  const top = users.filter((u) => u.role === 'director').sort((a, b) => a.id - b.id)[0] || null;
  const mgr = new Map();
  for (const u of users) {
    let m = null;
    if (u.reports_to && u.reports_to !== u.id && byId.has(u.reports_to)) m = u.reports_to;
    else {
      const seen = new Set();
      for (let d = dById.get(u.department_id); d && !seen.has(d.id); d = dById.get(d.parent_id)) {
        seen.add(d.id);
        if (d.manager_id && d.manager_id !== u.id && byId.has(d.manager_id)) { m = d.manager_id; break; }
      }
      if (!m && top && u.id !== top.id) m = top.id;
    }
    mgr.set(u.id, m);
  }
  // Brud cirkler (A → B → A): den der ikke kan nå toppen, refererer til direktøren
  for (const u of users) {
    const seen = new Set([u.id]);
    for (let x = mgr.get(u.id); x; x = mgr.get(x)) { if (seen.has(x)) { mgr.set(u.id, top && top.id !== u.id ? top.id : null); break; } seen.add(x); }
  }
  const kids = new Map(users.map((u) => [u.id, []]));
  for (const u of users) { const m = mgr.get(u.id); if (m && kids.has(m)) kids.get(m).push(u.id); }
  const below = (id) => { const out = []; const st = [...(kids.get(id) || [])]; while (st.length) { const x = st.pop(); if (out.includes(x)) continue; out.push(x); st.push(...(kids.get(x) || [])); } return out; };
  const leads = (id) => depts.filter((d) => d.manager_id === id);
  return { users, depts, byId, dById, top, mgr, kids, below, leads, managerOf: (id) => mgr.get(id) || null };
}
const isManager = (uid) => !!(db.prepare('SELECT 1 FROM departments WHERE manager_id=? LIMIT 1').get(uid) || db.prepare("SELECT 1 FROM users WHERE reports_to=? AND deleted_at IS NULL AND role!='customer' LIMIT 1").get(uid));
// Hvem må jeg se (ugesedler, fravær, statistik)? null = alle.
function scopeOf(me, c = ctx()) {
  if (is(me, 'director') || is(me, 'hr')) return null;
  return c.below(me.id);
}
const canSee = (me, uid, c) => me.id === uid || (() => { const s = scopeOf(me, c); return s === null || s.includes(uid); })();
const deptPath = (c, id) => { const out = []; const seen = new Set(); for (let d = c.dById.get(id); d && !seen.has(d.id); d = c.dById.get(d.parent_id)) { seen.add(d.id); out.unshift(d.name); } return out.join(' › '); };

// ---------- Fravær ----------
function workDays(u) { return String(u.work_days || '12345').split('').map(Number).filter((x) => x >= 0 && x <= 6).map((x) => x % 7); }
function normMinutes(u, s) {
  const days = workDays(u), hrs = Number(u.weekly_hours) || 0;
  if (!hrs || !days.length || !days.includes(dow(s)) || holiday(s)) return 0;
  if (u.start_date && s < u.start_date) return 0;
  if (u.end_date && s >= u.end_date) return 0;
  return dayNorm(hrs, days)[dow(s)] || 0;
}
// Ugens timer fordelt på arbejdsdagene: hele halve timer på de første dage, resten på den sidste.
// 37 timer på man–fre giver 7,5 man–tor og 7 fredag.
function dayNorm(hrs, days) {
  const order = [1, 2, 3, 4, 5, 6, 0].filter((d) => days.includes(d)), n = order.length, out = {};
  const per = Math.ceil((hrs * 2) / n) / 2, last = hrs - per * (n - 1);
  order.forEach((d, i) => { out[d] = Math.round((last > 0 ? (i < n - 1 ? per : last) : hrs / n) * 60); });
  return out;
}
// Antal arbejdsdage, en fraværsperiode trækker
function leaveDays(u, from, to, half) {
  let n = 0;
  for (let s = from; s <= to; s = addDays(s, 1)) if (normMinutes(u, s) > 0) n++;
  return half && from === to ? n / 2 : n;
}
function leaveOn(uid, from, to) {
  return db.prepare("SELECT * FROM leave_requests WHERE user_id=? AND status IN ('approved','pending') AND from_date<=? AND to_date>=? ORDER BY from_date").all(uid, to, from);
}
// Ferieåret løber 1. september – 31. august
// ---------- Ferieregnskab (ferieloven, samtidighedsferie) ----------
// Ferieår Y: optjenes 1/9 Y – 31/8 Y+1 med 2,08 dag pr. måned og kan holdes 1/9 Y – 31/12 Y+1.
// Ferie optjent i en måned kan holdes fra den 1. i måneden efter. Højst 5 dage kan flyttes til næste ferieår.
const MAX_TRANSFER = 5;
const fyOf = (s) => { const y = Number(s.slice(0, 4)); return s.slice(5) >= '09-01' ? y : y - 1; };
const fy = (Y) => ({ Y, from: `${Y}-09-01`, earnTo: `${Y + 1}-08-31`, useTo: `${Y + 1}-12-31`, label: `${Y}/${String(Y + 1).slice(2)}` });
const monthEnd = (Y, i) => { const d = new Date(Date.UTC(Y, 8 + i + 1, 0)); return iso(d); };
const monthStart = (Y, i) => iso(new Date(Date.UTC(Y, 8 + i, 1)));
const r2 = (x) => Math.round(x * 100) / 100;
// Optjente feriedage i ferieår Y, som kan bruges på dato s (null = hele året)
function earned(u, Y, s) {
  // 2,08 dag pr. måned (25/12 afrundet); et helt år giver de fulde 25 dage
  const days = Number(u.vacation_days) || 0, per = r2(days / 12); let n = 0;
  for (let i = 0; i < 12; i++) {
    const ms = monthStart(Y, i), me = monthEnd(Y, i);
    if (s && me >= s) break; // måneden er ikke slut endnu
    if (u.start_date && u.start_date > me) continue;
    if (u.end_date && u.end_date <= ms) continue;
    n++;
  }
  return n >= 12 ? days : r2(n * per);
}
// Feriefridage er ikke en del af ferieloven men følger overenskomst eller personalepolitik.
// De gælder for en periode (ferieåret 1/9–31/8 eller kalenderåret) og kan ikke overføres.
db.prepare("INSERT OR IGNORE INTO settings(key,value) VALUES ('extra_days_period','feriear')").run();
const xMode = () => db.prepare("SELECT value FROM settings WHERE key='extra_days_period'").get()?.value === 'kalender' ? 'kalender' : 'feriear';
function xPeriod(d, mode = xMode()) {
  if (mode === 'kalender') { const y = d.slice(0, 4); return { key: 'K' + y, from: `${y}-01-01`, to: `${y}-12-31`, label: y }; }
  const Y = fyOf(d); return { key: 'F' + Y, from: `${Y}-09-01`, to: `${Y + 1}-08-31`, label: `${Y}/${String(Y + 1).slice(2)}` };
}
function extraFor(u, p) {
  if (u.start_date && u.start_date > p.to) return 0;
  if (u.end_date && u.end_date <= p.from) return 0;
  return Number(u.extra_days) || 0;
}
function vacation(u, today = U.today()) {
  const cur = fyOf(today), years = [cur - 1, cur, cur + 1];
  const T = db.prepare("SELECT * FROM vacation_transfers WHERE user_id=? AND status IN ('approved','pending')").all(u.id);
  const B = Object.fromEntries(years.map((Y) => [Y, {
    ...fy(Y), earnedNow: earned(u, Y, today), earnedFull: earned(u, Y, null),
    tin: T.filter((t) => t.status === 'approved' && t.from_year === Y - 1).reduce((a, t) => a + t.days, 0),
    tout: T.filter((t) => t.status === 'approved' && t.from_year === Y).reduce((a, t) => a + t.days, 0),
    tpend: T.filter((t) => t.status === 'pending' && t.from_year === Y).reduce((a, t) => a + t.days, 0),
    used: 0, planned: 0, pending: 0, alloc: 0, forskud: 0,
  }]));
  const mode = xMode(), X = {};
  const xp = (d) => { const p = xPeriod(d, mode); return (X[p.key] ||= { ...p, total: extraFor(u, p), used: 0, planned: 0, pending: 0, alloc: 0 }); };
  xp(today);
  // Fordel hver feriedag på det ældste ferieår, der har dage nok på den dato
  const reqs = db.prepare("SELECT * FROM leave_requests WHERE user_id=? AND type IN ('ferie','feriefri') AND status IN ('approved','pending') AND to_date>=? ORDER BY from_date").all(u.id, fy(cur - 1).from);
  for (const r of reqs) {
    for (let d = r.from_date; d <= r.to_date; d = addDays(d, 1)) {
      if (!normMinutes(u, d)) continue;
      const amt = r.half && r.from_date === r.to_date ? 0.5 : 1, x = r.type === 'feriefri';
      if (x) { const p = xp(d); p.alloc += amt; p[r.status === 'pending' ? 'pending' : d < today ? 'used' : 'planned'] += amt; continue; }
      const elig = [fyOf(d) - 1, fyOf(d)].filter((Y) => B[Y] && d >= B[Y].from && d <= B[Y].useTo);
      if (!elig.length) continue;
      const cap = (b) => earned(u, b.Y, d) + b.tin - b.tout - b.alloc;
      let b = elig.map((Y) => B[Y]).find((b) => cap(b) >= amt - 1e-9);
      if (!b) { b = B[elig[elig.length - 1]]; b.forskud += amt; }
      b.alloc += amt;
      b[r.status === 'pending' ? 'pending' : d < today ? 'used' : 'planned'] += amt;
    }
  }
  for (const b of Object.values(B)) {
    b.total = r2(b.earnedFull + b.tin - b.tout);
    b.left = r2(b.total - b.alloc);
    b.leftNow = r2(b.earnedNow + b.tin - b.tout - b.alloc);
    b.canTransfer = Math.max(0, Math.min(MAX_TRANSFER - b.tout - b.tpend, b.left - b.tpend));
    b.state = today < b.from ? 'future' : today > b.useTo ? 'expired' : today <= b.earnTo ? 'earning' : 'closing';
    b.daysToDeadline = Math.round((D(b.useTo) - D(today)) / 864e5);
  }
  // To bokse: sep–dec det gamle og det nye ferieår, jan–aug det nuværende og det kommende
  const boxes = today <= `${cur}-12-31` ? [B[cur - 1], B[cur]] : [B[cur], B[cur + 1]];
  const extra = Object.values(X).filter((p) => p.to >= today).sort((a, b) => (a.from < b.from ? -1 : 1)).map((p) => ({ ...p, left: r2(p.total - p.alloc), daysToEnd: Math.round((D(p.to) - D(today)) / 864e5) }));
  return { B, boxes, cur, extra, xmode: mode, perMonth: r2((Number(u.vacation_days) || 0) / 12) };
}
// Hvad trækker en periode? (til formularen)
function leaveCalc(u, from, to, half) {
  const hol = [], we = [];
  let n = 0;
  for (let s = from; s <= to && s <= addDays(from, 400); s = addDays(s, 1)) {
    if (holiday(s)) hol.push({ date: s, name: holiday(s) });
    else if (!workDays(u).includes(dow(s))) we.push(s);
    else if (normMinutes(u, s)) n++;
  }
  return { days: half && from === to ? n / 2 : n, holidays: hol, weekend: we.length };
}
function approverFor(uid, c = ctx()) { return c.managerOf(uid); }
function canDecide(me, r, c = ctx()) {
  if (r.user_id === me.id) return !c.managerOf(me.id) && is(me, 'director'); // topchefen godkender sin egen
  return is(me, 'director') || c.managerOf(r.user_id) === me.id;
}

// ---------- Bemanding: bliver afdelingen tom? ----------
// Gælder kun afdelinger med mere end én medarbejder. Fravær af alle typer tæller.
function deptMembers(c) {
  const m = new Map();
  for (const u of c.users) if (u.department_id && c.dById.has(u.department_id)) { if (!m.has(u.department_id)) m.set(u.department_id, []); m.get(u.department_id).push(u); }
  return m;
}
function absences(uids, from, to) {
  if (!uids.length) return [];
  return db.prepare(`SELECT l.*, u.name FROM leave_requests l JOIN users u ON u.id=l.user_id WHERE l.status IN ('approved','pending') AND l.from_date<=? AND l.to_date>=? AND l.user_id IN (${uids.map(() => '?').join(',')})`).all(to, from, ...uids);
}
const ranges = (dates) => { const out = []; for (const d of dates) { const l = out[out.length - 1]; if (l && addDays(l[1], 1) === d) l[1] = d; else if (l && (() => { for (let x = addDays(l[1], 1); x < d; x = addDays(x, 1)) if (![0, 6].includes(dow(x)) && !holiday(x)) return false; return true; })()) l[1] = d; else out.push([d, d]); } return out; };
const fmtRanges = (dates) => ranges(dates).map(([a, b]) => (a === b ? fmtDay(a) : `${fmtDay(a)}–${fmtDay(b)}`)).join(', ');
// For én anmodning: hvilke dage står afdelingen tom, hvis den godkendes?
// empty: alle andre er væk med godkendt fravær (eller arbejder ikke). risk: tom, hvis også de ventende godkendes.
function conflicts(r, c = ctx(), members = deptMembers(c)) {
  const u = c.byId.get(r.user_id); if (!u || !u.department_id) return null;
  const M = members.get(u.department_id) || []; if (M.length < 2) return null;
  const others = M.filter((x) => x.id !== u.id), abs = absences(others.map((x) => x.id), r.from_date, r.to_date).filter((a) => a.id !== r.id);
  const empty = [], risk = [], who = new Set();
  for (let d = r.from_date; d <= r.to_date; d = addDays(d, 1)) {
    if (!normMinutes(u, d)) continue;
    const working = others.filter((x) => normMinutes(x, d));
    const on = (x, st) => abs.some((a) => a.user_id === x.id && a.from_date <= d && a.to_date >= d && st.includes(a.status));
    if (working.every((x) => on(x, ['approved']))) empty.push(d);
    else if (working.every((x) => on(x, ['approved', 'pending']))) { risk.push(d); working.filter((x) => on(x, ['pending']) && !on(x, ['approved'])).forEach((x) => who.add(x.name)); }
  }
  if (!empty.length && !risk.length) return null;
  return { dept: c.dById.get(u.department_id).name, empty, risk, emptyTxt: fmtRanges(empty), riskTxt: fmtRanges(risk), who: [...who] };
}
// Dage i et interval, hvor en afdeling står uden nogen (godkendt eller ventende fravær)
function emptyDepts(c, from, to, scopeIds = null) {
  const members = deptMembers(c), out = {};
  for (const [did, M] of members) {
    if (M.length < 2 || (scopeIds && !M.some((x) => scopeIds.includes(x.id)))) continue;
    const abs = absences(M.map((x) => x.id), from, to);
    for (let d = from; d <= to; d = addDays(d, 1)) {
      const working = M.filter((x) => normMinutes(x, d)); if (!working.length) continue;
      const st = working.map((x) => abs.filter((a) => a.user_id === x.id && a.from_date <= d && a.to_date >= d).map((a) => a.status));
      if (st.every((s) => s.length)) (out[d] ||= []).push({ dept: c.dById.get(did).name, pending: st.some((s) => !s.includes('approved')) });
    }
  }
  return out;
}

// ---------- Ugeseddel ----------
function week(u, anyDay) {
  const mon = monday(anyDay), sun = addDays(mon, 6), t = U.today();
  const cust = db.prepare('SELECT date, SUM(minutes) m FROM time_entries WHERE user_id=? AND date BETWEEN ? AND ? GROUP BY date').all(u.id, mon, sun);
  const intern = db.prepare('SELECT date, SUM(minutes) m FROM internal_time WHERE user_id=? AND date BETWEEN ? AND ? GROUP BY date').all(u.id, mon, sun);
  const leaves = leaveOn(u.id, mon, sun);
  const days = [];
  for (let i = 0; i < 7; i++) {
    const s = addDays(mon, i), norm = normMinutes(u, s);
    const cm = cust.find((x) => x.date === s)?.m || 0, im = intern.find((x) => x.date === s)?.m || 0;
    const lv = leaves.find((r) => r.from_date <= s && r.to_date >= s) || null;
    const leaveMin = lv && lv.status === 'approved' && norm ? (lv.half ? Math.round(norm / 2) : norm) : 0;
    const total = cm + im, cover = total + leaveMin;
    let st = 'off';
    if (norm) st = s > t ? 'future' : cover >= norm - 15 ? 'ok' : s === t ? 'today' : total === 0 && !leaveMin ? 'missing' : 'short';
    else if (total) st = 'extra';
    days.push({ date: s, label: fmtDay(s), weekday: WDL[dow(s)], norm, cust: cm, intern: im, total, leave: lv, leaveMin, cover, hol: holiday(s), st });
  }
  const sum = (k) => days.reduce((a, d) => a + d[k], 0);
  const due = days.filter((d) => d.date < t);
  return {
    mon, sun, no: weekNo(mon), days, norm: sum('norm'), total: sum('total'), leaveMin: sum('leaveMin'), cust: sum('cust'), intern: sum('intern'),
    normDue: due.reduce((a, d) => a + d.norm, 0), coverDue: due.reduce((a, d) => a + d.cover, 0),
    missing: days.filter((d) => d.st === 'missing'), short: days.filter((d) => d.st === 'short'),
  };
}
function weekEntries(uid, mon) {
  const sun = addDays(mon, 6);
  const a = db.prepare(`SELECT t.id, t.date, t.minutes, t.description, t.billable, t.invoice_id, t.ticket_id, c.name cname, c.id cid, 'customer' kind
    FROM time_entries t JOIN customers c ON c.id=t.customer_id WHERE t.user_id=? AND t.date BETWEEN ? AND ?`).all(uid, mon, sun);
  const b = db.prepare("SELECT id, date, minutes, description, category, 'internal' kind FROM internal_time WHERE user_id=? AND date BETWEEN ? AND ?").all(uid, mon, sun);
  return [...a, ...b].sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : x.kind < y.kind ? -1 : 1));
}

// ---------- Vagter ----------
const nowLocal = () => new Date().toLocaleString('sv-SE', { timeZone: process.env.TZ || 'Europe/Copenhagen' }).replace(' ', 'T').slice(0, 16);
function onCallNow(deptId) {
  const n = nowLocal();
  return db.prepare(`SELECT s.*, u.name, u.initials, u.phone FROM oncall_shifts s JOIN users u ON u.id=s.user_id
    WHERE ${deptId ? 's.department_id=? AND' : ''} s.starts_at<=? AND s.ends_at>? ORDER BY s.starts_at`).all(...(deptId ? [deptId, n, n] : [n, n]));
}

// ---------- Statistik ----------
function trend(series) {
  // Sidste 3 måneder mod de 3 før
  const n = series.length; if (n < 6) return { dir: 'flat', pct: 0, a: 0, b: 0 };
  const a = series.slice(n - 3).reduce((x, y) => x + y, 0), b = series.slice(n - 6, n - 3).reduce((x, y) => x + y, 0);
  if (!a && !b) return { dir: 'flat', pct: 0, a, b };
  if (!b) return { dir: 'up', pct: null, a, b };
  const pct = Math.round(((a - b) / b) * 100);
  return { dir: pct >= 10 ? 'up' : pct <= -10 ? 'down' : 'flat', pct, a, b };
}
function customerStats(months, userIds) {
  const keys = lastMonths(months), from = keys[0] + '-01';
  const uf = userIds ? `AND %s IN (${userIds.map(() => '?').join(',') || 'NULL'})` : '';
  const ua = userIds || [];
  const cases = db.prepare(`SELECT customer_id cid, substr(created_at,1,7) m, kind, COUNT(*) n FROM tickets WHERE created_at>=? ${uf.replace('%s', 'assigned_to')} GROUP BY cid, m, kind`).all(from, ...ua);
  const time = db.prepare(`SELECT customer_id cid, substr(date,1,7) m, SUM(minutes) mins, SUM(CASE WHEN billable=1 THEN minutes ELSE 0 END) bill FROM time_entries WHERE date>=? ${uf.replace('%s', 'user_id')} GROUP BY cid, m`).all(from, ...ua);
  const custs = db.prepare('SELECT id, name, package FROM customers ORDER BY name').all();
  const rows = custs.map((c) => {
    const cs = keys.map((k) => cases.filter((x) => x.cid === c.id && x.m === k).reduce((a, x) => a + x.n, 0));
    const hs = keys.map((k) => (time.find((x) => x.cid === c.id && x.m === k)?.mins || 0) / 60);
    const kinds = {}; for (const x of cases.filter((x) => x.cid === c.id)) kinds[x.kind || 'incident'] = (kinds[x.kind || 'incident'] || 0) + x.n;
    const bill = time.filter((x) => x.cid === c.id).reduce((a, x) => a + x.bill, 0) / 60;
    const cases_ = cs.reduce((a, b) => a + b, 0), hours = hs.reduce((a, b) => a + b, 0);
    return { ...c, cs, hs, cases: cases_, hours, bill, kinds, perCase: cases_ ? hours / cases_ : null, tc: trend(cs), th: trend(hs) };
  }).filter((r) => r.cases || r.hours);
  const totals = { cs: keys.map((_, i) => rows.reduce((a, r) => a + r.cs[i], 0)), hs: keys.map((_, i) => rows.reduce((a, r) => a + r.hs[i], 0)) };
  totals.tc = trend(totals.cs); totals.th = trend(totals.hs);
  totals.cases = totals.cs.reduce((a, b) => a + b, 0); totals.hours = totals.hs.reduce((a, b) => a + b, 0);
  return { keys, rows, totals };
}
function customerDetail(cid, months, userIds) {
  const keys = lastMonths(months), from = keys[0] + '-01';
  const uf = userIds ? ` AND t.user_id IN (${userIds.map(() => '?').join(',') || 'NULL'})` : '', ua = userIds || [];
  const tf = userIds ? ` AND assigned_to IN (${userIds.map(() => '?').join(',') || 'NULL'})` : '';
  const cases = db.prepare(`SELECT substr(created_at,1,7) m, kind, COUNT(*) n FROM tickets WHERE customer_id=? AND created_at>=?${tf} GROUP BY m, kind`).all(cid, from, ...ua);
  const time = db.prepare(`SELECT substr(t.date,1,7) m, SUM(t.minutes) mins FROM time_entries t WHERE t.customer_id=? AND t.date>=?${uf} GROUP BY m`).all(cid, from, ...ua);
  const people = db.prepare(`SELECT u.id, u.name, u.initials, SUM(t.minutes) mins, SUM(CASE WHEN t.billable=1 THEN t.minutes ELSE 0 END) bill, COUNT(DISTINCT t.ticket_id) tickets
    FROM time_entries t LEFT JOIN users u ON u.id=t.user_id WHERE t.customer_id=? AND t.date>=?${uf} GROUP BY u.id ORDER BY mins DESC`).all(cid, from, ...ua);
  const top = db.prepare(`SELECT k.id, k.subject, k.kind, k.status, k.created_at, COALESCE(SUM(t.minutes),0) mins FROM tickets k LEFT JOIN time_entries t ON t.ticket_id=k.id${uf}
    WHERE k.customer_id=? AND k.created_at>=?${tf.replace('assigned_to', 'k.assigned_to')} GROUP BY k.id ORDER BY mins DESC, k.created_at DESC LIMIT 10`).all(...ua, cid, from, ...ua);
  const cs = keys.map((k) => cases.filter((x) => x.m === k).reduce((a, x) => a + x.n, 0));
  const hs = keys.map((k) => (time.find((x) => x.m === k)?.mins || 0) / 60);
  const byKind = keys.map((k) => ({ incident: 0, change: 0, project: 0, ...Object.fromEntries(cases.filter((x) => x.m === k).map((x) => [x.kind || 'incident', x.n])) }));
  return { keys, cs, hs, byKind, people, top, tc: trend(cs), th: trend(hs) };
}
function employeeStats(c, ids, months) {
  const keys = lastMonths(months), from = keys[0] + '-01', t = U.today(), thisMon = monday(t), lastMon = addDays(thisMon, -7);
  return c.users.filter((u) => ids === null || ids.includes(u.id)).map((u) => {
    const tm = db.prepare('SELECT substr(date,1,7) m, SUM(minutes) mins, SUM(CASE WHEN billable=1 THEN minutes ELSE 0 END) bill FROM time_entries WHERE user_id=? AND date>=? GROUP BY m').all(u.id, from);
    const im = db.prepare('SELECT substr(date,1,7) m, SUM(minutes) mins FROM internal_time WHERE user_id=? AND date>=? GROUP BY m').all(u.id, from);
    const hs = keys.map((k) => ((tm.find((x) => x.m === k)?.mins || 0) + (im.find((x) => x.m === k)?.mins || 0)) / 60);
    const cust = tm.reduce((a, x) => a + x.mins, 0) / 60, bill = tm.reduce((a, x) => a + x.bill, 0) / 60, intern = im.reduce((a, x) => a + x.mins, 0) / 60;
    const closed = db.prepare(`SELECT COUNT(*) n FROM tickets WHERE assigned_to=? AND closed_at>=?`).get(u.id, from).n
      || db.prepare(`SELECT COUNT(*) n FROM tickets WHERE assigned_to=? AND resolved_at>=?`).get(u.id, from).n;
    const open = db.prepare(`SELECT COUNT(*) n FROM tickets WHERE assigned_to=? AND status NOT IN ('resolved','completed','failed','rejected','cancelled','done')`).get(u.id).n;
    const cur = week(u, thisMon), prev = week(u, lastMon);
    const away = leaveOn(u.id, t, t).find((r) => r.status === 'approved') || null;
    return { u, dept: c.dById.get(u.department_id)?.name || null, manager: c.byId.get(c.managerOf(u.id)) || null, hs, cust, bill, intern, closed, open, cur, prev, th: trend(hs), away, billPct: cust + intern ? Math.round((bill / (cust + intern)) * 100) : null };
  });
}

// ---------- Mails ----------
function notify(to, subject, text) {
  try { const mail = require('./mail'); if (!mail.on()) return; const base = (getSettings().public_url || process.env.PUBLIC_URL || '').replace(/\/$/, '');
    mail.send({ to, subject, text: text.replace(/\{url\}/g, base) }).catch(() => {}); } catch (e) { /* mail er valgfri */ }
}

// ---------- Demo (kun i en ny demo-database) ----------
function seedDemo() {
  if (process.env.SEED_DEMO === 'false' || db.prepare("SELECT value FROM settings WHERE key='demo_hr_seeded'").get()) return;
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('demo_hr_seeded','1')").run();
  const hr = db.prepare("SELECT id FROM users WHERE email='hr@demo.dk'").get();
  if (!hr) return; // eksisterende installation: lad den være
  const id = (e) => db.prepare('SELECT id FROM users WHERE email=?').get(e)?.id;
  const dir = db.prepare("SELECT id FROM users WHERE role='director' ORDER BY id").get().id;
  const sup = id('support@demo.dk'), sup2 = id('sara@demo.dk'), sal = id('saelger@demo.dk');
  const insD = db.prepare('INSERT INTO departments(name,description,parent_id,manager_id,has_oncall) VALUES (?,?,?,?,?)');
  const drift = insD.run('Drift og support', 'Netværksdrift, sager og overvågning', null, sup, 1).lastInsertRowid;
  const salg = insD.run('Salg', 'Tilbud, webshop og nye kunder', null, sal, 0).lastInsertRowid;
  const adm = insD.run('Administration og HR', 'Personale, løn og økonomi', null, dir, 0).lastInsertRowid;
  db.prepare('UPDATE users SET department_id=? WHERE id IN (?,?)').run(drift, sup, sup2);
  db.prepare('UPDATE users SET department_id=? WHERE id=?').run(salg, sal);
  db.prepare('UPDATE users SET department_id=? WHERE id IN (?,?)').run(adm, hr.id, dir);
  db.prepare("UPDATE users SET start_date=? WHERE role!='customer'").run(addDays(U.today(), -400));
  // Sager og tid tilbage i tiden, så statistikken har noget at vise
  const custs = db.prepare('SELECT id, name FROM customers ORDER BY id').all();
  const weight = [[2, -0.12], [1, 0.25], [3, 0.05], [0.5, 0]]; // [antal pr. md, vækst pr. md]
  const insT = db.prepare("INSERT INTO tickets(customer_id,subject,priority,status,kind,created_by,assigned_to,created_at,resolved_at,closed_at,source) VALUES (?,?,?,?,?,?,?,?,?,?,'portal')");
  const insTime = db.prepare('INSERT INTO time_entries(customer_id,user_id,ticket_id,date,minutes,description,billable,invoice_id) VALUES (?,?,?,?,?,?,?,?)');
  const subj = { incident: ['WiFi falder ud', 'Printer kan ikke findes', 'Langsomt internet', 'Kamera offline', 'VPN virker ikke'], change: ['Opdatér firmware', 'Nyt VLAN til gæster', 'Udskift switch'], project: ['Nyt netværk i kælder'] };
  let seed = 7; const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
  const t = U.today();
  db.transaction(() => {
    for (let mi = 11; mi >= 1; mi--) {
      const mStart = addDays(t, -mi * 30);
      custs.forEach((c, ci) => {
        const [base, g] = weight[ci % weight.length];
        const n = Math.max(0, Math.round(base * Math.pow(1 + g, 11 - mi) + (rnd() - 0.5) * 1.5));
        for (let k = 0; k < n; k++) {
          const kind = rnd() < 0.75 ? 'incident' : rnd() < 0.85 ? 'change' : 'project';
          const day = addDays(mStart, Math.floor(rnd() * 28)), who = rnd() < 0.6 ? sup : sup2;
          const tid = insT.run(c.id, subj[kind][Math.floor(rnd() * subj[kind].length)], 'normal', kind === 'incident' ? 'resolved' : 'completed', kind, null, who, day + ' 09:00:00', day + ' 15:00:00', day + ' 15:00:00').lastInsertRowid;
          insTime.run(c.id, who, tid, day, 30 + Math.floor(rnd() * 8) * 15, 'Fejlsøgning og løsning', 1, -1);
        }
      });
    }
    db.prepare('UPDATE time_entries SET invoice_id=NULL WHERE invoice_id=-1').run();
    // De sidste 3 uger: fulde dage med enkelte huller
    for (const [uid, skip] of [[sup, [-3]], [sup2, [-1, -6]]]) {
      for (let i = -20; i < 0; i++) {
        const s = addDays(t, i); if ([0, 6].includes(dow(s)) || holiday(s) || skip.includes(i)) continue;
        const c = custs[Math.abs(i) % 2], cm = 60 + (Math.abs(i) % 3) * 30;
        insTime.run(c.id, uid, null, s, cm, 'Drift og overvågning', 1, null);
        db.prepare('INSERT INTO internal_time(user_id,date,minutes,category,description) VALUES (?,?,?,?,?)').run(uid, s, 444 - cm, ICATS[Math.abs(i) % 4], 'Intern tid');
      }
    }
    const insL = db.prepare('INSERT INTO leave_requests(user_id,type,from_date,to_date,note,status,approver_id,decided_by,decided_at) VALUES (?,?,?,?,?,?,?,?,?)');
    insL.run(sup2, 'ferie', addDays(monday(t), 14), addDays(monday(t), 18), 'Vinterferie', 'pending', sup, null, null);
    insL.run(sal, 'ferie', addDays(monday(t), 21), addDays(monday(t), 25), null, 'approved', dir, dir, t);
    insL.run(sup, 'sygdom', addDays(monday(t), -6), addDays(monday(t), -6), null, 'approved', dir, null, t);
    const insS = db.prepare('INSERT INTO oncall_shifts(department_id,user_id,starts_at,ends_at,created_by) VALUES (?,?,?,?,?)');
    for (let w = -1; w < 4; w++) { const m = addDays(monday(t), w * 7); insS.run(drift, w % 2 ? sup2 : sup, m + 'T16:00', addDays(m, 7) + 'T08:00', dir); }
  })();
}

const hm = (min) => (Number(min || 0) / 60).toLocaleString('da-DK', { maximumFractionDigits: 1 });
const h1 = (h) => Number(h || 0).toLocaleString('da-DK', { maximumFractionDigits: 2 });
const ST = { ok: ['ok', 'Udfyldt'], missing: ['bad', 'Mangler'], short: ['warn', 'For lidt'], today: ['info', 'I dag'], future: ['', ''], off: ['', ''], extra: ['info', 'Ekstra'] };

module.exports = {
  hm, h1, ST, LEAVE, AUTO_LEAVE, LEAVE_STATUS, ICATS, INTERNAL, WD, holiday, holidays, addDays, monday, dow, weekNo, validDate, fmtDay, monthLabel, lastMonths, nowLocal,
  dayNorm, ctx, isManager, scopeOf, canSee, deptPath, normMinutes, leaveDays, leaveOn, vacation, leaveCalc, fy, fyOf, extraFor, MAX_TRANSFER, DAYS_OFF, resetHolidays, xPeriod, approverFor, canDecide, conflicts, emptyDepts, deptMembers,
  week, weekEntries, onCallNow, trend, customerStats, customerDetail, employeeStats, notify, seedDemo,
};
