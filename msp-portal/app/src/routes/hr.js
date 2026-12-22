// Personale: ugeseddel, fravær, vagtplan, afdelinger, organisationsdiagram og statistik
const router = require('express').Router();
const { db } = require('../db');
const H = require('../hr');
const U = require('../users');
const { requireRole, requirePerm, is, flash } = require('../auth');

const ANY = requireRole(...H.INTERNAL);
const HRADM = requireRole('director', 'hr');
const deny = (res, msg) => res.status(403).render('error', { title: 'Ingen adgang', message: msg || 'Du har ikke adgang til denne medarbejder.' });
const hoursIn = (b) => Math.round(Number(String(b.hours || '0').replace(',', '.')) * 60) + Number(b.minutes || 0);
const isLeader = (me, c) => is(me, 'director') || is(me, 'hr') || c.below(me.id).length > 0;

// ---------- Ugeseddel ----------
// Overarbejde (minutter) og kørsel (km) pr. dag i ugen
function extras(uid, mon) {
  const sun = H.addDays(mon, 6), ot = {}, km = {};
  for (const r of db.prepare("SELECT date, SUM(minutes) m FROM overtime WHERE user_id=? AND date BETWEEN ? AND ? AND status IN ('pending','approved') GROUP BY date").all(uid, mon, sun)) ot[r.date] = r.m;
  for (const r of require('../mileage').perDay(uid, mon, sun)) km[r.date] = r.km;
  const sum = (o) => Object.values(o).reduce((a, x) => a + x, 0);
  return { ot, km, otSum: sum(ot), kmSum: Math.round(sum(km) * 10) / 10 };
}
router.get('/timesheet', ANY, (req, res) => {
  const c = H.ctx(), uid = Number(req.query.u) || req.user.id;
  if (!H.canSee(req.user, uid, c)) return deny(res);
  const u = c.byId.get(uid) || db.prepare('SELECT * FROM users WHERE id=?').get(uid);
  if (!u) return deny(res);
  const d = H.validDate(req.query.d) ? req.query.d : U.today();
  const w = H.week(u, d), entries = H.weekEntries(u.id, w.mon);
  const customers = is(req.user, 'director', 'support') ? db.prepare('SELECT id,name FROM customers ORDER BY name').all() : [];
  const tickets = customers.length ? db.prepare("SELECT id, customer_id, subject, kind FROM tickets WHERE status NOT IN ('resolved','completed','failed','rejected','cancelled','done') ORDER BY id DESC LIMIT 200").all() : [];
  res.render('timesheet', { title: 'Ugeseddel', u, w, entries, self: uid === req.user.id, customers, tickets, H, x: extras(u.id, w.mon), today: U.today(), leader: isLeader(req.user, c), manager: c.byId.get(c.managerOf(u.id)) });
});

router.post('/timesheet/entry', ANY, (req, res) => {
  const b = req.body, minutes = hoursIn(b), date = H.validDate(b.date) ? b.date : U.today();
  const back = b.back === '/app' ? '/app' : `/timesheet?d=${date}`;
  if (minutes <= 0 || minutes > 24 * 60) { flash(req, 'error', 'Angiv tid mellem 0 og 24 timer.'); return res.redirect(back); }
  if (b.kind === 'customer') {
    if (!is(req.user, 'director', 'support')) return deny(res, 'Kun supportere og direktøren registrerer tid på kunder.');
    const cust = db.prepare('SELECT id FROM customers WHERE id=?').get(b.customer_id);
    if (!cust) { flash(req, 'error', 'Vælg en kunde.'); return res.redirect(back); }
    const tk = b.ticket_id ? db.prepare('SELECT id FROM tickets WHERE id=? AND customer_id=?').get(b.ticket_id, cust.id) : null;
    const rate = String(b.rate ?? '').trim() === '' ? null : Number(String(b.rate).trim().replace(',', '.'));
    db.prepare('INSERT INTO time_entries(customer_id,user_id,ticket_id,date,minutes,description,billable,rate) VALUES (?,?,?,?,?,?,?,?)')
      .run(cust.id, req.user.id, tk?.id || null, date, minutes, b.description || null, b.billable && !require('../packages').ownCustomer(cust.id) ? 1 : 0, Number.isFinite(rate) && rate >= 0 ? rate : null);
  } else {
    db.prepare('INSERT INTO internal_time(user_id,date,minutes,category,description) VALUES (?,?,?,?,?)')
      .run(req.user.id, date, minutes, H.ICATS.includes(b.category) ? b.category : 'Andet', b.description || null);
  }
  flash(req, 'ok', `${(minutes / 60).toLocaleString('da-DK')} t registreret ${H.fmtDay(date)}.`);
  res.redirect(back);
});
router.post('/timesheet/internal/:id/delete', ANY, (req, res) => {
  const r = db.prepare('SELECT * FROM internal_time WHERE id=?').get(req.params.id);
  if (!r || (r.user_id !== req.user.id && !is(req.user, 'director'))) return deny(res);
  db.prepare('DELETE FROM internal_time WHERE id=?').run(r.id);
  U.log(req.user.id, { id: r.user_id }, 'time.internal_deleted', `${(r.minutes / 60).toFixed(2)} t, ${r.date}`, req.ip);
  flash(req, 'ok', 'Registreringen er slettet.');
  res.redirect(`/timesheet?d=${r.date}${r.user_id !== req.user.id ? '&u=' + r.user_id : ''}`);
});

router.get('/timesheet/team', ANY, (req, res) => {
  const c = H.ctx(), scope = H.scopeOf(req.user, c);
  if (scope !== null && !scope.length) return res.redirect('/timesheet');
  const d = H.validDate(req.query.d) ? req.query.d : U.today();
  const dept = Number(req.query.dept) || null;
  const people = c.users.filter((u) => (scope === null || scope.includes(u.id)) && (!dept || u.department_id === dept));
  const rows = people.map((u) => ({ u, w: H.week(u, d), x: extras(u.id, H.monday(d)), dept: c.dById.get(u.department_id)?.name, away: H.leaveOn(u.id, U.today(), U.today()).find((r) => r.status === 'approved') }));
  const mon = H.monday(d);
  res.render('timesheet_team', { title: 'Ugesedler', rows, mon, no: H.weekNo(mon), H, today: U.today(), depts: c.depts.filter((x) => scope === null || people.some((u) => u.department_id === x.id) || x.manager_id === req.user.id), dept });
});

// ---------- Fravær ----------
router.get('/leave', ANY, (req, res) => {
  const c = H.ctx(), me = c.byId.get(req.user.id) || req.user, scope = H.scopeOf(req.user, c);
  const mine = db.prepare('SELECT l.*, x.name decider FROM leave_requests l LEFT JOIN users x ON x.id=l.decided_by WHERE l.user_id=? ORDER BY l.from_date DESC LIMIT 50').all(me.id)
    .map((r) => ({ ...r, days: H.leaveDays(me, r.from_date, r.to_date, r.half) }));
  const pending = db.prepare("SELECT l.*, u.name, u.initials FROM leave_requests l JOIN users u ON u.id=l.user_id WHERE l.status='pending' ORDER BY l.from_date").all()
    .filter((r) => H.canDecide(req.user, r, c)).map((r) => ({ ...r, days: H.leaveDays(c.byId.get(r.user_id) || r, r.from_date, r.to_date, r.half), vac: c.byId.get(r.user_id) ? H.vacation(c.byId.get(r.user_id)) : null }));
  const members = H.deptMembers(c);
  for (const r of pending) r.cf = H.conflicts(r, c, members);
  const transfers = db.prepare("SELECT t.*, u.name, u.initials FROM vacation_transfers t JOIN users u ON u.id=t.user_id WHERE t.status='pending' ORDER BY t.created_at").all()
    .filter((r) => H.canDecide(req.user, r, c));
  // Alle de medarbejdere, jeg godkender for, med deres ønsker
  const staff = c.users.filter((x) => (x.id !== me.id || pending.some((r) => r.user_id === me.id)) && H.canDecide(req.user, { user_id: x.id }, c)).map((x) => ({ ...x, dept: c.dById.get(x.department_id)?.name || null,
    reqs: pending.filter((r) => r.user_id === x.id),
    next: db.prepare("SELECT * FROM leave_requests WHERE user_id=? AND status='approved' AND to_date>=? ORDER BY from_date LIMIT 3").all(x.id, U.today()),
    vac: H.vacation(x) })).sort((a, b) => b.reqs.length - a.reqs.length || (a.dept || '~').localeCompare(b.dept || '~', 'da') || a.name.localeCompare(b.name, 'da'));
  const myTransfers = db.prepare('SELECT t.*, x.name decider FROM vacation_transfers t LEFT JOIN users x ON x.id=t.decided_by WHERE t.user_id=? ORDER BY t.created_at DESC LIMIT 10').all(me.id);
  const t = U.today(), until = H.addDays(t, 60);
  const team = scope === null || scope.length ? db.prepare("SELECT l.*, u.name, u.initials, u.department_id FROM leave_requests l JOIN users u ON u.id=l.user_id WHERE l.status IN ('approved','pending') AND l.to_date>=? AND l.from_date<=? ORDER BY l.from_date").all(t, until)
    .filter((r) => scope === null || scope.includes(r.user_id) || r.user_id === me.id) : [];
  // Lille kalender: hvem er væk de næste 4 uger
  const days = []; for (let i = 0; i < 28; i++) days.push(H.addDays(H.monday(t), i));
  const people = [...new Set(team.map((r) => r.user_id))].map((id) => ({ id, name: team.find((r) => r.user_id === id).name, initials: team.find((r) => r.user_id === id).initials }));
  const empty = H.emptyDepts(c, days[0], days[days.length - 1], scope);
  const yr = Number(t.slice(0, 4)), hols = [yr, yr + 1].flatMap((y) => Object.entries(H.holidays(y))).filter(([d]) => d >= t).sort().slice(0, 14);
  if (!(scope === null || scope.length) && !pending.length && !transfers.length) return res.redirect('/calendar#ferie');
  res.render('leave', { title: 'Teamets fravær', staff, empty, mine, pending, transfers, myTransfers, hols, me, team, days, people, vac: H.vacation(me), H, today: t, approver: c.byId.get(H.approverFor(me.id, c)), oversee: scope === null || scope.length > 0 });
});

router.post('/leave', ANY, (req, res, next) => {
  const back = String(req.body.back || '').startsWith('/calendar') ? req.body.back : null;
  if (back) { const r0 = res.redirect.bind(res); res.redirect = (url) => r0(url === '/leave' ? back : url); }
  next();
}, (req, res) => {
  const b = req.body, c = H.ctx(), me = c.byId.get(req.user.id) || req.user;
  const from = b.from_date, to = b.to_date || b.from_date;
  if (!H.LEAVE[b.type] || !H.validDate(from) || !H.validDate(to) || to < from) { flash(req, 'error', 'Vælg type og en gyldig periode.'); return res.redirect('/calendar'); }
  if (H.addDays(from, 366) < to) { flash(req, 'error', 'Perioden er for lang.'); return res.redirect('/calendar'); }
  const half = b.half && from === to ? 1 : 0;
  if (!H.leaveDays(me, from, to, half)) { flash(req, 'error', 'Perioden har ingen arbejdsdage (weekend eller helligdag).'); return res.redirect('/calendar'); }
  if (H.leaveOn(me.id, from, to).length) { flash(req, 'error', 'Du har allerede fravær i den periode.'); return res.redirect('/calendar'); }
  const approver = H.approverFor(me.id, c), auto = H.AUTO_LEAVE.includes(b.type) || !approver;
  const id = db.prepare('INSERT INTO leave_requests(user_id,type,from_date,to_date,half,note,status,approver_id,decided_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(me.id, b.type, from, to, half, (b.note || '').slice(0, 500) || null, auto ? 'approved' : 'pending', approver, auto ? new Date().toISOString() : null).lastInsertRowid;
  U.log(req.user.id, me, 'leave.' + (auto ? 'registered' : 'requested'), `${H.LEAVE[b.type]} ${from}–${to}`, req.ip);
  const a = approver && c.byId.get(approver);
  if (a) H.notify(a.email, `${auto ? 'Fravær' : 'Ferieanmodning'}: ${me.name}, ${H.LEAVE[b.type].toLowerCase()} ${from}${to !== from ? ' til ' + to : ''}`,
    `${me.name} har ${auto ? 'meldt' : 'anmodet om'} ${H.LEAVE[b.type].toLowerCase()} fra ${from} til ${to}.${b.note ? '\n\nNote: ' + b.note : ''}\n\n${auto ? 'Det kræver ikke godkendelse.' : 'Godkend eller afvis her:'} {url}/leave`);
  let warn = '';
  if (['ferie', 'feriefri'].includes(b.type)) {
    const v = H.vacation(me), fs = Object.values(v.B).reduce((a, x) => a + x.forskud, 0), xneg = v.extra.some((x) => x.left < 0);
    if (b.type === 'ferie' && fs > 0) warn = ` Bemærk: du har ikke optjent ferie nok på det tidspunkt og går ${H.h1(fs)} dag${fs === 1 ? '' : 'e'} i forskud.`;
    if (b.type === 'feriefri' && xneg) warn = ' Bemærk: du har ikke flere feriefridage i perioden.';
  }
  if (b.type === 'afspadsering') {
    const bk = require('../overtime').bank(db.prepare('SELECT * FROM users WHERE id=?').get(me.id));
    if (bk.balance < 0) warn = ` Bemærk: du har ikke afspadsering nok og mangler ${H.h1(-bk.balance)} timer.`;
  }
  flash(req, warn ? 'error' : 'ok', (auto ? `${H.LEAVE[b.type]} er registreret${a ? ', og ' + a.name + ' har fået besked' : ''}.` : `Anmodningen er sendt til ${a ? a.name : 'din leder'}.`) + warn);
  res.redirect(String(b.back || '').startsWith('/calendar') ? b.back : '/calendar#l' + id);
});

function decideLeave(req, r, ok, note) {
  db.prepare("UPDATE leave_requests SET status=?, decided_by=?, decided_at=datetime('now'), decision_note=? WHERE id=?").run(ok ? 'approved' : 'rejected', req.user.id, (note || '').slice(0, 500) || null, r.id);
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(r.user_id);
  U.log(req.user.id, u, ok ? 'leave.approved' : 'leave.rejected', `${H.LEAVE[r.type]} ${r.from_date}–${r.to_date}`, req.ip);
  H.notify(u.email, `${H.LEAVE[r.type]} ${r.from_date}${r.to_date !== r.from_date ? ' til ' + r.to_date : ''} er ${ok ? 'godkendt' : 'afvist'}`,
    `${req.user.name} har ${ok ? 'godkendt' : 'afvist'} din anmodning om ${H.LEAVE[r.type].toLowerCase()} fra ${r.from_date} til ${r.to_date}.${note ? '\n\n' + note : ''}\n\n{url}/calendar`);
  return u;
}
router.post('/leave/:id/decide', ANY, (req, res) => {
  const c = H.ctx(), r = db.prepare('SELECT * FROM leave_requests WHERE id=?').get(req.params.id);
  if (!r || r.status !== 'pending') return res.redirect('/leave');
  if (!H.canDecide(req.user, r, c)) return deny(res, 'Kun nærmeste leder eller direktøren kan godkende.');
  const ok = req.body.decision === 'approve';
  const u = decideLeave(req, r, ok, req.body.note);
  flash(req, 'ok', `${u.name}s ${H.LEAVE[r.type].toLowerCase()} er ${ok ? 'godkendt' : 'afvist'}.`);
  res.redirect('/leave');
});
// Godkend flere på én gang fra listen
router.post('/leave/decide-many', ANY, (req, res) => {
  const c = H.ctx(), ids = [].concat(req.body.ids || []).map(Number).filter(Boolean).slice(0, 200), ok = req.body.decision !== 'reject';
  let n = 0;
  for (const id of ids) {
    const r = db.prepare("SELECT * FROM leave_requests WHERE id=? AND status='pending'").get(id);
    if (r && H.canDecide(req.user, r, c)) { decideLeave(req, r, ok, ''); n++; }
  }
  flash(req, n ? 'ok' : 'error', n ? `${n} ${n === 1 ? 'anmodning er' : 'anmodninger er'} ${ok ? 'godkendt' : 'afvist'}.` : 'Vælg mindst én anmodning.');
  res.redirect('/leave');
});
router.get('/leave/calc', ANY, (req, res) => {
  const me = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id), q = req.query;
  if (!H.validDate(q.from) || !H.validDate(q.to) || q.to < q.from) return res.json({ ok: false });
  res.json({ ok: true, ...H.leaveCalc(me, q.from, q.to, q.half === '1') });
});

// Flyt feriedage til næste ferieår (højst 5)
router.post('/leave/transfer', ANY, (req, res) => {
  const c = H.ctx(), me = c.byId.get(req.user.id) || db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
  const v = H.vacation(me), Y = Number(req.body.from_year), b = v.B[Y], days = Math.round(Number(String(req.body.days || '').replace(',', '.')) * 2) / 2;
  if (!b || b.state === 'expired' || b.state === 'future') { flash(req, 'error', 'Vælg et ferieår, der stadig kan bruges.'); return res.redirect('/calendar#ferie'); }
  if (!(days > 0) || days > b.canTransfer) { flash(req, 'error', `Du kan flytte højst ${H.h1(b.canTransfer)} dage fra ferieåret ${b.label} (maks. ${H.MAX_TRANSFER} dage, og kun dage du ikke har brugt eller planlagt).`); return res.redirect('/calendar#ferie'); }
  const approver = H.approverFor(me.id, c);
  const id = db.prepare('INSERT INTO vacation_transfers(user_id,from_year,days,note,status,approver_id,decided_at) VALUES (?,?,?,?,?,?,?)')
    .run(me.id, Y, days, (req.body.note || '').slice(0, 500) || null, approver ? 'pending' : 'approved', approver, approver ? null : new Date().toISOString()).lastInsertRowid;
  U.log(req.user.id, me, 'vacation.transfer_requested', `${days} dage fra ${b.label} til ${H.fy(Y + 1).label}`, req.ip);
  const a = approver && c.byId.get(approver);
  if (a) H.notify(a.email, `Overførsel af ferie: ${me.name}, ${H.h1(days)} dage`, `${me.name} vil flytte ${H.h1(days)} feriedage fra ferieåret ${b.label} til ${H.fy(Y + 1).label}.${req.body.note ? '\n\nNote: ' + req.body.note : ''}\n\nGodkend eller afvis her: {url}/leave`);
  flash(req, 'ok', a ? `Anmodningen om at flytte ${H.h1(days)} dage er sendt til ${a.name}.` : `${H.h1(days)} dage er flyttet til ferieåret ${H.fy(Y + 1).label}.`);
  res.redirect('/calendar#t' + id);
});
router.post('/leave/transfer/:id/decide', ANY, (req, res) => {
  const c = H.ctx(), r = db.prepare("SELECT * FROM vacation_transfers WHERE id=? AND status='pending'").get(req.params.id);
  if (!r) return res.redirect('/leave');
  if (!H.canDecide(req.user, r, c)) return deny(res, 'Kun nærmeste leder eller direktøren kan godkende.');
  const ok = req.body.decision === 'approve';
  db.prepare("UPDATE vacation_transfers SET status=?, decided_by=?, decided_at=datetime('now'), decision_note=? WHERE id=?").run(ok ? 'approved' : 'rejected', req.user.id, (req.body.note || '').slice(0, 500) || null, r.id);
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(r.user_id);
  U.log(req.user.id, u, ok ? 'vacation.transfer_approved' : 'vacation.transfer_rejected', `${r.days} dage fra ${H.fy(r.from_year).label}`, req.ip);
  H.notify(u.email, `Overførsel af ${H.h1(r.days)} feriedage er ${ok ? 'godkendt' : 'afvist'}`, `${req.user.name} har ${ok ? 'godkendt' : 'afvist'} at flytte ${H.h1(r.days)} feriedage fra ${H.fy(r.from_year).label} til ${H.fy(r.from_year + 1).label}.${req.body.note ? '\n\n' + req.body.note : ''}\n\n{url}/leave`);
  flash(req, 'ok', `Overførslen for ${u.name} er ${ok ? 'godkendt' : 'afvist'}.`);
  res.redirect('/leave');
});
router.post('/leave/transfer/:id/cancel', ANY, (req, res) => {
  const r = db.prepare("SELECT * FROM vacation_transfers WHERE id=? AND status='pending'").get(req.params.id);
  if (r && (r.user_id === req.user.id || is(req.user, 'director', 'hr'))) db.prepare("UPDATE vacation_transfers SET status='cancelled', decided_by=?, decided_at=datetime('now') WHERE id=?").run(req.user.id, r.id);
  res.redirect('/calendar#ferie');
});

router.post('/leave/:id/cancel', ANY, (req, res) => {
  const r = db.prepare('SELECT * FROM leave_requests WHERE id=?').get(req.params.id);
  const mayAdmin = is(req.user, 'director', 'hr');
  if (!r || (r.user_id !== req.user.id && !mayAdmin) || !['pending', 'approved'].includes(r.status)) return res.redirect('/leave');
  if (r.user_id === req.user.id && r.status === 'approved' && r.from_date <= U.today() && !H.AUTO_LEAVE.includes(r.type)) { flash(req, 'error', 'Fravær, der er gået i gang, kan kun annulleres af HR eller direktøren.'); return res.redirect('/calendar#ferie'); }
  db.prepare("UPDATE leave_requests SET status='cancelled', decided_by=?, decided_at=datetime('now') WHERE id=?").run(req.user.id, r.id);
  U.log(req.user.id, { id: r.user_id }, 'leave.cancelled', `${H.LEAVE[r.type]} ${r.from_date}–${r.to_date}`, req.ip);
  flash(req, 'ok', 'Fraværet er annulleret.');
  res.redirect(r.user_id === req.user.id ? '/calendar#ferie' : '/leave');
});

// Helligdage og firmaets fridage: HR, ledelsen og brugere med rettigheden "settings"
const DAYS = (req, res, next) => (is(req.user, 'director', 'hr') ? next() : requirePerm('settings')(req, res, next));
router.get('/daysoff', DAYS, (req, res) => {
  const t = U.today(), y = Number(t.slice(0, 4));
  res.render('daysoff', { title: 'Helligdage og fridage', H, hols: [y, y + 1].flatMap((n) => Object.entries(H.holidays(n))).filter(([d]) => d >= t).sort() });
});
router.post('/daysoff', DAYS, (req, res) => {
  const v = [].concat(req.body.off || []).filter((k) => H.DAYS_OFF[k]).join(',');
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES ('days_off',?)").run(v);
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES ('extra_days_period',?)").run(req.body.extra_days_period === 'kalender' ? 'kalender' : 'feriear');
  { const n = Number(String(req.body.extra_day_divisor || '').replace(',', '.')); if (n >= 1 && n <= 31) db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES ('extra_day_divisor',?)").run(String(n)); }
  H.resetHolidays();
  U.log(req.user.id, null, 'settings.days_off', v || 'ingen', req.ip);
  flash(req, 'ok', 'Fridagene er gemt.'); res.redirect('/daysoff');
});

// ---------- Vagtplan ----------
const canPlan = (me, d) => is(me, 'director', 'hr') || d.manager_id === me.id;
const validDT = (s) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(s || ''));
router.get('/oncall', ANY, (req, res) => {
  const c = H.ctx(), now = H.nowLocal();
  const depts = c.depts.filter((d) => d.has_oncall).map((d) => ({
    ...d, manager: c.byId.get(d.manager_id), now: H.onCallNow(d.id), canPlan: canPlan(req.user, d),
    members: c.users.filter((u) => u.department_id === d.id || u.id === d.manager_id),
    shifts: db.prepare('SELECT s.*, u.name, u.initials, u.phone FROM oncall_shifts s JOIN users u ON u.id=s.user_id WHERE s.department_id=? AND s.ends_at>? ORDER BY s.starts_at LIMIT 40').all(d.id, now),
  }));
  const mine = db.prepare('SELECT s.*, d.name dname FROM oncall_shifts s JOIN departments d ON d.id=s.department_id WHERE s.user_id=? AND s.ends_at>? ORDER BY s.starts_at LIMIT 5').all(req.user.id, now);
  res.render('oncall', { title: 'Vagtplan', depts, mine, H, now, users: c.users });
});
router.post('/oncall', ANY, (req, res) => {
  const b = req.body, d = db.prepare('SELECT * FROM departments WHERE id=?').get(b.department_id);
  if (!d || !d.has_oncall) return res.redirect('/oncall');
  if (!canPlan(req.user, d)) return deny(res, 'Kun afdelingens leder, HR og direktøren kan lægge vagter.');
  const u = db.prepare("SELECT id, name FROM users WHERE id=? AND role!='customer' AND deleted_at IS NULL").get(b.user_id);
  if (!u || !validDT(b.starts_at) || !validDT(b.ends_at) || b.ends_at <= b.starts_at) { flash(req, 'error', 'Vælg medarbejder og et gyldigt tidsrum.'); return res.redirect('/oncall'); }
  const weeks = Math.min(12, Math.max(1, Number(b.repeat) || 1));
  const shift = (s, n) => H.addDays(s.slice(0, 10), n) + s.slice(10);
  const clash = [];
  for (let i = 0; i < weeks; i++) {
    const s = shift(b.starts_at, i * 7), e = shift(b.ends_at, i * 7);
    const o = db.prepare('SELECT 1 FROM oncall_shifts WHERE department_id=? AND starts_at<? AND ends_at>?').get(d.id, e, s);
    if (o) { clash.push(s.slice(0, 10)); continue; }
    db.prepare('INSERT INTO oncall_shifts(department_id,user_id,starts_at,ends_at,note,created_by) VALUES (?,?,?,?,?,?)').run(d.id, u.id, s, e, b.note || null, req.user.id);
  }
  U.log(req.user.id, { id: u.id }, 'oncall.planned', `${d.name}: ${b.starts_at}${weeks > 1 ? ` (${weeks} uger)` : ''}`, req.ip);
  flash(req, clash.length ? 'error' : 'ok', clash.length ? `Vagter lagt, men ${clash.length} overlappede en eksisterende vagt og blev sprunget over (${clash.join(', ')}).` : `Vagt${weeks > 1 ? 'erne er' : 'en er'} lagt for ${u.name}.`);
  res.redirect('/oncall#d' + d.id);
});
router.post('/oncall/:id/delete', ANY, (req, res) => {
  const s = db.prepare('SELECT s.*, d.manager_id FROM oncall_shifts s JOIN departments d ON d.id=s.department_id WHERE s.id=?').get(req.params.id);
  if (!s) return res.redirect('/oncall');
  if (!canPlan(req.user, s)) return deny(res);
  db.prepare('DELETE FROM oncall_shifts WHERE id=?').run(s.id);
  flash(req, 'ok', 'Vagten er fjernet.');
  res.redirect('/oncall#d' + s.department_id);
});

// ---------- Afdelinger ----------
function deptForm(b, c, selfId) {
  const parent = Number(b.parent_id) || null, manager = Number(b.manager_id) || null;
  if (!String(b.name || '').trim()) return { err: 'Afdelingen skal have et navn.' };
  if (parent && !c.dById.has(parent)) return { err: 'Ukendt overafdeling.' };
  if (manager && !c.byId.has(manager)) return { err: 'Ukendt leder.' };
  if (selfId && parent) { const seen = new Set(); for (let d = c.dById.get(parent); d && !seen.has(d.id); d = c.dById.get(d.parent_id)) { if (d.id === selfId) return { err: 'En afdeling kan ikke ligge under sig selv.' }; seen.add(d.id); } }
  return { name: String(b.name).trim().slice(0, 80), description: (b.description || '').slice(0, 300) || null, parent, manager, oncall: b.has_oncall ? 1 : 0 };
}
router.get('/departments', ANY, (req, res) => {
  const c = H.ctx();
  const list = c.depts.map((d) => ({ ...d, path: H.deptPath(c, d.id), manager: c.byId.get(d.manager_id), members: c.users.filter((u) => u.department_id === d.id) }));
  const tree = (pid, lvl) => list.filter((d) => (d.parent_id || null) === pid && (pid !== null || !d.parent_id || !c.dById.has(d.parent_id))).flatMap((d) => [{ ...d, lvl }, ...tree(d.id, lvl + 1)]);
  const requests = db.prepare(`SELECT r.*, u.name byname, m.name mname, p.name pname, x.name decider FROM hr_requests r LEFT JOIN users u ON u.id=r.requested_by LEFT JOIN users m ON m.id=r.manager_id
    LEFT JOIN departments p ON p.id=r.parent_id LEFT JOIN users x ON x.id=r.decided_by WHERE r.status='pending' OR r.requested_by=? OR ? ORDER BY r.status='pending' DESC, r.created_at DESC LIMIT 30`)
    .all(req.user.id, is(req.user, 'director', 'hr') ? 1 : 0);
  const without = c.users.filter((u) => !u.department_id);
  res.render('departments', { title: 'Afdelinger', list: tree(null, 0), requests, without, users: c.users, depts: c.depts, admin: is(req.user, 'director', 'hr') });
});
router.post('/departments', HRADM, (req, res) => {
  const c = H.ctx(), f = deptForm(req.body, c);
  if (f.err) { flash(req, 'error', f.err); return res.redirect('/departments'); }
  const id = db.prepare('INSERT INTO departments(name,description,parent_id,manager_id,has_oncall) VALUES (?,?,?,?,?)').run(f.name, f.description, f.parent, f.manager, f.oncall).lastInsertRowid;
  if (f.manager) db.prepare('UPDATE users SET department_id=COALESCE(department_id, ?) WHERE id=?').run(id, f.manager);
  U.log(req.user.id, null, 'department.created', f.name, req.ip);
  flash(req, 'ok', `Afdelingen ${f.name} er oprettet.`);
  res.redirect('/departments/' + id);
});
router.get('/departments/:id', ANY, (req, res) => {
  const c = H.ctx(), d = c.dById.get(Number(req.params.id));
  if (!d) return res.status(404).render('error', { title: 'Ikke fundet', message: 'Afdelingen findes ikke.' });
  const members = c.users.filter((u) => u.department_id === d.id).map((u) => ({ ...u, mgr: c.byId.get(c.managerOf(u.id)) }));
  const subs = c.depts.filter((x) => x.parent_id === d.id);
  res.render('department', { title: d.name, d, path: H.deptPath(c, d.id), manager: c.byId.get(d.manager_id), reportsTo: c.byId.get(d.manager_id ? c.managerOf(d.manager_id) : null), members, subs, c, users: c.users, depts: c.depts.filter((x) => x.id !== d.id), admin: is(req.user, 'director', 'hr') });
});
router.post('/departments/:id', HRADM, (req, res) => {
  const c = H.ctx(), d = c.dById.get(Number(req.params.id)); if (!d) return res.redirect('/departments');
  const f = deptForm(req.body, c, d.id);
  if (f.err) { flash(req, 'error', f.err); return res.redirect('/departments/' + d.id); }
  db.prepare('UPDATE departments SET name=?, description=?, parent_id=?, manager_id=?, has_oncall=? WHERE id=?').run(f.name, f.description, f.parent, f.manager, f.oncall, d.id);
  if (f.manager) db.prepare('UPDATE users SET department_id=COALESCE(department_id, ?) WHERE id=?').run(d.id, f.manager);
  U.log(req.user.id, null, 'department.updated', f.name + (f.manager !== d.manager_id ? ', ny leder' : ''), req.ip);
  flash(req, 'ok', 'Gemt.'); res.redirect('/departments/' + d.id);
});
router.post('/departments/:id/delete', HRADM, (req, res) => {
  const d = db.prepare('SELECT * FROM departments WHERE id=?').get(req.params.id); if (!d) return res.redirect('/departments');
  db.transaction(() => {
    db.prepare('UPDATE users SET department_id=? WHERE department_id=?').run(d.parent_id, d.id);
    db.prepare('UPDATE departments SET parent_id=? WHERE parent_id=?').run(d.parent_id, d.id);
    db.prepare('DELETE FROM departments WHERE id=?').run(d.id);
  })();
  U.log(req.user.id, null, 'department.deleted', d.name, req.ip);
  flash(req, 'ok', `${d.name} er slettet. Medarbejdere og underafdelinger er flyttet ${d.parent_id ? 'til overafdelingen' : 'ud af afdelingen'}.`);
  res.redirect('/departments');
});
router.post('/departments/:id/members', HRADM, (req, res) => {
  const d = db.prepare('SELECT * FROM departments WHERE id=?').get(req.params.id); if (!d) return res.redirect('/departments');
  const u = db.prepare("SELECT * FROM users WHERE id=? AND role!='customer' AND deleted_at IS NULL").get(req.body.user_id);
  if (u) {
    const out = req.body.remove === '1';
    db.prepare('UPDATE users SET department_id=? WHERE id=?').run(out ? null : d.id, u.id);
    U.log(req.user.id, u, out ? 'department.member_removed' : 'department.member_added', d.name, req.ip);
  }
  res.redirect('/departments/' + d.id);
});

// Anmodning om ny afdeling (sag til HR)
router.post('/hr-requests', ANY, (req, res) => {
  const b = req.body, name = String(b.name || '').trim();
  if (!name) { flash(req, 'error', 'Skriv navnet på afdelingen.'); return res.redirect('/departments'); }
  db.prepare('INSERT INTO hr_requests(type,name,parent_id,manager_id,reason,requested_by) VALUES (?,?,?,?,?,?)')
    .run('department', name.slice(0, 80), Number(b.parent_id) || null, Number(b.manager_id) || null, (b.reason || '').slice(0, 1000) || null, req.user.id);
  U.log(req.user.id, null, 'hr_request.created', 'Ny afdeling: ' + name, req.ip);
  const RB = require('../rbac');
  const to = RB.usersWith({ area: 'hr' }).map((x) => x.email);
  const fallback = to.length ? to : RB.usersWith({ area: 'director' }).map((x) => x.email);
  H.notify(fallback, `Anmodning om ny afdeling: ${name}`, `${req.user.name} har anmodet om en ny afdeling: ${name}.${b.reason ? '\n\nBegrundelse: ' + b.reason : ''}\n\nBehandl den her: {url}/departments`);
  flash(req, 'ok', 'Anmodningen er sendt til HR.');
  res.redirect('/departments');
});
router.post('/hr-requests/:id/decide', HRADM, (req, res) => {
  const r = db.prepare("SELECT * FROM hr_requests WHERE id=? AND status='pending'").get(req.params.id);
  if (!r) return res.redirect('/departments');
  const ok = req.body.decision === 'approve';
  let did = null;
  if (ok) {
    const c = H.ctx();
    did = db.prepare('INSERT INTO departments(name,parent_id,manager_id,description) VALUES (?,?,?,?)').run(r.name, c.dById.has(r.parent_id) ? r.parent_id : null, c.byId.has(r.manager_id) ? r.manager_id : null, r.reason ? r.reason.slice(0, 300) : null).lastInsertRowid;
    if (r.manager_id) db.prepare('UPDATE users SET department_id=COALESCE(department_id, ?) WHERE id=?').run(did, r.manager_id);
  }
  db.prepare("UPDATE hr_requests SET status=?, decided_by=?, decided_at=datetime('now'), decision_note=?, department_id=? WHERE id=?").run(ok ? 'approved' : 'rejected', req.user.id, (req.body.note || '').slice(0, 500) || null, did, r.id);
  U.log(req.user.id, null, ok ? 'hr_request.approved' : 'hr_request.rejected', r.name, req.ip);
  const by = db.prepare('SELECT email FROM users WHERE id=?').get(r.requested_by);
  if (by) H.notify(by.email, `Afdelingen ${r.name} er ${ok ? 'oprettet' : 'afvist'}`, `${req.user.name} har ${ok ? 'godkendt' : 'afvist'} din anmodning om afdelingen ${r.name}.${req.body.note ? '\n\n' + req.body.note : ''}\n\n{url}/departments`);
  flash(req, 'ok', ok ? `Afdelingen ${r.name} er oprettet.` : 'Anmodningen er afvist.');
  res.redirect(ok ? '/departments/' + did : '/departments');
});

// ---------- Organisationsdiagram ----------
router.get('/org', ANY, (req, res) => {
  const c = H.ctx();
  const node = (id, seen = new Set()) => {
    if (seen.has(id)) return null; seen.add(id);
    const u = c.byId.get(id);
    const kids = (c.kids.get(id) || []).map((k) => c.byId.get(k)).sort((a, b) => (c.leads(b.id).length - c.leads(a.id).length) || a.name.localeCompare(b.name, 'da'));
    return { u, dept: c.dById.get(u.department_id), leads: c.leads(id), kids: kids.map((k) => node(k.id, seen)).filter(Boolean) };
  };
  const roots = c.users.filter((u) => !c.managerOf(u.id)).sort((a, b) => (a.role === 'director' ? -1 : 1) - (b.role === 'director' ? -1 : 1) || a.id - b.id);
  const loose = c.users.filter((u) => !u.department_id && u.id !== c.top?.id);
  res.render('org', { title: 'Organisation', roots: roots.map((r) => node(r.id)), loose, c, H });
});

// ---------- Statistik ----------
router.get('/stats', ANY, (req, res) => {
  const c = H.ctx(), me = req.user, scope = H.scopeOf(me, c);
  const custAllowed = is(me, 'director') || (!is(me, 'hr') && scope && scope.length > 0);
  if (!is(me, 'director') && !is(me, 'hr') && !(scope && scope.length)) return res.redirect('/timesheet');
  const tab = req.query.tab === 'medarbejdere' || !custAllowed ? 'medarbejdere' : 'kunder';
  const months = [3, 6, 12, 24].includes(Number(req.query.m)) ? Number(req.query.m) : 12;
  const ids = scope === null ? null : [me.id, ...scope];
  const data = tab === 'kunder' ? H.customerStats(Math.max(6, months), ids) : null;
  const emp = tab === 'medarbejdere' ? H.employeeStats(c, ids, Math.max(6, months)) : null;
  const sort = req.query.s || 'cases';
  if (data) data.rows.sort((a, b) => (sort === 'hours' ? b.hours - a.hours : sort === 'trend' ? (b.tc.pct ?? 999) - (a.tc.pct ?? 999) : sort === 'name' ? a.name.localeCompare(b.name, 'da') : b.cases - a.cases || b.hours - a.hours));
  const custList = custAllowed ? db.prepare('SELECT id, name, code FROM customers ORDER BY name').all() : [];
  res.render('stats', { title: 'Statistik', custList, tab, months, data, emp, sort, custAllowed, scoped: scope !== null, H });
});
router.get('/stats/customers/:id', requireRole('director', 'support', 'sales'), (req, res) => {
  const c = H.ctx(), scope = H.scopeOf(req.user, c);
  if (!is(req.user, 'director') && !(scope && scope.length)) return deny(res, 'Statistik kræver, at du er leder.');
  const cust = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
  if (!cust) return res.status(404).render('error', { title: 'Ikke fundet', message: 'Kunden findes ikke.' });
  const months = [6, 12, 24].includes(Number(req.query.m)) ? Number(req.query.m) : 12;
  const d = H.customerDetail(cust.id, months, scope === null ? null : [req.user.id, ...scope]);
  res.render('stats_customer', { title: 'Statistik: ' + cust.name, custList: db.prepare('SELECT id, name, code FROM customers ORDER BY name').all(), cust, d, months, H, scoped: scope !== null });
});

module.exports = router;
