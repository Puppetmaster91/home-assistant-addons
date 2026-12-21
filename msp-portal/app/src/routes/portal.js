// Kundeportal
const router = require('express').Router();
const { db, audit } = require('../db');
const lib = require('../lib');
const ai = require('../ai');
const { requireRole, flash } = require('../auth');
const { createTicket } = require('./tickets');

const C = requireRole('customer');
const Q = require('../quotes');

router.get('/portal', C, async (req, res) => {
  const cid = req.user.customer_id;
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(cid);
  lib.expireGrants();
  // Overvågning: kameraer live fra Protect, hvis kunden har Protect-enheder
  let protect = null;
  if (db.prepare("SELECT 1 FROM devices WHERE customer_id=? AND product_line='protect' LIMIT 1").get(cid)) {
    try { protect = await require('../unifi').protectCameras(c); } catch (e) { protect = { error: true, cameras: [] }; }
  }
  const now = new Date().toISOString();
  res.render('portal', {
    protect,
    approvals: db.prepare("SELECT * FROM tickets WHERE customer_id=? AND kind='change' AND status='awaiting_approval' ORDER BY planned_start").all(cid),
    maintUp: db.prepare('SELECT * FROM maintenance WHERE customer_id=? AND ends_at>=? ORDER BY starts_at LIMIT 5').all(cid, now),
    projects: db.prepare(`SELECT * FROM tickets WHERE customer_id=? AND kind='project' AND status NOT IN ${require('../cases').closedSql}`).all(cid).map((t) => ({ ...t, ps: require('../cases').projectStats(t) })),
    title: 'Mit netværk', c, Q,
    st: lib.customerStatus(cid), up: lib.uptime(cid), daily: lib.dailyUptime(cid),
    devices: db.prepare("SELECT * FROM devices WHERE customer_id=? ORDER BY CASE WHEN product_line='protect' THEN 1 ELSE 0 END, type, name").all(cid),
    alerts: db.prepare('SELECT * FROM alerts WHERE customer_id=? AND resolved_at IS NULL').all(cid),
    products: db.prepare('SELECT * FROM products WHERE customer_id=? ORDER BY purchase_date DESC').all(cid).map((p) => ({ ...p, w: lib.warranty(p) })),
    renewals: require('../renewals').forCustomer(cid),
    statusPosts: require('../status').postsFor(cid).map((p) => ({ ...p, stateLabel: require('../status').STATES[p.updates[0]?.state] || '' })),
    docs: db.prepare('SELECT * FROM documents WHERE customer_id=? ORDER BY created_at DESC').all(cid),
    tickets: db.prepare("SELECT * FROM tickets WHERE customer_id=? AND kind!='problem' ORDER BY created_at DESC LIMIT 10").all(cid),
    grants: db.prepare("SELECT g.*, u.name uname FROM access_grants g JOIN users u ON u.id=g.support_user_id WHERE g.customer_id=? AND g.status='active'").all(cid),
    accessLog: db.prepare("SELECT a.*, u.name uname FROM audit_log a LEFT JOIN users u ON u.id=a.user_id WHERE a.customer_id=? AND (a.action LIKE 'network.%' OR a.action LIKE 'access.%' OR a.action LIKE 'protect.%') ORDER BY ts DESC LIMIT 15").all(cid),
    invoices: db.prepare("SELECT * FROM invoices WHERE customer_id=? AND status IN ('exported','paid') ORDER BY period DESC").all(cid),
    cards: require('../hourcards').forCustomer(cid),
    quotes: db.prepare("SELECT * FROM quotes WHERE customer_id=? AND status!='draft' ORDER BY CASE status WHEN 'sent' THEN 0 ELSE 1 END, COALESCE(sent_at, created_at) DESC LIMIT 10").all(cid)
      .map((q) => ({ ...q, totals: Q.totals(Q.lines(q.id)), expired: Q.expired(q) })),
  });
});

router.get('/portal/tickets/:id', C, (req, res) => {
  const t = db.prepare("SELECT * FROM tickets WHERE id=? AND customer_id=? AND kind!='problem'").get(req.params.id, req.user.customer_id);
  if (!t) return res.status(404).render('error', { title: 'Ikke fundet', message: 'Sagen findes ikke.' });
  const msgs = db.prepare('SELECT m.*, u.name uname, u.role FROM ticket_messages m LEFT JOIN users u ON u.id=m.user_id WHERE ticket_id=? AND internal=0 ORDER BY created_at').all(t.id);
  const K = require('../cases');
  res.render('portal_ticket', { att: require('../attachments').forTicket(t.id, { customer: true }), kbHits: require('../kb').suggest(t.subject, t.customer_id, { portal: true }), title: `${K.ref(t)} ${t.subject}`, t, msgs, ps: t.kind === 'project' ? K.projectStats(t) : null,
    tasks: t.kind === 'project' ? db.prepare('SELECT * FROM project_tasks WHERE ticket_id=? ORDER BY done, sort, id').all(t.id) : [],
    maint: db.prepare('SELECT * FROM maintenance WHERE ticket_id=? ORDER BY starts_at').all(t.id) });
});

router.get('/portal/invoices/:id', C, (req, res) => {
  const inv = db.prepare("SELECT i.*, c.name cname, c.address, c.cvr, c.email FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.id=? AND i.customer_id=? AND i.status IN ('exported','paid')").get(req.params.id, req.user.customer_id);
  if (!inv) return res.status(404).end();
  res.render('invoice', { title: `Faktura #${inv.id}`, inv, B: require('../billing'), dinero: false, lines: db.prepare('SELECT * FROM invoice_lines WHERE invoice_id=?').all(inv.id) });
});

// Tilbud: kunden ser tilbud, der er sendt til dem, og kan godkende eller afvise dem
const portalQuote = (req) => db.prepare("SELECT * FROM quotes WHERE id=? AND customer_id=? AND status!='draft'").get(req.params.id, req.user.customer_id);
router.get('/portal/quotes/:id', C, (req, res) => {
  const q = portalQuote(req);
  if (!q) return res.status(404).render('error', { title: 'Ikke fundet', message: 'Tilbuddet findes ikke.' });
  const lines = Q.lines(q.id);
  res.render('portal_quote', { title: `Tilbud #${q.id}`, q, lines, totals: Q.totals(lines), Q, expired: Q.expired(q),
    c: db.prepare('SELECT name FROM customers WHERE id=?').get(q.customer_id) });
});
router.post('/portal/quotes/:id/decide', C, (req, res) => {
  const q = portalQuote(req);
  if (!q) return res.status(404).end();
  const back = `/portal/quotes/${q.id}`;
  if (q.status !== 'sent') { flash(req, 'error', 'Tilbuddet er allerede besvaret.'); return res.redirect(back); }
  if (Q.expired(q)) { flash(req, 'error', 'Tilbuddet er udløbet. Kontakt os for et nyt tilbud.'); return res.redirect(back); }
  const ok = req.body.decision === 'accept', note = String(req.body.note || '').trim().slice(0, 2000) || null;
  if (ok && !req.body.confirm) { flash(req, 'error', 'Sæt flueben for at bekræfte godkendelsen.'); return res.redirect(back); }
  const who = { userId: req.user.id, name: req.user.name, via: `i portalen fra ${req.ip}`, note };
  let done = [];
  try { if (ok) done = Q.accept(q, who).done; else Q.reject(q, who); }
  catch (e) { flash(req, 'error', e.message); return res.redirect(back); }
  audit(req.user.id, ok ? 'quote.accepted' : 'quote.rejected', q.customer_id, `#${q.id} af ${req.user.name} i portalen${done.length ? ': ' + done.join(', ') : ''}`, req.ip);
  Q.notifyDecision(q, ok, req.user.name, note).catch((e) => console.error('Tilbudsmail:', e.message));
  flash(req, 'ok', ok ? 'Tak. Tilbuddet er godkendt, og vi går i gang.' : 'Tilbuddet er afvist. Tak for svaret.');
  res.redirect(back);
});

// AI-chat
router.get('/portal/chat', C, (req, res) => {
  if (!ai.on()) return res.redirect('/portal');
  res.render('chat', { title: 'AI-support', history: req.session.chat || [], aiOn: ai.enabled() });
});
router.post('/portal/chat', C, async (req, res) => {
  if (!ai.on()) return res.redirect('/portal');
  const msg = String(req.body.message || '').slice(0, 2000).trim();
  if (!msg) return res.json({ error: 'Tom besked' });
  const history = req.session.chat || [];
  history.push({ role: 'user', content: msg });
  const answer = await ai.reply(history, req.user.customer_id);
  history.push({ role: 'assistant', content: answer });
  req.session.chat = history.slice(-30);
  res.json({ answer });
});
router.post('/portal/chat/escalate', C, (req, res) => {
  const history = req.session.chat || [];
  if (!history.length) return res.redirect('/portal/chat');
  const body = 'Oprettet fra AI-chat. Samtale:\n\n' + history.map((m) => `${m.role === 'user' ? 'Kunde' : 'AI'}: ${m.content}`).join('\n\n');
  const subject = (history.find((m) => m.role === 'user')?.content || 'Hjælp ønskes').slice(0, 80);
  const id = createTicket({ customerId: req.user.customer_id, subject, body, priority: 'normal', userId: req.user.id, source: 'ai-chat' });
  req.session.chat = [];
  flash(req, 'ok', `Supportsag #${id} er oprettet. Vi vender tilbage hurtigst muligt.`);
  res.redirect(`/portal/tickets/${id}`);
});
router.post('/portal/chat/clear', C, (req, res) => { req.session.chat = []; res.redirect('/portal/chat'); });

module.exports = router;
