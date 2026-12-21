// Kørsel (/mileage): registrering, godkendelse hos nærmeste leder, udbetaling og kørselsregnskab. Og appens startside (/app).
const router = require('express').Router();
const { db } = require('../db');
const H = require('../hr');
const U = require('../users');
const M = require('../mileage');
const K = require('../cases');
const { requireLogin, requireRole, requirePerm, is, may, STAFF, flash } = require('../auth');

const ANY = requireRole(...H.INTERNAL);
const deny = (res, msg) => res.status(403).render('error', { title: 'Ingen adgang', message: msg || 'Kun medarbejderen selv, nærmeste leder og løn kan se kørslen.' });
const full = (id) => db.prepare('SELECT * FROM users WHERE id=? AND deleted_at IS NULL').get(id);
const isLeaderOf = (me, uid, c) => c.managerOf(uid) === me.id;
const mayDecide = (me, uid, c) => isLeaderOf(me, uid, c) || (uid === me.id && !c.managerOf(uid));
const backTo = (b, d) => (b === '/app' ? '/app' : d);
const kmTxt = (n) => Number(n).toLocaleString('da-DK', { maximumFractionDigits: 1 });
const customersFor = (u) => (is(u, ...STAFF) ? db.prepare('SELECT id,name,address,package FROM customers WHERE active=1 ORDER BY name').all() : []);
const ticketsFor = (u) => (is(u, 'director', 'support') ? db.prepare(`SELECT id, customer_id, subject, kind, created_at FROM tickets WHERE status NOT IN ${K.closedSql} ORDER BY id DESC LIMIT 200`).all() : []);
// Forslag til adresser: firmaet og de seneste steder, medarbejderen selv har kørt til og fra
function places(uid) {
  const own = db.prepare('SELECT from_addr a, id FROM mileage WHERE user_id=? UNION SELECT to_addr, id FROM mileage WHERE user_id=? ORDER BY id DESC LIMIT 60').all(uid, uid).map((x) => x.a);
  return [...new Set([require('../company').info().address, ...own].filter(Boolean))].slice(0, 20);
}
function formData(u, q = {}) {
  const last = db.prepare("SELECT * FROM mileage WHERE user_id=? AND status!='cancelled' ORDER BY id DESC LIMIT 1").get(u.id);
  const copy = q.copy ? db.prepare('SELECT * FROM mileage WHERE id=? AND user_id=?').get(q.copy, u.id) : null;
  const customers = customersFor(u), tickets = ticketsFor(u), t = q.ticket ? tickets.find((x) => x.id === Number(q.ticket)) : null;
  const f = copy ? { ...copy } : { vehicle: last?.vehicle || 'car', plate: last?.plate || '', from_addr: require('../company').info().address };
  if (t) { const c = customers.find((x) => x.id === t.customer_id); Object.assign(f, { customer_id: t.customer_id, ticket_id: t.id, to_addr: c?.address || '', purpose: `${K.ref(t)} ${t.subject}`.slice(0, 200), billable: c && require('../packages').billing(c.package) === 'usage' ? 1 : 0 }); }
  return { customers, tickets, places: places(u.id), f, open: !!(copy || t || q.add) };
}

router.get('/mileage', ANY, (req, res) => {
  const c = H.ctx(), uid = Number(req.query.u) || req.user.id, self = uid === req.user.id;
  if (!self && !isLeaderOf(req.user, uid, c) && !may(req.user, 'payroll')) return deny(res);
  const u = full(uid); if (!u) return deny(res);
  const today = U.today(), year = /^\d{4}$/.test(req.query.y || '') ? req.query.y : today.slice(0, 4);
  const rows = db.prepare(`SELECT m.*, c.name cname, x.name decider FROM mileage m LEFT JOIN customers c ON c.id=m.customer_id LEFT JOIN users x ON x.id=m.decided_by
    WHERE m.user_id=? AND substr(m.date,1,4)=? AND m.status!='cancelled' ORDER BY m.date DESC, m.id DESC`).all(uid, year);
  const ok = rows.filter((m) => ['approved', 'paid'].includes(m.status)), sum = (l, k) => M.r2(l.reduce((a, m) => a + m[k], 0));
  const mine = self ? c.users.filter((x) => isLeaderOf(req.user, x.id, c)) : [];
  const todo = mine.length ? db.prepare(`SELECT m.*, u.name, u.initials, c.name cname FROM mileage m JOIN users u ON u.id=m.user_id LEFT JOIN customers c ON c.id=m.customer_id WHERE m.status='pending' AND m.user_id IN (${mine.map(() => '?').join(',')}) ORDER BY m.date`).all(...mine.map((x) => x.id)) : [];
  res.render('mileage', { title: self ? 'Kørsel' : 'Kørsel: ' + u.name, u, self, rows, todo, team: mine, year, today, H, M, MF: self ? formData(u, req.query) : null,
    showMoney: self || may(req.user, 'payroll'), mayRemove: mayDecide(req.user, uid, c), manager: c.byId.get(c.managerOf(uid)),
    stats: { km: sum(ok, 'km'), car: sum(ok.filter((m) => m.vehicle === 'car'), 'km'), pending: sum(rows.filter((m) => m.status === 'pending'), 'km'), due: sum(rows.filter((m) => m.status === 'approved'), 'amount'), paid: sum(rows.filter((m) => m.status === 'paid'), 'amount') } });
});

router.post('/mileage', ANY, (req, res) => {
  const b = req.body, c = H.ctx(), me = full(req.user.id), t = (v, n) => String(v || '').trim().slice(0, n);
  const back = backTo(b.back, '/mileage' + (H.validDate(b.date) ? '?y=' + b.date.slice(0, 4) : ''));
  const bad = (msg) => { flash(req, 'error', msg); res.redirect(back); };
  let km = M.num(b.km);
  if (!H.validDate(b.date) || b.date > U.today()) return bad('Vælg datoen for turen. Kørsel registreres, når den er kørt.');
  if (!t(b.from_addr, 200) || !t(b.to_addr, 200) || !t(b.purpose, 300)) return bad('Udfyld fra, til og formål. Skat kræver det i kørselsregnskabet.');
  if (b.roundtrip) km *= 2;
  km = Math.round(km * 10) / 10;
  if (!(km > 0 && km <= 3000)) return bad('Angiv antal km, fx 24,5 (højst 3.000 km pr. tur).');
  const cust = b.customer_id && is(req.user, ...STAFF) ? db.prepare('SELECT id FROM customers WHERE id=?').get(b.customer_id) : null;
  const tk = cust && b.ticket_id && is(req.user, 'director', 'support') ? db.prepare('SELECT id FROM tickets WHERE id=? AND customer_id=?').get(b.ticket_id, cust.id) : null;
  const approver = c.managerOf(me.id);
  db.prepare(`INSERT INTO mileage(user_id,date,vehicle,plate,from_addr,to_addr,purpose,km,customer_id,ticket_id,billable,status,approver_id,decided_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(me.id, b.date, M.VEHICLES[b.vehicle] ? b.vehicle : 'car', t(b.plate, 12).toUpperCase() || null, t(b.from_addr, 200), t(b.to_addr, 200) + (b.roundtrip ? ' (tur/retur)' : ''), t(b.purpose, 300), km,
      cust?.id || null, tk?.id || null, cust && b.billable ? 1 : 0, approver ? 'pending' : 'approved', approver, approver ? null : new Date().toISOString());
  M.recomputeYear(me.id, b.date.slice(0, 4));
  U.log(req.user.id, me, 'mileage.registered', `${b.date}, ${kmTxt(km)} km`, req.ip);
  const a = approver && c.byId.get(approver);
  if (a) H.notify(a.email, `Kørsel til godkendelse: ${me.name}, ${kmTxt(km)} km`, `${me.name} har registreret ${kmTxt(km)} km den ${b.date} fra ${t(b.from_addr, 200)} til ${t(b.to_addr, 200)}.\nFormål: ${t(b.purpose, 300)}\n\nGodkend eller afvis her: {url}/mileage`);
  flash(req, 'ok', a ? `${kmTxt(km)} km er registreret og sendt til ${a.name}.` : `${kmTxt(km)} km er registreret.`);
  res.redirect(back);
});
router.post('/mileage/:id/decide', ANY, (req, res) => {
  const c = H.ctx(), m = db.prepare("SELECT * FROM mileage WHERE id=? AND status='pending'").get(req.params.id);
  if (!m) return res.redirect('/mileage');
  if (!mayDecide(req.user, m.user_id, c)) return deny(res, 'Kun nærmeste leder kan godkende.');
  const ok = req.body.decision === 'approve', note = String(req.body.note || '').slice(0, 500);
  db.prepare("UPDATE mileage SET status=?, decided_by=?, decided_at=datetime('now'), decision_note=? WHERE id=?").run(ok ? 'approved' : 'rejected', req.user.id, note || null, m.id);
  M.recomputeYear(m.user_id, m.date.slice(0, 4));
  const u = full(m.user_id);
  U.log(req.user.id, u, ok ? 'mileage.approved' : 'mileage.rejected', `${m.date}, ${kmTxt(m.km)} km`, req.ip);
  H.notify(u.email, `Kørsel ${m.date} er ${ok ? 'godkendt' : 'afvist'}`, `${req.user.name} har ${ok ? 'godkendt' : 'afvist'} din kørsel ${m.date} på ${kmTxt(m.km)} km.${note ? '\n\n' + note : ''}\n\n{url}/mileage`);
  flash(req, 'ok', `Kørslen for ${u.name} er ${ok ? 'godkendt' : 'afvist'}.`);
  res.redirect('/mileage');
});
router.post('/mileage/:id/delete', ANY, (req, res) => {
  const c = H.ctx(), m = db.prepare("SELECT * FROM mileage WHERE id=? AND status!='cancelled'").get(req.params.id);
  if (!m) return res.redirect('/mileage');
  if (!(m.user_id === req.user.id && m.status !== 'approved') && !mayDecide(req.user, m.user_id, c)) return deny(res, 'Godkendt kørsel kan kun fjernes af nærmeste leder.');
  const back = `/mileage?y=${m.date.slice(0, 4)}${m.user_id !== req.user.id ? '&u=' + m.user_id : ''}`;
  if (M.locked(m)) { flash(req, 'error', 'Kørslen er udbetalt eller faktureret og kan ikke fjernes.'); return res.redirect(back); }
  db.prepare("UPDATE mileage SET status='cancelled', decided_by=?, decided_at=datetime('now') WHERE id=?").run(req.user.id, m.id);
  M.recomputeYear(m.user_id, m.date.slice(0, 4));
  U.log(req.user.id, { id: m.user_id }, 'mileage.cancelled', `${m.date}, ${kmTxt(m.km)} km`, req.ip);
  flash(req, 'ok', 'Kørslen er fjernet.');
  res.redirect(back);
});
// Udbetaling (Lønudbetaling). Kun de ture, der stod på siden, markeres
router.post('/mileage/paid', requirePerm('payroll'), (req, res) => {
  const n = M.markPaid(String(req.body.ids || '').split(',').filter((x) => /^\d+$/.test(x)), req.user.id);
  if (n) { U.log(req.user.id, null, 'mileage.paid', `${n} ture`, req.ip); flash(req, 'ok', 'Kørselsgodtgørelsen er markeret som udbetalt.'); }
  res.redirect('/payroll');
});
// Kørselsregnskab for året (dokumentation til bogføring og Skat)
router.get('/mileage/export.csv', ANY, (req, res) => {
  const u = full(Number(req.query.u) || req.user.id);
  if (!u || (u.id !== req.user.id && !may(req.user, 'payroll'))) return deny(res);
  const y = /^\d{4}$/.test(req.query.y || '') ? req.query.y : U.today().slice(0, 4);
  res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', `attachment; filename="koersel-${y}-${u.id}.csv"`).send(M.csv(u, y));
});
router.post('/settings/mileage', requirePerm('settings'), (req, res) => {
  try { const y = M.saveRates(req.body); U.log(req.user.id, null, 'settings.mileage', String(y), req.ip); flash(req, 'ok', `Kørselssatserne for ${y} er gemt.`); }
  catch (e) { flash(req, 'error', e.message); }
  res.redirect('/settings#mileage');
});

// ---------- Appens startside (telefon) ----------
router.get('/app', requireLogin, (req, res) => {
  if (req.user.role === 'customer') return res.redirect('/portal');
  const me = full(req.user.id), today = U.today(), sup = is(req.user, 'director', 'support');
  const w = H.week(me, today);
  const cases = sup ? db.prepare(`SELECT t.*, c.name cname, c.package FROM tickets t JOIN customers c ON c.id=t.customer_id WHERE t.status NOT IN ${K.closedSql} AND (t.assigned_to=? OR t.assigned_to IS NULL)
    ORDER BY t.assigned_to IS NULL, CASE t.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, t.created_at LIMIT 12`).all(me.id).map((t) => ({ ...t, sla: require('../lib').slaState(t) })) : [];
  const now = H.onCallNow().filter((s) => s.user_id === me.id);
  res.render('app', { title: 'Start', H, w, day: w.days.find((d) => d.date === today), cases, today, onCall: now[0] || null, MF: formData(me), M,
    customers: sup ? customersFor(req.user) : [], tickets: ticketsFor(req.user) });
});

module.exports = router;
