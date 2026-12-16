const router = require('express').Router();
const { db, audit, getSettings } = require('../db');
const lib = require('../lib');
const { requireRole, requireLogin, flash } = require('../auth');

function createTicket({ customerId, subject, body, priority, userId, source }) {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(customerId);
  const sla = lib.slaFor(c.package);
  const mult = priority === 'critical' ? 0.25 : priority === 'high' ? 0.5 : 1;
  const id = db.prepare('INSERT INTO tickets(customer_id,subject,priority,created_by,source,response_due,resolve_due) VALUES (?,?,?,?,?,?,?)')
    .run(customerId, subject, lib.PRIORITIES[priority] ? priority : 'normal', userId, source || 'portal', lib.sqlNow(sla.response * mult), lib.sqlNow(sla.resolve * mult)).lastInsertRowid;
  if (body) db.prepare('INSERT INTO ticket_messages(ticket_id,user_id,body) VALUES (?,?,?)').run(id, userId, body);
  audit(userId, 'ticket.created', customerId, `#${id} ${subject}`);
  return id;
}

function canSee(user, t) {
  return user.role === 'director' || user.role === 'support' || (user.role === 'customer' && user.customer_id === t.customer_id);
}

router.get('/tickets', requireRole('director', 'support'), (req, res) => {
  const status = req.query.status || 'active';
  const where = status === 'active' ? "t.status!='resolved'" : status === 'all' ? '1=1' : 't.status=@status';
  const mine = req.query.mine ? ' AND t.assigned_to=@uid' : '';
  const tickets = db.prepare(`SELECT t.*, c.name cname, c.package, u.name aname FROM tickets t JOIN customers c ON c.id=t.customer_id LEFT JOIN users u ON u.id=t.assigned_to WHERE ${where}${mine} ORDER BY CASE t.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, t.created_at`)
    .all({ status, uid: req.user.id }).map((t) => ({ ...t, sla: lib.slaState(t) }));
  res.render('tickets', { title: 'Supportsager', tickets, status, customers: db.prepare('SELECT id,name FROM customers ORDER BY name').all() });
});

router.post('/tickets', requireLogin, (req, res) => {
  const customerId = req.user.role === 'customer' ? req.user.customer_id : Number(req.body.customer_id);
  if (!customerId || !req.body.subject) { flash(req, 'error', 'Udfyld emne.'); return res.redirect(req.get('referer') || '/'); }
  const id = createTicket({ customerId, subject: req.body.subject, body: req.body.body, priority: req.body.priority, userId: req.user.id, source: req.body.source });
  flash(req, 'ok', `Sag #${id} er oprettet.`);
  res.redirect(req.user.role === 'customer' ? `/portal/tickets/${id}` : `/tickets/${id}`);
});

router.get('/tickets/:id', requireRole('director', 'support'), (req, res) => {
  const t = db.prepare('SELECT t.*, c.name cname, c.package FROM tickets t JOIN customers c ON c.id=t.customer_id WHERE t.id=?').get(req.params.id);
  if (!t) return res.status(404).render('error', { title: 'Ikke fundet', message: 'Sagen findes ikke.' });
  const msgs = db.prepare('SELECT m.*, u.name uname, u.role FROM ticket_messages m LEFT JOIN users u ON u.id=m.user_id WHERE ticket_id=? ORDER BY created_at').all(t.id);
  const supporters = db.prepare("SELECT * FROM users WHERE role IN ('support','director') AND active=1 AND deleted_at IS NULL").all().filter((u) => require('../users').canLogin(u) || u.id === t.assigned_to);
  const times = db.prepare('SELECT t.*, u.name uname FROM time_entries t LEFT JOIN users u ON u.id=t.user_id WHERE ticket_id=?').all(t.id);
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(t.customer_id);
  res.render('ticket', { title: `Sag #${t.id}`, t: { ...t, sla: lib.slaState(t) }, msgs, supporters, times, c, myGrant: lib.activeGrant(req.user, t.customer_id), canNet: lib.canAccessNetwork(req.user, t.customer_id) });
});

router.post('/tickets/:id/reply', requireLogin, (req, res) => {
  const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(req.params.id);
  if (!t || !canSee(req.user, t) || !req.body.body) return res.status(403).end();
  const internal = req.user.role !== 'customer' && req.body.internal ? 1 : 0;
  db.prepare('INSERT INTO ticket_messages(ticket_id,user_id,body,internal) VALUES (?,?,?,?)').run(t.id, req.user.id, req.body.body, internal);
  if (req.user.role !== 'customer' && !internal && !t.first_response_at) db.prepare("UPDATE tickets SET first_response_at=datetime('now') WHERE id=?").run(t.id);
  if (req.user.role === 'customer' && t.status === 'waiting') db.prepare("UPDATE tickets SET status='open' WHERE id=?").run(t.id);
  res.redirect(req.user.role === 'customer' ? `/portal/tickets/${t.id}` : `/tickets/${t.id}`);
});

router.post('/tickets/:id/update', requireRole('director', 'support'), (req, res) => {
  const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(req.params.id);
  const status = lib.TICKET_STATUS[req.body.status] ? req.body.status : t.status;
  const priority = lib.PRIORITIES[req.body.priority] ? req.body.priority : t.priority;
  db.prepare(`UPDATE tickets SET status=?, priority=?, assigned_to=?, resolved_at=CASE WHEN ?='resolved' THEN COALESCE(resolved_at, datetime('now')) ELSE NULL END,
    first_response_at=CASE WHEN ? != 'open' THEN COALESCE(first_response_at, datetime('now')) ELSE first_response_at END WHERE id=?`)
    .run(status, priority, req.body.assigned_to || null, status, status, t.id);
  audit(req.user.id, 'ticket.updated', t.customer_id, `#${t.id} → ${status}`, req.ip);
  if (status === 'resolved') {
    // Luk evt. aktive adgangsvinduer knyttet til sagen
    db.prepare("UPDATE access_grants SET status='revoked', revoked_at=datetime('now'), revoked_by=? WHERE ticket_id=? AND status='active'").run(req.user.id, t.id);
  }
  res.redirect(`/tickets/${t.id}`);
});

module.exports = router;
module.exports.createTicket = createTicket;
