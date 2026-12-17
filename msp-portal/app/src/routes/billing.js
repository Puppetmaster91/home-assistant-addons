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
  res.render('billing', { title: 'Fakturering', invoices, unbilled, dinero: billing.dineroConfigured(), book: billing.cfgBook(), drafts: db.prepare("SELECT COUNT(*) n FROM invoices WHERE status='draft' AND dinero_guid IS NULL").get().n, period: new Date().toISOString().slice(0, 7) });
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
  res.render('invoice', { title: `Faktura #${inv.id}`, inv, dinero: billing.dineroConfigured(), lines: db.prepare('SELECT * FROM invoice_lines WHERE invoice_id=?').all(inv.id), B: billing });
});
// Ret stykpris og rabat på en linje, så længe fakturaen er en kladde i portalen
router.post('/billing/:id/lines/:lid', requirePerm('billing'), (req, res) => {
  const back = '/billing/' + req.params.id;
  const inv = db.prepare("SELECT * FROM invoices WHERE id=? AND status='draft' AND dinero_guid IS NULL").get(req.params.id);
  const l = inv && db.prepare('SELECT * FROM invoice_lines WHERE id=? AND invoice_id=?').get(req.params.lid, inv.id);
  if (!l) { flash(req, 'error', 'Kun linjer på kladder, der ikke er sendt, kan rettes.'); return res.redirect(back); }
  const num = (v) => { const t = String(v ?? '').replace(/\s/g, ''); return Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t); };
  const price = req.body.unit_price === undefined || req.body.unit_price === '' ? l.unit_price : num(req.body.unit_price);
  const type = req.body.discount_type === 'kr' ? 'kr' : 'pct';
  const disc = req.body.discount === undefined || req.body.discount === '' ? 0 : num(req.body.discount);
  if (!Number.isFinite(price) || !Number.isFinite(disc) || disc < 0) { flash(req, 'error', 'Ugyldigt tal.'); return res.redirect(back); }
  if (type === 'pct' && disc > 100) { flash(req, 'error', 'Rabatten kan højst være 100 %.'); return res.redirect(back); }
  if (type === 'kr' && disc > Math.abs(l.qty * price) + 0.005) { flash(req, 'error', 'Rabatten kan ikke være større end linjens beløb.'); return res.redirect(back); }
  db.prepare('UPDATE invoice_lines SET unit_price=?, discount=?, discount_type=? WHERE id=?').run(price, disc, type, l.id);
  billing.recalc(inv.id);
  audit(req.user.id, 'billing.line', inv.customer_id, `#${inv.id}: ${l.description.slice(0, 80)}: stykpris ${price}, rabat ${disc}${type === 'kr' ? ' kr.' : ' %'}`, req.ip);
  flash(req, 'ok', 'Linjen er opdateret.');
  res.redirect(back);
});
router.post('/billing/:id/status', requirePerm('billing'), (req, res) => {
  if (['draft', 'exported', 'paid'].includes(req.body.status)) db.prepare('UPDATE invoices SET status=?, dinero_ref=COALESCE(?, dinero_ref) WHERE id=?').run(req.body.status, req.body.dinero_ref || null, req.params.id);
  res.redirect('/billing/' + req.params.id);
});
// Send kladder til Dinero (én eller alle)
async function push(req, ids) {
  let ok = 0; const errs = [];
  for (const id of ids) {
    try { const r = await billing.pushToDinero(id); ok++; audit(req.user.id, 'billing.dinero', null, `#${id}${r.booked != null ? ' bogført ' + r.booked : ''}`, req.ip); }
    catch (e) { errs.push(`#${id}: ${e.message}`); if (/login|sat op|for mange/.test(e.message)) break; }
  }
  flash(req, errs.length ? 'error' : 'ok', `${ok} ${ok === 1 ? 'faktura' : 'fakturaer'} sendt til Dinero${billing.cfgBook() ? ' og bogført' : ' som kladde'}.${errs.length ? ' Fejl: ' + errs.join(' · ') : ''}`);
}
router.post('/billing/dinero', requirePerm('billing'), async (req, res) => {
  await push(req, db.prepare("SELECT id FROM invoices WHERE status='draft' AND dinero_guid IS NULL ORDER BY id").all().map((r) => r.id));
  res.redirect('/billing');
});
router.post('/billing/:id/dinero', requirePerm('billing'), async (req, res) => {
  await push(req, [Number(req.params.id)]);
  res.redirect('/billing/' + req.params.id);
});
router.post('/billing/:id/delete', requirePerm('billing'), (req, res) => {
  const inv = db.prepare("SELECT * FROM invoices WHERE id=? AND status='draft' AND dinero_guid IS NULL").get(req.params.id);
  if (!inv) return res.redirect('/billing');
  // Abonnementer på kladden faktureres igen næste gang
  for (const l of db.prepare('SELECT renewal_id FROM invoice_lines WHERE invoice_id=? AND renewal_id IS NOT NULL').all(inv.id)) db.prepare('UPDATE renewals SET billed_to=NULL WHERE id=?').run(l.renewal_id);
  db.prepare('UPDATE time_entries SET invoice_id=NULL WHERE invoice_id=?').run(req.params.id);
  db.prepare('UPDATE materials SET invoice_id=NULL WHERE invoice_id=?').run(req.params.id);
  db.prepare("DELETE FROM invoices WHERE id=? AND status='draft'").run(req.params.id);
  res.redirect('/billing');
});

module.exports = router;
