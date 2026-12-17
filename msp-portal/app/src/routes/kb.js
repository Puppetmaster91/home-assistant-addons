// Vidensbase: medarbejdere læser alt, direktør og support skriver. Kunder ser kundesynlige artikler.
const router = require('express').Router();
const { db, audit } = require('../db');
const KB = require('../kb');
const A = require('../attachments');
const { requireRole, is, flash } = require('../auth');

const READ = requireRole('director', 'support', 'sales');
const WRITE = requireRole('director', 'support');
const get = (id) => db.prepare('SELECT a.*, c.name cname, u.name uname FROM kb_articles a LEFT JOIN customers c ON c.id=a.customer_id LEFT JOIN users u ON u.id=a.updated_by WHERE a.id=?').get(id);
const custs = () => db.prepare('SELECT id, name, code FROM customers ORDER BY name').all();

router.get('/kb', READ, (req, res) => {
  const cid = Number(req.query.customer) || null;
  const items = KB.search({ q: req.query.q, customerId: cid, category: req.query.cat || null });
  res.render('kb', { title: 'Vidensbase', items, cats: KB.categories(), customers: custs(), cid, portal: false });
});
router.get('/kb/new', WRITE, (req, res) => {
  res.render('kb_edit', { files: [], title: 'Ny artikel', a: { visibility: 'internal', customer_id: Number(req.query.customer) || null, title: req.query.title || '' }, cats: KB.categories(), customers: custs() });
});
router.get('/kb/:id', READ, (req, res) => {
  const a = get(req.params.id); if (!a) return res.status(404).render('error', { title: 'Ikke fundet', message: 'Artiklen findes ikke.' });
  db.prepare('UPDATE kb_articles SET views=views+1 WHERE id=?').run(a.id);
  res.render('kb_article', { title: a.title, a, html: KB.render(a.body, a.id), files: KB.extraFiles(a), portal: false });
});
router.get('/kb/:id/edit', WRITE, (req, res) => {
  const a = get(req.params.id); if (!a) return res.redirect('/kb');
  res.render('kb_edit', { title: 'Ret artikel', a, files: A.forKb(a.id), cats: KB.categories(), customers: custs() });
});
function fields(b) {
  const cid = Number(b.customer_id) || null;
  return { title: String(b.title || '').trim().slice(0, 200), body: String(b.body || '').slice(0, 100000), category: String(b.category || '').trim().slice(0, 60) || null,
    tags: String(b.tags || '').trim().slice(0, 200) || null, customer_id: cid && db.prepare('SELECT id FROM customers WHERE id=?').get(cid) ? cid : null,
    visibility: KB.VIS[b.visibility] ? b.visibility : 'internal' };
}
router.post('/kb', WRITE, A.upload, (req, res) => {
  const f = fields(req.body);
  if (!f.title) { A.discard(req.files); flash(req, 'error', 'Giv artiklen en titel.'); return res.redirect('/kb/new'); }
  const id = db.prepare('INSERT INTO kb_articles(title,body,category,tags,customer_id,visibility,created_by,updated_by) VALUES (@title,@body,@category,@tags,@customer_id,@visibility,@u,@u)').run({ ...f, u: req.user.id }).lastInsertRowid;
  const nf = A.save(req.files, { kbId: id, userId: req.user.id }).length;
  // Fra en sag: skriv artiklen på sagen
  const tid = Number(req.body.ticket_id);
  if (tid && db.prepare('SELECT id FROM tickets WHERE id=?').get(tid)) db.prepare('INSERT INTO ticket_messages(ticket_id,user_id,body,internal) VALUES (?,?,?,1)').run(tid, req.user.id, `Vidensbase-artikel oprettet: ${f.title} (/kb/${id})`);
  audit(req.user.id, 'kb.created', f.customer_id, f.title, req.ip);
  if (nf) { flash(req, 'ok', 'Artiklen er gemt. Tryk "Indsæt i teksten" for at vise et billede i artiklen.'); return res.redirect(`/kb/${id}/edit#filer`); }
  flash(req, 'ok', 'Artiklen er gemt.');
  res.redirect('/kb/' + id);
});
router.post('/kb/:id', WRITE, A.upload, (req, res) => {
  const a = get(req.params.id); if (!a) { A.discard(req.files); return res.redirect('/kb'); }
  const f = fields(req.body);
  if (!f.title) { A.discard(req.files); flash(req, 'error', 'Giv artiklen en titel.'); return res.redirect(`/kb/${a.id}/edit`); }
  db.prepare("UPDATE kb_articles SET title=@title,body=@body,category=@category,tags=@tags,customer_id=@customer_id,visibility=@visibility,updated_by=@u,updated_at=datetime('now') WHERE id=@id").run({ ...f, u: req.user.id, id: a.id });
  const n = A.save(req.files, { kbId: a.id, userId: req.user.id }).length;
  audit(req.user.id, 'kb.updated', f.customer_id, f.title, req.ip);
  // Er der uploadet filer, bliver man på redigeringen, så de kan sættes ind i teksten
  if (n) { flash(req, 'ok', `Artiklen er gemt med ${n === 1 ? 'én ny fil' : n + ' nye filer'}. Tryk "Indsæt i teksten" for at vise et billede i artiklen.`); return res.redirect(`/kb/${a.id}/edit#filer`); }
  flash(req, 'ok', 'Artiklen er gemt.');
  res.redirect('/kb/' + a.id);
});
router.post('/kb/:id/delete', WRITE, (req, res) => {
  const a = get(req.params.id); if (!a) return res.redirect('/kb');
  db.prepare('DELETE FROM kb_articles WHERE id=?').run(a.id);
  A.removeKb(a.id);
  audit(req.user.id, 'kb.deleted', a.customer_id, a.title, req.ip);
  flash(req, 'ok', 'Artiklen er slettet.');
  res.redirect('/kb');
});

// Kundeportal
const CUST = (req, res, next) => (req.user?.role === 'customer' ? next() : res.redirect('/login?next=' + encodeURIComponent(req.originalUrl)));
router.get('/portal/kb', CUST, (req, res) => {
  res.render('kb', { title: 'Vejledninger', items: KB.search({ q: req.query.q, customerId: req.user.customer_id, portal: true }), cats: [], customers: [], cid: null, portal: true });
});
router.get('/portal/kb/:id', CUST, (req, res) => {
  const a = get(req.params.id);
  if (!a || a.visibility !== 'customer' || (a.customer_id && a.customer_id !== req.user.customer_id)) return res.status(404).render('error', { title: 'Ikke fundet', message: 'Vejledningen findes ikke.' });
  db.prepare('UPDATE kb_articles SET views=views+1 WHERE id=?').run(a.id);
  res.render('kb_article', { title: a.title, a, html: KB.render(a.body, a.id), files: KB.extraFiles(a), portal: true });
});

module.exports = router;
