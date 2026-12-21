// Personlig kalender: ferie, fri, afspadsering, overarbejde og udbetaling.
// Kun medarbejderen selv og den nærmeste leder kan se kalenderen.
const router = require('express').Router();
const { db } = require('../db');
const H = require('../hr');
const OT = require('../overtime');
const IC = require('../ical');
const CS = require('../calsync');
const U = require('../users');
const { requireRole, requirePerm, is, flash } = require('../auth');

const ANY = requireRole(...H.INTERNAL);
const deny = (res, msg) => res.status(403).render('error', { title: 'Ingen adgang', message: msg || 'Kun medarbejderen selv og den nærmeste leder kan se kalenderen.' });
const full = (id) => db.prepare('SELECT * FROM users WHERE id=? AND deleted_at IS NULL').get(id);
const isLeaderOf = (me, uid, c) => c.managerOf(uid) === me.id;
const mayDecide = (me, uid, c) => isLeaderOf(me, uid, c) || (uid === me.id && !c.managerOf(uid));
const kr = (x) => (x == null ? '–' : Number(x).toLocaleString('da-DK', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' kr.');

router.get('/calendar', ANY, (req, res) => {
  const c = H.ctx(), uid = Number(req.query.u) || req.user.id;
  if (uid !== req.user.id && !isLeaderOf(req.user, uid, c)) return deny(res);
  const u = full(uid); if (!u) return deny(res);
  const t = U.today(), m = /^\d{4}-\d{2}$/.test(req.query.m || '') ? req.query.m : t.slice(0, 7);
  const first = m + '-01', start = H.monday(first);
  const last = H.addDays(H.addDays(first, 32).slice(0, 7) + '-01', -1), end = H.addDays(H.monday(last), 6);
  const leave = db.prepare("SELECT * FROM leave_requests WHERE user_id=? AND status IN ('approved','pending') AND to_date>=? AND from_date<=?").all(uid, start, end);
  const ot = db.prepare("SELECT * FROM overtime WHERE user_id=? AND date BETWEEN ? AND ? AND status!='cancelled' ORDER BY start_time").all(uid, start, end);
  const shifts = db.prepare('SELECT s.*, d.name dname FROM oncall_shifts s JOIN departments d ON d.id=s.department_id WHERE s.user_id=? AND s.ends_at>=? AND s.starts_at<=?').all(uid, start, end + 'T23:59');
  const days = [];
  for (let d = start; d <= end; d = H.addDays(d, 1)) {
    days.push({ date: d, out: d.slice(0, 7) !== m, today: d === t, we: [0, 6].includes(H.dow(d)), hol: H.holiday(d),
      leave: leave.filter((r) => r.from_date <= d && r.to_date >= d), ot: ot.filter((o) => o.date === d),
      oncall: shifts.filter((s) => s.starts_at.slice(0, 10) <= d && s.ends_at.slice(0, 10) >= d) });
  }
  const self = uid === req.user.id;
  const bank = OT.bank(u);
  const recentOt = db.prepare('SELECT o.*, x.name decider FROM overtime o LEFT JOIN users x ON x.id=o.decided_by WHERE o.user_id=? ORDER BY o.date DESC, o.start_time DESC LIMIT 15').all(uid);
  const pays = db.prepare('SELECT p.*, x.name decider FROM payouts p LEFT JOIN users x ON x.id=p.decided_by WHERE p.user_id=? ORDER BY p.created_at DESC LIMIT 10').all(uid);
  // Til godkendelse hos mig (kun mine direkte medarbejdere)
  const mine = c.users.filter((x) => isLeaderOf(req.user, x.id, c)).map((x) => x.id);
  const ph = mine.map(() => '?').join(',') || 'NULL';
  const otTodo = self ? db.prepare(`SELECT o.*, u.name, u.initials FROM overtime o JOIN users u ON u.id=o.user_id WHERE o.status='pending' AND o.user_id IN (${ph}) ORDER BY o.date`).all(...mine) : [];
  const payTodo = self ? db.prepare(`SELECT p.*, u.name, u.initials FROM payouts p JOIN users u ON u.id=p.user_id WHERE p.status='pending' AND p.user_id IN (${ph}) ORDER BY p.created_at`).all(...mine) : [];
  const team = self ? c.users.filter((x) => mine.includes(x.id)) : [];
  const ym = (k, n) => { const [y, mm] = k.split('-').map(Number); const d = new Date(Date.UTC(y, mm - 1 + n, 1)); return d.toISOString().slice(0, 7); };
  const mineLv = db.prepare('SELECT l.*, x.name decider FROM leave_requests l LEFT JOIN users x ON x.id=l.decided_by WHERE l.user_id=? ORDER BY l.from_date DESC LIMIT 30').all(uid)
    .map((r) => ({ ...r, days: H.leaveDays(u, r.from_date, r.to_date, r.half) }));
  const myTransfers = db.prepare('SELECT t.*, x.name decider FROM vacation_transfers t LEFT JOIN users x ON x.id=t.decided_by WHERE t.user_id=? ORDER BY t.created_at DESC LIMIT 10').all(uid);
  const yr = Number(t.slice(0, 4)), hols = [yr, yr + 1].flatMap((y) => Object.entries(H.holidays(y))).filter(([d]) => d >= t).sort().slice(0, 14);
  res.render('calendar', { mine: mineLv, myTransfers, hols, title: self ? 'Min kalender' : 'Kalender: ' + u.name, u, self, m, prev: ym(m, -1), next: ym(m, 1), days, bank, recentOt, pays, otTodo, payTodo, team, H, OT, kr,
    showMoney: self, mayRemove: mayDecide(req.user, uid, c), today: t, ...(self ? OT.formData(req.user) : {}), manager: c.byId.get(c.managerOf(uid)), vac: H.vacation(u), ical: self ? IC.urls(req, uid) : null,
    calsync: self && CS.on() ? { google: CS.provider() === 'google', enabled: u.calsync !== 0, email: u.email } : null });
});

// ---------- iCal-abonnement (uden login, nøglen i adressen er adgangen) ----------
router.get('/ical/:token.ics', (req, res) => {
  const u = IC.byToken(req.params.token);
  if (!u || !U.canLogin(u) || !U.isStaff(u)) return res.status(404).type('text/plain').send('Ikke fundet');
  const host = (req.get('host') || 'msp-portal').replace(/:\d+$/, '');
  res.set('Cache-Control', 'private, max-age=300').type('text/calendar; charset=utf-8')
    .set('Content-Disposition', `inline; filename="${req.query.team ? 'team' : 'kalender'}.ics"`)
    .send(IC.feed(u, { withTeam: !!req.query.team, host }));
});
router.post('/calendar/ical/reset', ANY, (req, res) => {
  IC.reset(req.user.id);
  U.log(req.user.id, req.user, 'ical.reset', 'Ny kalenderadresse', req.ip);
  flash(req, 'ok', 'Du har fået en ny kalenderadresse. Den gamle virker ikke længere, så opdatér abonnementet i din kalender.');
  res.redirect('/calendar#ical');
});

// Medarbejderen kan selv slå kalendersynkroniseringen fra og til (fra = begivenhederne fjernes igen)
router.post('/calendar/sync', ANY, (req, res) => {
  const v = req.body.calsync ? 1 : 0;
  db.prepare('UPDATE users SET calsync=? WHERE id=?').run(v, req.user.id);
  flash(req, 'ok', v ? 'Din ferie, dit fravær og dine vagter lægges i din kalender om lidt.' : 'Synkroniseringen er slået fra. Begivenhederne fjernes fra din kalender om lidt.');
  res.redirect('/calendar#ical');
});

// ---------- Overarbejde ----------
router.post('/overtime', ANY, (req, res) => {
  const b = req.body, c = H.ctx(), me = full(req.user.id);
  const back = b.back === '/app' ? '/app' : `/calendar?m=${String(b.date || '').slice(0, 7)}`;
  if (!H.validDate(b.date) || !OT.validTime(b.start_time) || !OT.validTime(b.end_time) || b.start_time === b.end_time) { flash(req, 'error', 'Angiv dato og tidsrum, fx 16:00 til 19:30.'); return res.redirect(back); }
  if (b.date > H.addDays(U.today(), 1)) { flash(req, 'error', 'Overarbejde registreres, når det er udført.'); return res.redirect(back); }
  const cust = b.customer_id && is(req.user, 'director', 'support') ? db.prepare('SELECT id FROM customers WHERE id=?').get(b.customer_id) : null;
  const minutes = OT.span(b.start_time, b.end_time);
  if (minutes > 16 * 60) { flash(req, 'error', 'Højst 16 timer ad gangen.'); return res.redirect(back); }
  const clash = db.prepare("SELECT * FROM overtime WHERE user_id=? AND date=? AND status IN ('pending','approved')").all(me.id, b.date)
    .some((o) => b.start_time < o.end_time && o.start_time < b.end_time && b.end_time > b.start_time && o.end_time > o.start_time);
  if (clash) { flash(req, 'error', 'Du har allerede overarbejde i det tidsrum.'); return res.redirect(back); }
  const approver = c.managerOf(me.id);
  const id = db.prepare('INSERT INTO overtime(user_id,date,start_time,end_time,minutes,note,status,approver_id,decided_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(me.id, b.date, b.start_time, b.end_time, minutes, (b.note || '').slice(0, 500) || null, approver ? 'pending' : 'approved', approver, approver ? null : new Date().toISOString()).lastInsertRowid;
  if (cust) OT.addTime(id, { customerId: cust.id, ticketId: b.ticket_id, billable: b.billable, rate: b.rate });
  OT.recomputeDay(me.id, b.date);
  const o = db.prepare('SELECT * FROM overtime WHERE id=?').get(id);
  U.log(req.user.id, me, 'overtime.registered', `${b.date} ${b.start_time}–${b.end_time}`, req.ip);
  const a = approver && c.byId.get(approver);
  if (a) H.notify(a.email, `Overarbejde til godkendelse: ${me.name}, ${H.hm(minutes)} t`, `${me.name} har registreret overarbejde ${b.date} kl. ${b.start_time}–${b.end_time} (${H.hm(minutes)} timer).${b.note ? '\n\n' + b.note : ''}\n\nGodkend eller afvis her: {url}/calendar`);
  flash(req, 'ok', `${H.hm(minutes)} timers overarbejde er registreret (${H.hm(o.m50)} t med +50 % og ${H.hm(o.m100)} t med +100 %, svarer til ${H.h1(OT.value(o))} timers afspadsering)${a ? ' og sendt til ' + a.name : ''}.`);
  res.redirect(back);
});
router.post('/overtime/:id/decide', ANY, (req, res) => {
  const c = H.ctx(), o = db.prepare("SELECT * FROM overtime WHERE id=? AND status='pending'").get(req.params.id);
  if (!o) return res.redirect('/calendar');
  if (!mayDecide(req.user, o.user_id, c)) return deny(res, 'Kun nærmeste leder kan godkende.');
  const ok = req.body.decision === 'approve';
  db.prepare("UPDATE overtime SET status=?, decided_by=?, decided_at=datetime('now'), decision_note=? WHERE id=?").run(ok ? 'approved' : 'rejected', req.user.id, (req.body.note || '').slice(0, 500) || null, o.id);
  OT.recomputeDay(o.user_id, o.date);
  const u = full(o.user_id);
  U.log(req.user.id, u, ok ? 'overtime.approved' : 'overtime.rejected', `${o.date} ${o.start_time}–${o.end_time}`, req.ip);
  H.notify(u.email, `Overarbejde ${o.date} er ${ok ? 'godkendt' : 'afvist'}`, `${req.user.name} har ${ok ? 'godkendt' : 'afvist'} dit overarbejde ${o.date} kl. ${o.start_time}–${o.end_time}.${req.body.note ? '\n\n' + req.body.note : ''}\n\n{url}/calendar`);
  flash(req, 'ok', `Overarbejdet for ${u.name} er ${ok ? 'godkendt' : 'afvist'}.`);
  res.redirect('/calendar');
});
router.post('/overtime/:id/delete', ANY, (req, res) => {
  const c = H.ctx(), o = db.prepare('SELECT * FROM overtime WHERE id=?').get(req.params.id);
  if (!o) return res.redirect('/calendar');
  const own = o.user_id === req.user.id && o.status !== 'approved';
  if (!own && !mayDecide(req.user, o.user_id, c)) return deny(res, 'Godkendt overarbejde kan kun fjernes af nærmeste leder.');
  db.prepare("UPDATE overtime SET status='cancelled', decided_by=?, decided_at=datetime('now') WHERE id=?").run(req.user.id, o.id);
  const kept = OT.dropTime(o);
  OT.recomputeDay(o.user_id, o.date);
  U.log(req.user.id, { id: o.user_id }, 'overtime.cancelled', `${o.date} ${o.start_time}–${o.end_time}`, req.ip);
  flash(req, 'ok', kept ? 'Overarbejdet er fjernet. Tiden på kunden er faktureret og bliver stående.' : 'Overarbejdet er fjernet.');
  res.redirect(`/calendar?m=${o.date.slice(0, 7)}${o.user_id !== req.user.id ? '&u=' + o.user_id : ''}`);
});

// ---------- Udbetaling ----------
router.post('/payouts', ANY, (req, res) => {
  const c = H.ctx(), me = full(req.user.id), bk = OT.bank(me);
  const hours = Math.round(Number(String(req.body.hours || '').replace(',', '.')) * 100) / 100;
  if (!(hours > 0) || hours > bk.balance + 1e-9) { flash(req, 'error', `Du kan få udbetalt højst ${H.h1(bk.balance)} timer.`); return res.redirect('/calendar'); }
  const approver = c.managerOf(me.id), rate = bk.rate;
  const id = db.prepare('INSERT INTO payouts(user_id,hours,rate,amount,note,status,approver_id,decided_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(me.id, hours, rate, rate ? Math.round(hours * rate * 100) / 100 : null, (req.body.note || '').slice(0, 500) || null, approver ? 'pending' : 'approved', approver, approver ? null : new Date().toISOString()).lastInsertRowid;
  U.log(req.user.id, me, 'payout.requested', `${hours} timer`, req.ip);
  const a = approver && c.byId.get(approver);
  if (a) H.notify(a.email, `Udbetaling af overarbejde: ${me.name}, ${H.h1(hours)} timer`, `${me.name} beder om at få ${H.h1(hours)} timers overarbejde udbetalt.\n\nGodkend eller afvis her: {url}/calendar`);
  flash(req, 'ok', `Anmodningen om udbetaling af ${H.h1(hours)} timer${rate ? ' (' + kr(hours * rate) + ')' : ''} er sendt${a ? ' til ' + a.name : ''}.`);
  res.redirect('/calendar#p' + id);
});
router.post('/payouts/:id/decide', ANY, (req, res) => {
  const c = H.ctx(), p = db.prepare("SELECT * FROM payouts WHERE id=? AND status='pending'").get(req.params.id);
  if (!p) return res.redirect('/calendar');
  if (!mayDecide(req.user, p.user_id, c)) return deny(res, 'Kun nærmeste leder kan godkende.');
  const ok = req.body.decision === 'approve';
  db.prepare("UPDATE payouts SET status=?, decided_by=?, decided_at=datetime('now'), decision_note=? WHERE id=?").run(ok ? 'approved' : 'rejected', req.user.id, (req.body.note || '').slice(0, 500) || null, p.id);
  const u = full(p.user_id);
  U.log(req.user.id, u, ok ? 'payout.approved' : 'payout.rejected', `${p.hours} timer`, req.ip);
  H.notify(u.email, `Udbetaling af ${H.h1(p.hours)} timer er ${ok ? 'godkendt' : 'afvist'}`, `${req.user.name} har ${ok ? 'godkendt' : 'afvist'} din anmodning om udbetaling af ${H.h1(p.hours)} timers overarbejde.${ok ? ' Den kommer med ved næste lønkørsel.' : ''}${req.body.note ? '\n\n' + req.body.note : ''}\n\n{url}/calendar`);
  if (ok) H.notify(require('../rbac').usersWith({ perm: 'payroll' }).filter((x) => x.id !== req.user.id).map((x) => x.email), `Udbetaling til lønkørsel: ${u.name}`, `${req.user.name} har godkendt udbetaling af ${H.h1(p.hours)} timers overarbejde til ${u.name}.\n\n{url}/payroll`);
  flash(req, 'ok', `Udbetalingen til ${u.name} er ${ok ? 'godkendt og sendt til lønkørsel' : 'afvist'}.`);
  res.redirect('/calendar');
});
router.post('/payouts/:id/cancel', ANY, (req, res) => {
  const p = db.prepare("SELECT * FROM payouts WHERE id=? AND status='pending'").get(req.params.id);
  if (p && p.user_id === req.user.id) db.prepare("UPDATE payouts SET status='cancelled', decided_by=?, decided_at=datetime('now') WHERE id=?").run(req.user.id, p.id);
  res.redirect('/calendar');
});

// ---------- Lønkørsel (direktør og HR) ----------
router.get('/payroll', requirePerm('payroll'), (req, res) => {
  const rows = db.prepare(`SELECT p.*, u.name, u.initials, u.hourly_wage, u.monthly_salary, x.name decider, y.name payer FROM payouts p JOIN users u ON u.id=p.user_id
    LEFT JOIN users x ON x.id=p.decided_by LEFT JOIN users y ON y.id=p.paid_by WHERE p.status IN ('approved','paid') ORDER BY p.status='approved' DESC, p.decided_at DESC LIMIT 100`).all();
  for (const r of rows) if (r.status === 'approved' && r.amount == null && r.kind !== 'feriefri') { const rate = OT.rateOf(r); if (rate) { r.rate = rate; r.amount = Math.round(r.hours * rate * 100) / 100; } }
  const PX = require('../payexport');
  const now = new Date(), prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, '0')}`;
  res.render('payroll', { title: 'Lønudbetaling', rows, kr, H, divisor: require('../xpay').divisor(), PX, month, xrows: PX.lines(month), kmDue: require('../mileage').payable() });
});
// Løneksport (CSV til lønsystemet)
router.post('/payroll/lonarter', requirePerm('payroll'), (req, res) => {
  require('../payexport').saveLart(req.body);
  flash(req, 'ok', 'Lønarterne er gemt.');
  res.redirect('/payroll?month=' + encodeURIComponent(req.body.month || '') + '#export');
});
router.post('/payroll/export', requirePerm('payroll'), (req, res) => {
  const PX = require('../payexport');
  const month = /^\d{4}-\d{2}$/.test(req.body.month || '') ? req.body.month : null;
  if (!month) return res.redirect('/payroll');
  const rows = PX.lines(month);
  const used = rows.filter((r) => r.lart);
  if (req.body.mark) for (const r of used.filter((x) => x.payout)) {
    db.prepare("UPDATE payouts SET status='paid', rate=COALESCE(rate,?), amount=COALESCE(amount,?), paid_by=?, paid_at=datetime('now') WHERE id=? AND status='approved'").run(r.rate, r.amount, req.user.id, r.payout);
  }
  if (req.body.mark) require('../mileage').markPaid([...new Set(used.flatMap((x) => x.trips || []))], req.user.id);
  U.log(req.user.id, null, 'payroll.export', `${month}: ${used.length} linjer${req.body.mark ? ', udbetalinger markeret' : ''}`, req.ip);
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="loen-${month}.csv"`);
  res.send(PX.csv(rows));
});
router.post('/payouts/:id/paid', requirePerm('payroll'), (req, res) => {
  const p = db.prepare("SELECT p.*, u.hourly_wage, u.monthly_salary FROM payouts p JOIN users u ON u.id=p.user_id WHERE p.id=? AND p.status='approved'").get(req.params.id);
  if (p) {
    const rate = p.rate || OT.rateOf(p), amount = p.amount ?? (rate ? Math.round(p.hours * rate * 100) / 100 : null);
    db.prepare("UPDATE payouts SET status='paid', rate=?, amount=?, paid_by=?, paid_at=datetime('now') WHERE id=?").run(rate, amount, req.user.id, p.id);
    U.log(req.user.id, { id: p.user_id }, 'payout.paid', `${p.hours} timer, ${kr(amount)}`, req.ip);
    flash(req, 'ok', 'Markeret som udbetalt.');
  }
  res.redirect('/payroll');
});

module.exports = router;
