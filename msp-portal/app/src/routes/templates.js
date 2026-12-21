// Svarbibliotek: faner pr. sagstype. Support og ledelse kan se teksterne; kun rettigheden templates kan oprette, rette, skjule og slette
const router = require('express').Router();
const { db, audit } = require('../db');
const T = require('../templates');
const CC = require('../closecodes');
const { requirePerm, requireLogin, is, may, flash } = require('../auth');

const EDIT = requirePerm('templates');
const READ = (req, res, next) => (is(req.user, 'director', 'support') ? next() : EDIT(req, res, next));
const url = (t, extra = '') => `/templates?tab=${T.tabOf(t.kind)}${extra}#tpl-${t.id}`;

router.get('/templates', requireLogin, READ, (req, res) => {
  // ?msg=<id>: ny skabelon ud fra et svar på en sag
  const m = may(req.user, 'templates') && req.query.msg && db.prepare("SELECT m.body, t.subject, t.kind FROM ticket_messages m JOIN tickets t ON t.id=m.ticket_id JOIN users u ON u.id=m.user_id WHERE m.id=? AND m.internal=0 AND u.role!='customer'").get(req.query.msg);
  const tab = m ? m.kind : Object.hasOwn(T.TABS, req.query.tab || '') ? req.query.tab : 'global';
  res.render('templates', { title: 'Svarbibliotek', T, tab, counts: T.counts(), codes: tab === 'global' ? [] : CC.visible(tab), draft: m ? { type: 'reply', title: m.subject, body: m.body } : null, edit: Number(req.query.edit) || null });
});
router.post('/templates', EDIT, (req, res) => {
  const old = Number(req.body.id) ? T.get(req.body.id) : null;
  try {
    const t = T.save(Number(req.body.id) || null, req.body, req.user.id);
    audit(req.user.id, old ? 'template.updated' : 'template.created', null, t.title, req.ip);
    flash(req, 'ok', `${t.title} er gemt.`);
    res.redirect(url(t));
  } catch (e) { flash(req, 'error', e.message); res.redirect(old ? url(old, `&edit=${old.id}`) : `/templates?tab=${T.tabOf(Object.hasOwn(T.TABS, req.body.kind || '') ? req.body.kind : '')}`); }
});
router.post('/templates/:id/toggle', EDIT, (req, res) => {
  const t = T.get(req.params.id);
  if (!t) return res.redirect('/templates');
  T.setActive(t.id, !t.active); audit(req.user.id, t.active ? 'template.hidden' : 'template.shown', null, t.title, req.ip);
  flash(req, 'ok', t.active ? `${t.title} er skjult på sagerne.` : `${t.title} vises igen på sagerne.`);
  res.redirect(url(t));
});
router.post('/templates/:id/delete', EDIT, (req, res) => {
  const t = T.get(req.params.id);
  if (!t) return res.redirect('/templates');
  T.remove(t.id); audit(req.user.id, 'template.deleted', null, t.title, req.ip); flash(req, 'ok', `${t.title} er slettet.`);
  res.redirect(`/templates?tab=${T.tabOf(t.kind)}`);
});

module.exports = router;
