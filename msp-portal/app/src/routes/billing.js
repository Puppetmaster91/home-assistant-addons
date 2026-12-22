const router = require('express').Router();
const DOCS = require('../docdesign');
const { db, audit, setSetting } = require('../db');
const billing = require('../billing');
const { requireRole, requirePerm, is, flash } = require('../auth');

const SUBS = require('../subscriptions');
const DI = require('../dineroimport');
const E = require('../economy');
// Månedsrapport til kunder, der vil have den sammen med fakturaen (sendes i baggrunden, når fakturaen er sendt)
const withReport = (ids) => { for (const id of ids) if (!db.prepare('SELECT source FROM invoices WHERE id=?').get(id)?.source) require('../report').sendWithInvoice(id).catch((e) => console.error('Rapport med faktura:', e.message)); };
const num = (v) => { const t = String(v ?? '').replace(/\s/g, ''); return Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t); };
const isPeriod = (p) => /^\d{4}-\d{2}$/.test(p || '');
router.get('/billing', requirePerm('billing'), (req, res) => {
  const period = isPeriod(req.query.p) ? req.query.p : new Date().toISOString().slice(0, 7);
  const invoices = db.prepare('SELECT i.*, c.name cname FROM invoices i JOIN customers c ON c.id=i.customer_id ORDER BY i.period DESC, c.name').all();
  // Fakturakørslen for den valgte måned
  const run = invoices.filter((i) => i.period === period && !i.source);
  const sum = (st) => run.filter((i) => st.includes(i.status)).reduce((a, i) => a + i.total, 0);
  const runStats = { drafts: run.filter((i) => i.status === 'draft').length, approved: run.filter((i) => i.status === 'approved' && !i.dinero_guid).length,
    total: sum(['draft', 'approved', 'exported', 'paid']), open: sum(['draft']), locked: sum(['approved', 'exported', 'paid']) };
  const subs = SUBS.all();
  const cards = require('../hourcards').overview();
  const overdue = E.overdue(), unbilled = E.unbilled();
  res.render('billing', { title: 'Fakturering', invoices, unbilled, run, runStats, subs, cards, overdue, E, B: billing, S: SUBS, dinero: billing.configured(), system: billing.system(), waiting: DI.waiting(), book: billing.cfgBook(),
    toSend: db.prepare("SELECT COUNT(*) n FROM invoices WHERE status='approved' AND dinero_guid IS NULL").get().n, period });
});

router.post('/billing/generate', requirePerm('billing'), (req, res) => {
  const period = isPeriod(req.body.period) ? req.body.period : new Date().toISOString().slice(0, 7);
  const ids = billing.generate(period);
  audit(req.user.id, 'billing.generated', null, `${period}: ${ids.length} kladder`, req.ip);
  const held = ids.held.length ? ` ${ids.held.length === 1 ? '1 kunde er udskudt' : `${ids.held.length} kunder er udskudt`} til senere.` : '';
  flash(req, 'ok', (ids.length ? `${ids.length} fakturakladde(r) oprettet eller opdateret for ${period}.` : `Intet nyt at fakturere for ${period}.`) + held + (ids.merged ? ` ${ids.merged === 1 ? '1 ældre kladde er' : `${ids.merged} ældre kladder er`} lagt med ind.` : ''));
  res.redirect('/billing?p=' + period);
});
// Udskyd det, en kunde skylder, til der er mere at fakturere, eller fakturér det nu
router.post('/billing/customers/:id/defer', requirePerm('billing'), (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
  if (!c) return res.status(404).end();
  if (billing.defer(c.id)) audit(req.user.id, 'billing.deferred', c.id, null, req.ip);
  flash(req, 'ok', 'Udskudt. Det kommer med, når kunden skal have en større faktura.');
  res.redirect(req.body.from === 'customer' ? `/customers/${c.id}?tab=billing` : '/billing#unbilled');
});
router.post('/billing/customers/:id/invoice', requirePerm('billing'), (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
  if (!c) return res.status(404).end();
  const period = E.today().slice(0, 7), [id] = billing.generate(period, { customerId: c.id, force: true });
  if (!id) { flash(req, 'error', 'Der er intet at fakturere til kunden.'); return res.redirect(req.body.from === 'customer' ? `/customers/${c.id}?tab=billing` : '/billing#unbilled'); }
  audit(req.user.id, 'billing.generated', c.id, `${period}: #${id}`, req.ip);
  flash(req, 'ok', 'Kladden er klar. Se den igennem, og godkend den.');
  res.redirect('/billing/' + id);
});
router.post('/billing/:id/defer', requirePerm('billing'), (req, res) => {
  const inv = db.prepare('SELECT * FROM invoices WHERE id=?').get(req.params.id);
  if (!inv || !billing.canDefer(inv, db.prepare('SELECT * FROM invoice_lines WHERE invoice_id=?').all(inv.id))) { flash(req, 'error', 'Kun kladder med tid, materialer og kørsel kan udskydes.'); return res.redirect(inv ? '/billing/' + inv.id : '/billing'); }
  db.transaction(() => { billing.discard(inv); billing.defer(inv.customer_id); })();
  audit(req.user.id, 'billing.deferred', inv.customer_id, `#${inv.id}, ${inv.total} kr.`, req.ip);
  flash(req, 'ok', 'Udskudt. Det kommer med, når kunden skal have en større faktura.');
  res.redirect('/billing?p=' + inv.period + '#unbilled');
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
  try { const r = await billing.refresh(); flash(req, r.errors.length ? 'error' : 'ok', `Status hentet fra ${billing.system()} for ${r.checked} ${r.checked === 1 ? 'faktura' : 'fakturaer'}; ${r.paid} er betalt.${r.pulled.added ? ` ${r.pulled.added} nye fakturaer hentet ind.` : ''}${r.pulled.waiting ? ` ${r.pulled.waiting} mangler en kunde.` : ''}${r.adopted ? ` ${r.adopted === 1 ? '1 faktura er' : `${r.adopted} fakturaer er`} opdateret med rettelser fra Numina.` : ''}${r.errors.length ? ' Fejl: ' + r.errors.slice(0, 5).join(' · ') : ''}`); }
  catch (e) { flash(req, 'error', e.message); }
  res.redirect('/billing' + (isPeriod(req.body.period) ? '?p=' + req.body.period : ''));
});

router.get('/billing/export.csv', requirePerm('billing'), (req, res) => {
  const ids = req.query.period
    ? db.prepare('SELECT id FROM invoices WHERE period=? AND source IS NULL').all(req.query.period).map((r) => r.id)
    : db.prepare("SELECT id FROM invoices WHERE status='approved' AND dinero_guid IS NULL").all().map((r) => r.id);
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="dinero-eksport-${req.query.period || 'godkendte'}.csv"`);
  res.send(billing.toCsv(ids));
  if (req.query.mark === '1') { for (const id of ids) db.prepare("UPDATE invoices SET status='exported' WHERE id=? AND status='approved'").run(id); withReport(ids); }
});

// ---------- Gamle fakturaer fra Dinero (CSV) ----------
const csvUpload = require('multer')({ storage: require('multer').memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 20 } }).array('files', 20);
router.get('/billing/import', requirePerm('billing'), (req, res) => {
  const diag = req.session.importDiag; delete req.session.importDiag;
  res.render('billing_import', { diag, title: 'Gamle fakturaer fra Dinero', rows: DI.pending(), n: DI.counts(), customers: db.prepare('SELECT id, name FROM customers ORDER BY name').all() });
});
router.post('/billing/import', requirePerm('billing'), (req, res) => csvUpload(req, res, (e) => {
  const files = req.files || [], t = { added: 0, known: 0, other: 0, bad: 0 }, errs = [], diag = [];
  if (e || !files.length) { flash(req, 'error', e ? 'Filerne kunne ikke læses. Højst 20 filer på 10 MB ad gangen.' : 'Vælg en fil.'); return res.redirect('/billing/import'); }
  for (const f of files) try { const r = DI.stage(f.buffer); if (r.diag) diag.push(r.diag); for (const k in t) t[k] += r[k]; } catch (x) { errs.push(x.message); }
  audit(req.user.id, 'billing.import_read', null, `${files.length} filer, ${t.added} nye fakturaer`, req.ip);
  const msg = [`${t.added} nye fakturaer fundet.`, t.known && `${t.known} var der i forvejen.`, t.other && `${t.other} købsbilag med omsætning og er sprunget over.`, t.bad && `${t.bad} linjer kunne ikke læses.`, errs.length && [...new Set(errs)].join(' ')].filter(Boolean).join(' ');
  req.session.importDiag = !t.added && !t.known && diag.length ? diag[0] : null;
  flash(req, errs.length || diag.length ? 'error' : 'ok', msg);
  res.redirect('/billing/import');
}));
router.post('/billing/import/save', requirePerm('billing'), (req, res) => {
  const r = DI.commit(req.body);
  if (r.done) audit(req.user.id, 'billing.imported', null, `${r.done} fakturaer`, req.ip);
  flash(req, r.dup ? 'error' : 'ok', `${r.done} ${r.done === 1 ? 'faktura' : 'fakturaer'} importeret.${r.dup ? ` ${r.dup} findes måske allerede i portalen. Se dem igennem nedenfor.` : ''}`);
  res.redirect('/billing/import');
});
router.post('/billing/import/clear', requirePerm('billing'), (req, res) => {
  DI.clear(); audit(req.user.id, 'billing.import_cleared', null, null, req.ip); flash(req, 'ok', 'Listen er tømt.'); res.redirect('/billing/import');
});
router.post('/billing/:id/import-undo', requirePerm('billing'), (req, res) => {
  const inv = db.prepare("SELECT * FROM invoices WHERE id=? AND source IN ('dinero','numina')").get(req.params.id);
  if (!inv) return res.status(404).end();
  DI.undo(inv.id); audit(req.user.id, 'billing.import_undone', inv.customer_id, `${billing.systemOf(inv)} ${inv.dinero_ref}, ${inv.total} kr.`, req.ip);
  flash(req, 'ok', 'Importen er fortrudt. Fakturaen er tilbage på listen, så du kan vælge en anden kunde.'); res.redirect('/billing/import');
});

// ---------- Fortjeneste pr. kunde ----------
router.get('/billing/profit', requirePerm('billing'), (req, res) => {
  const months = [3, 6, 12].includes(Number(req.query.m)) ? Number(req.query.m) : 12;
  res.render('profit', { title: 'Fortjeneste pr. kunde', ...E.profit(months) });
});
router.post('/billing/profit/cost', requirePerm('billing'), (req, res) => {
  const raw = String(req.body.cost_rate || '').trim(), n = num(raw);
  if (raw && (!Number.isFinite(n) || n < 0)) flash(req, 'error', 'Ugyldigt tal.');
  else { setSetting('cost_rate', raw && n ? n : ''); audit(req.user.id, 'billing.cost_rate', null, raw || 'fjernet', req.ip); flash(req, 'ok', 'Kostprisen er gemt.'); }
  res.redirect('/billing/profit');
});

// ---------- Rykkere på forfaldne fakturaer ----------
router.get('/billing/:id/reminder', requirePerm('billing'), (req, res) => {
  const inv = E.overdue(Number(req.params.id))[0];
  if (!inv) { flash(req, 'error', 'Fakturaen er ikke forfalden.'); return res.redirect('/billing'); }
  const level = E.LEVELS[req.query.level] ? Number(req.query.level) : inv.next;
  res.render('reminder', { title: `Rykker for faktura #${inv.id}`, inv, level, E, txt: E.reminderText(inv, level) });
});
router.post('/billing/:id/reminder', requirePerm('billing'), async (req, res) => {
  const id = Number(req.params.id), b = req.body, back = `/billing/${id}/reminder`, level = E.LEVELS[b.level] ? Number(b.level) : 1;
  let inv = E.overdue(id)[0];
  if (!inv) { flash(req, 'error', 'Fakturaen er ikke forfalden.'); return res.redirect('/billing'); }
  let to = null;
  if (b.via === 'mail') {
    to = String(b.to || '').trim();
    const subject = String(b.subject || '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200), text = String(b.body || '').trim().slice(0, 10000);
    if (!/^[^@\s,;]+@[^@\s,;]+\.[^@\s,;]+$/.test(to) || !subject || !text) { flash(req, 'error', 'Udfyld modtager, emne og tekst.'); return res.redirect(back); }
    // Er den betalt siden sidste synk, skal kunden ikke rykkes
    if (billing.canSync(inv)) {
      const sys = billing.systemOf(inv);
      try { await billing.syncInvoice(inv); } catch (e) { flash(req, 'error', `Rykkeren er ikke sendt, fordi betalingen ikke kunne tjekkes i ${billing.systemOf(inv)}: ${e.message}`); return res.redirect(back); }
      inv = E.overdue(id)[0];
      if (!inv) { flash(req, 'ok', `Rykkeren er ikke sendt: fakturaen er ikke længere forfalden i ${sys}.`); return res.redirect('/billing/' + id); }
    }
    if (!(await require('../mail').send({ to, subject, text }))) { flash(req, 'error', 'Mailen kunne ikke sendes. Se E-mail under Indstillinger.'); return res.redirect(back); }
  }
  E.logReminder(id, level, to ? 'mail' : 'manual', to, req.user.id);
  audit(req.user.id, 'billing.reminder', inv.customer_id, `#${id}: ${E.LEVELS[level]}${to ? ' til ' + to : ' (sendt uden for portalen)'}`, req.ip);
  flash(req, 'ok', to ? 'Rykkeren er sendt.' : 'Rykkeren er noteret som sendt.');
  res.redirect('/billing/' + id);
});

router.get('/billing/:id/pdf', requirePerm('billing'), async (req, res) => {
  const inv = db.prepare('SELECT * FROM invoices WHERE id=?').get(req.params.id);
  if (!inv) return res.status(404).end();
  DOCS.send(res, await DOCS.invoicePdf(inv), `faktura-${inv.id}.pdf`);
});
router.get('/billing/:id', requirePerm('billing'), (req, res) => {
  const inv = db.prepare('SELECT i.*, c.name cname, c.address, c.cvr, c.email, c.private_no, c.person FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.id=?').get(req.params.id);
  if (!inv) return res.status(404).end();
  inv.approver = inv.approved_by ? db.prepare('SELECT name FROM users WHERE id=?').get(inv.approved_by)?.name : null;
  const lines = db.prepare('SELECT * FROM invoice_lines WHERE invoice_id=?').all(inv.id);
  res.render('invoice', { title: `Faktura #${inv.id}`, inv, rem: E.reminders(inv.id), isOverdue: E.overdue(inv.id).length > 0, E, dinero: billing.configured(), system: billing.systemOf(inv), lines, canDefer: billing.canDefer(inv, lines), B: billing });
});
// Ret stykpris og rabat på en linje, så længe fakturaen er en kladde i portalen
router.post('/billing/:id/lines/:lid', requirePerm('billing'), (req, res) => {
  const back = '/billing/' + req.params.id;
  const inv = db.prepare("SELECT * FROM invoices WHERE id=? AND status='draft' AND dinero_guid IS NULL").get(req.params.id);
  const l = inv && db.prepare('SELECT * FROM invoice_lines WHERE id=? AND invoice_id=?').get(req.params.lid, inv.id);
  if (!l) { flash(req, 'error', 'Kun linjer på kladder, der ikke er sendt, kan rettes.'); return res.redirect(back); }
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
  const sys = billing.systemOf(db.prepare('SELECT * FROM invoices WHERE id=?').get(req.params.id) || {});
  const r = db.prepare("UPDATE invoices SET status='draft', approved_at=NULL, approved_by=NULL WHERE id=? AND status IN ('approved','exported') AND dinero_guid IS NULL AND source IS NULL").run(req.params.id);
  if (r.changes) audit(req.user.id, 'billing.reopened', null, `#${req.params.id}`, req.ip);
  flash(req, r.changes ? 'ok' : 'error', r.changes ? 'Fakturaen er åbnet igen som kladde.' : `En faktura, der er sendt til ${sys}, kan ikke åbnes igen. Kreditér den i ${sys}.`);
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
    try { const r = await billing.push(id); ok++; withReport([id]); audit(req.user.id, billing.system() === 'Numina' ? 'billing.numina' : 'billing.dinero', null, `#${id}${r.booked != null ? ' bogført ' + r.booked : ''}`, req.ip); }
    catch (e) { errs.push(`#${id}: ${e.message}`); if (/login|sat op|for mange/.test(e.message)) break; }
  }
  flash(req, errs.length ? 'error' : 'ok', `${ok} ${ok === 1 ? 'faktura' : 'fakturaer'} sendt til ${billing.system()}${billing.cfgBook() ? ' og bogført' : ' som kladde'}.${errs.length ? ' Fejl: ' + errs.join(' · ') : ''}`);
}
router.post('/billing/dinero', requirePerm('billing'), async (req, res) => {
  const period = isPeriod(req.body.period) ? req.body.period : null;
  await push(req, (period ? db.prepare("SELECT id FROM invoices WHERE status='approved' AND dinero_guid IS NULL AND period=? ORDER BY id").all(period)
    : db.prepare("SELECT id FROM invoices WHERE status='approved' AND dinero_guid IS NULL ORDER BY id").all()).map((r) => r.id));
  res.redirect('/billing' + (period ? '?p=' + period : ''));
});
// Bogfør i Numina og send til kunden: én faktura eller alle godkendte i perioden
const mailed = (req, id, r, to) => { if (!r.already) audit(req.user.id, 'billing.mailed', db.prepare('SELECT customer_id c FROM invoices WHERE id=?').get(id).c, `#${id}, Numina ${r.number}${to ? ' til ' + to : ''}`, req.ip); withReport([id]); };
router.post('/billing/send', requirePerm('billing'), async (req, res) => {
  const period = isPeriod(req.body.period) ? req.body.period : null, errs = [];
  let ok = 0;
  for (const { id } of period ? db.prepare("SELECT id FROM invoices WHERE status='approved' AND dinero_guid IS NULL AND period=? ORDER BY id").all(period) : []) {
    try { mailed(req, id, await billing.mailInvoice(id)); ok++; }
    catch (e) { errs.push(`#${id}: ${e.message}`); if (/login|for mange|rettigheder/.test(e.message)) break; }
  }
  flash(req, errs.length ? 'error' : 'ok', `${ok} ${ok === 1 ? 'faktura' : 'fakturaer'} bogført og sendt til kunderne.${errs.length ? ' Fejl: ' + errs.join(' · ') : ''}`);
  res.redirect('/billing' + (period ? '?p=' + period : ''));
});
router.post('/billing/:id/send', requirePerm('billing'), async (req, res) => {
  const id = Number(req.params.id), to = String(req.body.to || '').split(/[,;\s]+/).filter(Boolean), back = '/billing/' + id;
  if (to.length > 5 || to.some((x) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x))) { flash(req, 'error', 'Skriv en gyldig mailadresse (højst 5, adskilt af komma).'); return res.redirect(back); }
  try {
    const r = await billing.mailInvoice(id, { to: to.join(', ') || null, again: req.body.again === '1' }); mailed(req, id, r, to.join(', '));
    flash(req, 'ok', r.already ? 'Fakturaen var allerede sendt til kunden fra Numina og er ikke sendt igen.' : `Faktura ${r.number} er bogført og sendt til ${to.join(', ') || 'kundens mail i Numina'}.`);
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect(back);
});
router.post('/billing/:id/dinero', requirePerm('billing'), async (req, res) => {
  await push(req, [Number(req.params.id)]);
  res.redirect('/billing/' + req.params.id);
});
router.post('/billing/:id/delete', requirePerm('billing'), (req, res) => {
  const inv = db.prepare("SELECT * FROM invoices WHERE id=? AND status='draft' AND dinero_guid IS NULL").get(req.params.id);
  if (!inv) return res.redirect('/billing');
  billing.discard(inv); // abonnementer, tid m.m. på kladden faktureres igen næste gang
  res.redirect('/billing?p=' + inv.period);
});

// ---------- Faste abonnementer pr. kunde ----------
const subsBack = (id) => `/customers/${id}?tab=billing#deals`;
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
