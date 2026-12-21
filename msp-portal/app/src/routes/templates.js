// Svarbibliotek: oversigt, opret, ret, skjul/vis og slet
const router = require('express').Router();
const { db, audit } = require('../db');
const T = require('../templates');
const { requireRole, flash } = require('../auth');

const STAFF = requireRole('director', 'support');

router.get('/templates', STAFF, (req, res) => {
  // ?msg=<id>: ny skabelon ud fra et svar på en sag
  const m = req.query.msg && db.prepare("SELECT m.body, t.subject FROM ticket_messages m JOIN tickets t ON t.id=m.ticket_id JOIN users u ON u.id=m.user_id WHERE m.id=? AND m.internal=0 AND u.role!='customer'").get(req.query.msg);
  res.render('templates', { title: 'Svarbibliotek', T, draft: m ? { type: 'reply', title: m.subject, body: m.body } : null, edit: Number(req.query.edit) || null });
});
router.post('/templates', STAFF, (req, res) => {
  const id = Number(req.body.id) || null;
  try {
    const t = T.save(id, req.body, req.user.id);
    audit(req.user.id, id ? 'template.updated' : 'template.created', null, t.title, req.ip);
    flash(req, 'ok', `${t.title} er gemt.`);
    res.redirect(`/templates#tpl-${t.id}`);
  } catch (e) { flash(req, 'error', e.message); res.redirect(id ? `/templates?edit=${id}#tpl-${id}` : '/templates'); }
});
router.post('/templates/:id/toggle', STAFF, (req, res) => {
  const t = T.get(req.params.id);
  if (t) { T.setActive(t.id, !t.active); audit(req.user.id, t.active ? 'template.hidden' : 'template.shown', null, t.title, req.ip); flash(req, 'ok', t.active ? `${t.title} er skjult på sagerne.` : `${t.title} vises igen på sagerne.`); }
  res.redirect(`/templates#tpl-${req.params.id}`);
});
router.post('/templates/:id/delete', STAFF, (req, res) => {
  const t = T.get(req.params.id);
  if (t) { T.remove(t.id); audit(req.user.id, 'template.deleted', null, t.title, req.ip); flash(req, 'ok', `${t.title} er slettet.`); }
  res.redirect('/templates');
});

module.exports = router;
