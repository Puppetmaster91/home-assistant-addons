const router = require('express').Router();
const { db, audit } = require('../db');
const billing = require('../billing');
const { requireRole, requirePerm, is, flash } = require('../auth');

const SUBS = require('../subscriptions');
// Månedsrapport til kunder, der vil have den sammen med fakturaen (sendes i baggrunden, når fakturaen er sendt)
const withReport = (ids) => { for (const id of ids) require('../report').sendWithInvoice(id).catch((e) => console.error('Rapport med faktura:', e.message)); };
const isPeriod = (p) => /^\d{4}-\d{2}$/.test(p || '');
router.get('/billing', requirePerm('billing'), (req, res) => {
  const period = isPeriod(req.query.p) ? req.query.p : new Date().toISOString().slice(0, 7);
  const invoices = db.prepare('SELECT i.*, c.name cname FROM invoices i JOIN customers c ON c.id=i.customer_id ORDER BY i.period DESC, c.name').all();
  // Fakturakørslen for den valgte måned
  const run = invoices.filter((i) => i.period === period);
  const sum = (st) => run.filter((i) => st.includes(i.status)).reduce((a, i) => a + i.total, 0);
  const runStats = { drafts: run.filter((i) => i.status === 'draft').length, approved: run.filter((i) => i.status === 'approved' && !i.dinero_guid).length,
    total: sum(['draft', 'approved', 'exported', 'paid']), open: sum(['draft']), locked: sum(['approved', 'exported', 'paid']) };
  const subs = SUBS.all();
  const cards = require('../hourcards').overview();
  const overdue = invoices.filter((i) => i.status !== 'paid' && /overdue/i.test(i.dinero_status || ''));
  const unbilled = db.prepare(`SELECT c.id, c.name, c.package,
      (SELECT COALESCE(SUM(minutes),0) FROM time_entries t WHERE t.customer_id=c.id AND t.billable=1 AND t.invoice_id IS NULL) minutes,
      (SELECT COALESCE(SUM(qty*unit_price),0) FROM materials m WHERE m.customer_id=c.id AND m.invoice_id IS NULL) mat
    FROM customers c WHERE c.package NOT IN ${require('../lib').PKG.FREE_SQL}`).all().filter((r) => r.minutes || r.mat);
  res.render('billing', { title: 'Fakturering', invoices, unbilled, run, runStats, subs, cards, overdue, B: billing, S: SUBS, dinero: billing.dineroConfigured(), book: billing.cfgBook(),
    toSend: db.prepare("SELECT COUNT(*) n FROM invoices WHERE status='approved' AND dinero_guid IS NULL").get().n, period });
});

router.post('/billing/generate', requirePerm('billing'), (req, res) => {
  const period = isPeriod(req.body.period) ? req.body.period : new Date().toISOString().slice(0, 7);
  const ids = billing.generate(period);
  audit(req.user.id, 'billing.generated', null, `${period}: ${ids.length} kladder`, req.ip);
  flash(req, 'ok', ids.length ? `${ids.length} fakturakladde(r) oprettet eller opdateret for ${period}.` : `Intet nyt at fakturere for ${period}.`);
  res.redirect('/billing?p=' + period);
});
// Godkend alle kladder i en periode: de låses og kan sendes til Dinero
router.post('/billing/approve', requirePerm('billing'), (req, res) => {
  const period = isPeriod(req.body.period) ? req.body.period : null;
  const r = period ? db.prepare("UPDATE invoices SET status='approved', approved_at=datetime('now'), approved_by=? WHERE period=? AND status='draft' AND dinero_guid IS NULL").run(req.user.id, period) : { changes: 0 };
  audit(req.user.id, 'billing.approved', null, `${period}: ${r.changes} fakturaer`, req.ip);
  flash(req, 'ok', `${r.changes} ${r.changes === 1 ? 'faktura' : 'fakturaer'} godkendt og låst for ${period}.`);
  res.redirect('/billing?p=' + (period || ''));
});
router.post('/billing/sync', requirePerm('billing'), async (req, res) => {
  try { const r = await billing.syncDinero(); flash(req, 'ok', `Status hentet fra Dinero for ${r.checked} ${r.checked === 1 ? 'faktura' : 'fakturaer'}; ${r.paid} er betalt.`); }
  catch (e) { flash(req, 'error', e.message); }
  res.redirect('/billing' + (isPeriod(req.body.period) ? '?p=' + req.body.period : ''));
});

router.get('/billing/export.csv', requirePerm('billing'), (req, res) => {
  const ids = req.query.period
    ? db.prepare('SELECT id FROM invoices WHERE period=?').all(req.query.period).map((r) => r.id)
    : db.prepare("SELECT id FROM invoices WHERE status='approved' AND dinero_guid IS NULL").all().map((r) => r.id);
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="dinero-eksport-${req.query.period || 'godkendte'}.csv"`);
  res.send(billing.toCsv(ids));
  if (req.query.mark === '1') { for (const id of ids) db.prepare("UPDATE invoices SET status='exported' WHERE id=? AND status='approved'").run(id); withReport(ids); }
});

router.get('/billing/:id', requirePerm('billing'), (req, res) => {
  const inv = db.prepare('SELECT i.*, c.name cname, c.address, c.cvr, c.email FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.id=?').get(req.params.id);
  if (!inv) return res.status(404).end();
  inv.approver = inv.approved_by ? db.prepare('SELECT name FROM users WHERE id=?').get(inv.approved_by)?.name : null;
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
const num = (v) => { const t = String(v ?? '').replace(/\s/g, ''); return Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t); };
// Tilføj en linje på en kladde (fx engangsydelse eller kørsel)
router.post('/billing/:id/lines', requirePerm('billing'), (req, res) => {
  const back = '/billing/' + req.params.id;
  const inv = db.prepare("SELECT * FROM invoices WHERE id=? AND status='draft' AND dinero_guid IS NULL").get(req.params.id);
  const d = String(req.body.description || '').trim().slice(0, 250), q = num(req.body.qty || 1), p = num(req.body.unit_price);
  if (!inv) { flash(req, 'error', 'Linjer kan kun tilføjes på kladder.'); return res.redirect(back); }
  if (!d || !Number.isFinite(q) || !Number.isFinite(p)) { flash(req, 'error', 'Udfyld beskrivelse, antal og stykpris.'); return res.redirect(back); }
  db.prepare('INSERT INTO invoice_lines(invoice_id,description,qty,unit,unit_price) VALUES (?,?,?,?,?)').run(inv.id, d, q, ['stk.', 'timer', 'mdr.', 'km'].includes(req.body.unit) ? req.body.unit : 'stk.', p);
  billing.recalc(inv.id);
  audit(req.user.id, 'billing.line', inv.customer_id, `#${inv.id}: ny linje ${d.slice(0, 80)}`, req.ip);
  res.redirect(back);
});
// Godkend (lås) eller genåbn en faktura. Genåbning kun, hvis den ikke er sendt til Dinero.
router.post('/billing/:id/approve', requirePerm('billing'), (req, res) => {
  const r = db.prepare("UPDATE invoices SET status='approved', approved_at=datetime('now'), approved_by=? WHERE id=? AND status='draft' AND dinero_guid IS NULL").run(req.user.id, req.params.id);
  if (r.changes) audit(req.user.id, 'billing.approved', null, `#${req.params.id}`, req.ip);
  flash(req, r.changes ? 'ok' : 'error', r.changes ? 'Fakturaen er godkendt og låst.' : 'Kun kladder kan godkendes.');
  res.redirect('/billing/' + req.params.id);
});
router.post('/billing/:id/reopen', requirePerm('billing'), (req, res) => {
  const r = db.prepare("UPDATE invoices SET status='draft', approved_at=NULL, approved_by=NULL WHERE id=? AND status IN ('approved','exported') AND dinero_guid IS NULL").run(req.params.id);
  if (r.changes) audit(req.user.id, 'billing.reopened', null, `#${req.params.id}`, req.ip);
  flash(req, r.changes ? 'ok' : 'error', r.changes ? 'Fakturaen er åbnet igen som kladde.' : 'En faktura, der er sendt til Dinero, kan ikke åbnes igen. Kreditér den i Dinero.');
  res.redirect('/billing/' + req.params.id);
});
// Manuel status: kun sendt/betalt for låste fakturaer (kladde og godkendt styres af knapperne ovenfor)
router.post('/billing/:id/status', requirePerm('billing'), (req, res) => {
  const st = ['exported', 'paid'].includes(req.body.status) ? req.body.status : null;
  db.prepare("UPDATE invoices SET status=COALESCE(?, status), dinero_ref=COALESCE(?, dinero_ref) WHERE id=? AND status IN ('approved','exported','paid')").run(st, req.body.dinero_ref || null, req.params.id);
  withReport([Number(req.params.id)]);
  res.redirect('/billing/' + req.params.id);
});
// Send kladder til Dinero (én eller alle)
async function push(req, ids) {
  let ok = 0; const errs = [];
  for (const id of ids) {
    try { const r = await billing.pushToDinero(id); ok++; withReport([id]); audit(req.user.id, 'billing.dinero', null, `#${id}${r.booked != null ? ' bogført ' + r.booked : ''}`, req.ip); }
    catch (e) { errs.push(`#${id}: ${e.message}`); if (/login|sat op|for mange/.test(e.message)) break; }
  }
  flash(req, errs.length ? 'error' : 'ok', `${ok} ${ok === 1 ? 'faktura' : 'fakturaer'} sendt til Dinero${billing.cfgBook() ? ' og bogført' : ' som kladde'}.${errs.length ? ' Fejl: ' + errs.join(' · ') : ''}`);
}
router.post('/billing/dinero', requirePerm('billing'), async (req, res) => {
  const period = isPeriod(req.body.period) ? req.body.period : null;
  await push(req, (period ? db.prepare("SELECT id FROM invoices WHERE status='approved' AND dinero_guid IS NULL AND period=? ORDER BY id").all(period)
    : db.prepare("SELECT id FROM invoices WHERE status='approved' AND dinero_guid IS NULL ORDER BY id").all()).map((r) => r.id));
  res.redirect('/billing' + (period ? '?p=' + period : ''));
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
  require('../hourcards').release(inv.id);
  db.prepare('UPDATE materials SET invoice_id=NULL WHERE invoice_id=?').run(req.params.id);
  db.prepare("DELETE FROM invoices WHERE id=? AND status='draft'").run(req.params.id);
  res.redirect('/billing?p=' + inv.period);
});

// ---------- Faste abonnementer pr. kunde ----------
const subsBack = (id) => `/customers/${id}?tab=subs`;
router.post('/customers/:id/subscriptions', requirePerm('billing'), (req, res) => {
  const c = db.prepare('SELECT id FROM customers WHERE id=?').get(req.params.id);
  if (!c) return res.status(404).end();
  try { const id = SUBS.create(c.id, req.body); audit(req.user.id, 'subscription.created', c.id, `#${id} ${req.body.name}`, req.ip); flash(req, 'ok', 'Abonnementet er oprettet.'); }
  catch (e) { flash(req, 'error', e.message); }
  res.redirect(subsBack(c.id));
});
router.post('/subscriptions/:id', requirePerm('billing'), (req, res) => {
  const s = db.prepare('SELECT * FROM subscriptions WHERE id=?').get(req.params.id);
  if (!s) return res.status(404).end();
  try { SUBS.update(s.id, req.body); audit(req.user.id, 'subscription.updated', s.customer_id, `#${s.id} ${req.body.name}`, req.ip); flash(req, 'ok', 'Abonnementet er gemt.'); }
  catch (e) { flash(req, 'error', e.message); }
  res.redirect(subsBack(s.customer_id));
});
router.post('/subscriptions/:id/delete', requirePerm('billing'), (req, res) => {
  const s = db.prepare('SELECT * FROM subscriptions WHERE id=?').get(req.params.id);
  if (!s) return res.status(404).end();
  db.prepare('DELETE FROM subscriptions WHERE id=?').run(s.id);
  audit(req.user.id, 'subscription.deleted', s.customer_id, `#${s.id} ${s.name}`, req.ip);
  flash(req, 'ok', 'Abonnementet er slettet. Fakturaer, det allerede står på, er uændrede.');
  res.redirect(subsBack(s.customer_id));
});

// ---------- Klippekort ----------
router.post('/customers/:id/hourcards', requirePerm('billing'), (req, res) => {
  const c = db.prepare('SELECT id FROM customers WHERE id=?').get(req.params.id);
  if (!c) return res.status(404).end();
  try { const id = require('../hourcards').create(c.id, req.body, req.user.id); audit(req.user.id, 'hourcard.created', c.id, `#${id} ${req.body.hours} t, ${req.body.price} kr.`, req.ip); flash(req, 'ok', 'Klippekortet er oprettet og kommer med på næste faktura.'); }
  catch (e) { flash(req, 'error', e.message); }
  res.redirect(subsBack(c.id));
});
// Kun kort, der hverken er faktureret eller brugt, kan slettes
router.post('/hourcards/:id/delete', requirePerm('billing'), (req, res) => {
  const h = db.prepare('SELECT * FROM hour_cards WHERE id=?').get(req.params.id);
  if (!h) return res.status(404).end();
  if (h.invoice_id || require('../hourcards').usedMin(h.id)) flash(req, 'error', 'Klippekortet er faktureret eller brugt og kan ikke slettes.');
  else { db.prepare('DELETE FROM hour_cards WHERE id=?').run(h.id); audit(req.user.id, 'hourcard.deleted', h.customer_id, `#${h.id} ${h.name}`, req.ip); flash(req, 'ok', 'Klippekortet er slettet.'); }
  res.redirect(subsBack(h.customer_id));
});

module.exports = router;
