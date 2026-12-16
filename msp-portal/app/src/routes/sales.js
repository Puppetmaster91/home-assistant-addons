const router = require('express').Router();
const { db, audit, getSettings } = require('../db');
const lib = require('../lib');
const { requireRole, flash } = require('../auth');

const SALES = ['director', 'sales'];
const quoteTotals = (lines) => ({
  once: lines.filter((l) => !l.recurring).reduce((a, l) => a + l.qty * l.unit_price, 0),
  monthly: lines.filter((l) => l.recurring).reduce((a, l) => a + l.qty * l.unit_price, 0),
});

router.get('/quotes', requireRole(...SALES), (req, res) => {
  const quotes = db.prepare('SELECT q.*, c.name cname, u.name uname FROM quotes q LEFT JOIN customers c ON c.id=q.customer_id LEFT JOIN users u ON u.id=q.created_by ORDER BY q.created_at DESC').all()
    .map((q) => ({ ...q, totals: quoteTotals(db.prepare('SELECT * FROM quote_lines WHERE quote_id=?').all(q.id)) }));
  res.render('quotes', { title: 'Tilbud', quotes, customers: db.prepare('SELECT id,name FROM customers ORDER BY name').all() });
});

router.post('/quotes', requireRole(...SALES), (req, res) => {
  const b = req.body;
  const id = db.prepare('INSERT INTO quotes(customer_id,prospect_name,title,package,valid_until,created_by) VALUES (?,?,?,?,?,?)')
    .run(b.customer_id || null, b.prospect_name || null, b.title || 'Tilbud', b.package || 'drift', b.valid_until || null, req.user.id).lastInsertRowid;
  // Forslag til abonnementslinje ud fra pakke
  if (b.package === 'drift') {
    const c = { package: 'drift', network_size: b.network_size || 'small', distance_km: Number(b.distance_km || 0) };
    db.prepare('INSERT INTO quote_lines(quote_id,description,qty,unit_price,recurring) VALUES (?,?,?,?,1)').run(id, `Drift, ${lib.SIZES[c.network_size].toLowerCase()} (pr. måned)`, 1, lib.driftPrice(c));
  }
  audit(req.user.id, 'quote.created', b.customer_id || null, `#${id}`, req.ip);
  res.redirect('/quotes/' + id);
});

router.get('/quotes/:id', requireRole(...SALES), (req, res) => {
  const q = db.prepare('SELECT q.*, c.name cname FROM quotes q LEFT JOIN customers c ON c.id=q.customer_id WHERE q.id=?').get(req.params.id);
  if (!q) return res.status(404).render('error', { title: 'Ikke fundet', message: 'Tilbuddet findes ikke.' });
  const lines = db.prepare('SELECT * FROM quote_lines WHERE quote_id=?').all(q.id);
  res.render('quote', { title: q.title, q, lines, totals: quoteTotals(lines), print: req.query.print === '1' });
});

router.post('/quotes/:id/lines', requireRole(...SALES), (req, res) => {
  const b = req.body;
  if (b.description) db.prepare('INSERT INTO quote_lines(quote_id,description,qty,unit_price,recurring) VALUES (?,?,?,?,?)')
    .run(req.params.id, b.description, Number(b.qty || 1), Number(b.unit_price || 0), b.recurring ? 1 : 0);
  res.redirect('/quotes/' + req.params.id);
});
router.post('/quotes/:id/lines/:line/delete', requireRole(...SALES), (req, res) => {
  db.prepare('DELETE FROM quote_lines WHERE id=? AND quote_id=?').run(req.params.line, req.params.id);
  res.redirect('/quotes/' + req.params.id);
});
router.post('/quotes/:id/status', requireRole(...SALES), (req, res) => {
  const q = db.prepare('SELECT * FROM quotes WHERE id=?').get(req.params.id);
  const status = ['draft', 'sent', 'accepted', 'rejected'].includes(req.body.status) ? req.body.status : q.status;
  db.prepare('UPDATE quotes SET status=? WHERE id=?').run(status, q.id);
  // Accepteret tilbud til en ny kunde → opret kunden
  if (status === 'accepted' && !q.customer_id && q.prospect_name) {
    const cid = db.prepare('INSERT INTO customers(name,package) VALUES (?,?)').run(q.prospect_name, q.package || 'drift').lastInsertRowid;
    require('../custcode').fill();
    db.prepare('UPDATE quotes SET customer_id=? WHERE id=?').run(cid, q.id);
    flash(req, 'ok', 'Tilbuddet er accepteret, og kunden er oprettet. Udfyld kundens oplysninger.');
    audit(req.user.id, 'quote.accepted', cid, `#${q.id}`, req.ip);
    return res.redirect(`/customers/${cid}/edit`);
  }
  audit(req.user.id, 'quote.status', q.customer_id, `#${q.id} → ${status}`, req.ip);
  res.redirect('/quotes/' + q.id);
});
router.post('/quotes/:id/delete', requireRole(...SALES), (req, res) => {
  db.prepare('DELETE FROM quotes WHERE id=?').run(req.params.id);
  res.redirect('/quotes');
});

module.exports = router;
