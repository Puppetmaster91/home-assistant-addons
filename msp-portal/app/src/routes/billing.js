const router = require('express').Router();
const { db, audit } = require('../db');
const billing = require('../billing');
const { requireRole, requirePerm, is, flash } = require('../auth');

router.get('/billing', requirePerm('billing'), (req, res) => {
  const invoices = db.prepare('SELECT i.*, c.name cname FROM invoices i JOIN customers c ON c.id=i.customer_id ORDER BY i.period DESC, c.name').all();
  const unbilled = db.prepare(`SELECT c.id, c.name, c.package,
      (SELECT COALESCE(SUM(minutes),0) FROM time_entries t WHERE t.customer_id=c.id AND t.billable=1 AND t.invoice_id IS NULL) minutes,
      (SELECT COALESCE(SUM(qty*unit_price),0) FROM materials m WHERE m.customer_id=c.id AND m.invoice_id IS NULL) mat
    FROM customers c WHERE c.package != 'pilot'`).all().filter((r) => r.minutes || r.mat);
  res.render('billing', { title: 'Fakturering', invoices, unbilled, dinero: billing.dineroConfigured(), period: new Date().toISOString().slice(0, 7) });
});

router.post('/billing/generate', requirePerm('billing'), (req, res) => {
  const period = /^\d{4}-\d{2}$/.test(req.body.period) ? req.body.period : new Date().toISOString().slice(0, 7);
  const ids = billing.generate(period);
  audit(req.user.id, 'billing.generated', null, `${period}: ${ids.length} kladder`, req.ip);
  flash(req, 'ok', `${ids.length} fakturakladde(r) oprettet for ${period}.`);
  res.redirect('/billing');
});

router.get('/billing/export.csv', requirePerm('billing'), (req, res) => {
  const ids = req.query.period
    ? db.prepare('SELECT id FROM invoices WHERE period=?').all(req.query.period).map((r) => r.id)
    : db.prepare("SELECT id FROM invoices WHERE status='draft'").all().map((r) => r.id);
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="dinero-eksport-${req.query.period || 'kladder'}.csv"`);
  res.send(billing.toCsv(ids));
  if (req.query.mark === '1') for (const id of ids) db.prepare("UPDATE invoices SET status='exported' WHERE id=? AND status='draft'").run(id);
});

router.get('/billing/:id', requirePerm('billing'), (req, res) => {
  const inv = db.prepare('SELECT i.*, c.name cname, c.address, c.cvr, c.email FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.id=?').get(req.params.id);
  if (!inv) return res.status(404).end();
  res.render('invoice', { title: `Faktura #${inv.id}`, inv, lines: db.prepare('SELECT * FROM invoice_lines WHERE invoice_id=?').all(inv.id) });
});
router.post('/billing/:id/status', requirePerm('billing'), (req, res) => {
  if (['draft', 'exported', 'paid'].includes(req.body.status)) db.prepare('UPDATE invoices SET status=?, dinero_ref=COALESCE(?, dinero_ref) WHERE id=?').run(req.body.status, req.body.dinero_ref || null, req.params.id);
  res.redirect('/billing/' + req.params.id);
});
router.post('/billing/:id/delete', requirePerm('billing'), (req, res) => {
  db.prepare('UPDATE time_entries SET invoice_id=NULL WHERE invoice_id=?').run(req.params.id);
  db.prepare('UPDATE materials SET invoice_id=NULL WHERE invoice_id=?').run(req.params.id);
  db.prepare("DELETE FROM invoices WHERE id=? AND status='draft'").run(req.params.id);
  res.redirect('/billing');
});

module.exports = router;
