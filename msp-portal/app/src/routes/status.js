// Statusbeskeder (personale), statusside i portalen og offentlig statusside via hemmeligt link
const router = require('express').Router();
const { db, audit } = require('../db');
const S = require('../status');
const { requireRole, flash } = require('../auth');

const STAFF = requireRole('director', 'support');

router.get('/status-posts', STAFF, (req, res) => {
  res.render('status_admin', { title: 'Statusbeskeder', open: S.all({ open: true }), closed: S.all({ open: false }).slice(0, 20),
    customers: db.prepare('SELECT id, name, code, email FROM customers ORDER BY name').all(), S });
});
router.post('/status-posts', STAFF, async (req, res) => {
  const b = req.body, title = String(b.title || '').trim().slice(0, 150);
  const ids = [].concat(b.customers || []).map(Number).filter(Boolean), every = b.all_customers === '1';
  if (!title || (!every && !ids.length)) { flash(req, 'error', 'Skriv en overskrift og vælg mindst én kunde (eller alle).'); return res.redirect('/status-posts'); }
  const level = S.LEVELS[b.level] ? b.level : 'minor';
  let state = S.STATES[b.state] && b.state !== 'resolved' ? b.state : 'investigating';
  if (level === 'info' && state === 'investigating') state = 'update'; // en ren information skal ikke stå som "Undersøger"
  const id = db.prepare('INSERT INTO status_posts(title,level,all_customers,created_by) VALUES (?,?,?,?)').run(title, level, every ? 1 : 0, req.user.id).lastInsertRowid;
  if (!every) { const ins = db.prepare('INSERT OR IGNORE INTO status_post_customers(post_id,customer_id) VALUES (?,?)'); for (const c of ids) ins.run(id, c); }
  const uid = db.prepare('INSERT INTO status_updates(post_id,state,body,created_by) VALUES (?,?,?,?)').run(id, state, String(b.body || '').slice(0, 4000) || null, req.user.id).lastInsertRowid;
  audit(req.user.id, 'status.created', every ? null : ids[0], title, req.ip);
  let n = 0; if (b.mail) n = await S.mailUpdate(db.prepare('SELECT * FROM status_posts WHERE id=?').get(id), db.prepare('SELECT * FROM status_updates WHERE id=?').get(uid));
  flash(req, 'ok', `Statusbeskeden er oprettet${n ? ` og sendt til ${n} ${n === 1 ? 'kunde' : 'kunder'}` : ''}.`);
  res.redirect('/status-posts');
});
router.post('/status-posts/:id/update', STAFF, async (req, res) => {
  const p = db.prepare('SELECT * FROM status_posts WHERE id=?').get(req.params.id);
  if (!p) return res.redirect('/status-posts');
  const state = S.STATES[req.body.state] ? req.body.state : 'update', body = String(req.body.body || '').slice(0, 4000) || null;
  const uid = db.prepare('INSERT INTO status_updates(post_id,state,body,created_by) VALUES (?,?,?,?)').run(p.id, state, body, req.user.id).lastInsertRowid;
  if (state === 'resolved') db.prepare("UPDATE status_posts SET resolved_at=datetime('now') WHERE id=?").run(p.id);
  else if (p.resolved_at) db.prepare('UPDATE status_posts SET resolved_at=NULL WHERE id=?').run(p.id);
  if (S.LEVELS[req.body.level]) db.prepare('UPDATE status_posts SET level=? WHERE id=?').run(req.body.level, p.id);
  audit(req.user.id, 'status.updated', null, `${p.title}: ${S.STATES[state]}`, req.ip);
  let n = 0; if (req.body.mail) n = await S.mailUpdate(p, db.prepare('SELECT * FROM status_updates WHERE id=?').get(uid));
  flash(req, 'ok', `${state === 'resolved' ? 'Beskeden er markeret som løst' : 'Opdateringen er tilføjet'}${n ? ` og sendt til ${n} ${n === 1 ? 'kunde' : 'kunder'}` : ''}.`);
  res.redirect('/status-posts');
});
router.post('/status-posts/:id/delete', requireRole('director'), (req, res) => {
  const p = db.prepare('SELECT * FROM status_posts WHERE id=?').get(req.params.id);
  if (p) { db.prepare('DELETE FROM status_posts WHERE id=?').run(p.id); audit(req.user.id, 'status.deleted', null, p.title, req.ip); flash(req, 'ok', 'Statusbeskeden er slettet.'); }
  res.redirect('/status-posts');
});

// Delt link til kundens statusside
router.post('/customers/:id/status-link', STAFF, (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
  if (!c) return res.redirect('/customers');
  const t = req.body.off ? null : S.token();
  db.prepare('UPDATE customers SET status_token=? WHERE id=?').run(t, c.id);
  audit(req.user.id, t ? 'status.link' : 'status.link_off', c.id, null, req.ip);
  flash(req, 'ok', t ? 'Der er lavet et nyt link til statussiden. Et tidligere link virker ikke længere.' : 'Linket til statussiden er slået fra.');
  res.redirect(`/customers/${c.id}#status-link`);
});

router.get('/portal/status', requireRole('customer'), (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.user.customer_id);
  res.render('status_page', { title: 'Status', ...S.page(c), S, pub: false });
});
router.get('/status/:token', (req, res) => {
  const c = S.byToken(req.params.token);
  if (!c) return res.status(404).render('error', { title: 'Ikke fundet', message: 'Statussiden findes ikke, eller linket er udløbet.' });
  res.set('X-Robots-Tag', 'noindex').render('status_page', { title: `Status · ${c.name}`, ...S.page(c), S, pub: true });
});

module.exports = router;
