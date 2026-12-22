const router = require('express').Router();
const { db, audit, getSettings } = require('../db');
const lib = require('../lib');
const { requireRole, requirePerm, flash } = require('../auth');

const SALES = ['director', 'sales'];
// Tilbud: linjetyper, kundens godkendelse og fakturering ligger i src/quotes.js.
// Et accepteret tilbud kan desuden blive til et projekt (med opgaver og budget) og/eller en ordre på udstyr.
const Q = require('../quotes');
const DD = require('../docdesign');
require('../shop');
const HOURS = /\b(timer?|time|arbejde|installation|opsætning|konfiguration|montering)\b/i;
const quoteTotals = Q.totals;
// Tjek avancen efter en ændring, og sig til, hvis tilbuddet nu skal godkendes
const recheck = (req, q) => { const m = Q.check(q, req.user); if (m) flash(req, 'error', m); };
const getQ = (id) => db.prepare('SELECT * FROM quotes WHERE id=?').get(id);

router.get('/quotes', requireRole(...SALES), (req, res) => {
  const quotes = db.prepare('SELECT q.*, c.name cname, u.name uname FROM quotes q LEFT JOIN customers c ON c.id=q.customer_id LEFT JOIN users u ON u.id=q.created_by ORDER BY q.created_at DESC').all()
    .map((q) => ({ ...q, totals: quoteTotals(Q.lines(q.id)) }));
  res.render('quotes', { title: 'Tilbud', quotes, Q, services: require('../services').list(), SV: require('../services'), customers: db.prepare('SELECT id,name FROM customers ORDER BY name').all() });
});

router.post('/quotes', requireRole(...SALES), (req, res) => {
  const b = req.body;
  // Eksisterende kunde: kundens egen pakke gælder, og der foreslås ingen driftslinje (kunden har allerede en aftale)
  const cust = b.customer_id ? db.prepare('SELECT id, package FROM customers WHERE id=?').get(b.customer_id) : null;
  if (!cust && !String(b.prospect_name || '').trim()) { flash(req, 'error', 'Vælg en kunde, eller skriv navnet på en ny kunde.'); return res.redirect('/quotes'); }
  const pkg = cust ? cust.package : (lib.PACKAGES[b.package] && !lib.PKG.isOwn(b.package) ? b.package : lib.PKG.defaultKey());
  const id = db.prepare('INSERT INTO quotes(customer_id,prospect_name,title,package,valid_until,created_by) VALUES (?,?,?,?,?,?)')
    .run(cust ? cust.id : null, cust ? null : String(b.prospect_name).trim().slice(0, 200), b.title || 'Tilbud', pkg, b.valid_until || null, req.user.id).lastInsertRowid;
  // Ny kunde med en pakke til fast månedspris: forslag til driftslinje ud fra størrelse og afstand
  if (!cust && lib.PKG.billing(pkg) === 'monthly') {
    const c = { package: pkg, network_size: lib.SIZES[b.network_size] ? b.network_size : 'small', distance_km: Number(b.distance_km || 0) };
    db.prepare("INSERT INTO quote_lines(quote_id,description,qty,unit_price,recurring,kind,billed) VALUES (?,?,?,?,1,'sub','package')").run(id, `${lib.PACKAGES[pkg]}, ${lib.SIZES[c.network_size].toLowerCase()} (pr. måned)`, 1, lib.driftPrice(c));
  }
  // Valgte ydelser fra prislisten
  const q = getQ(id);
  for (const sid of [].concat(b.service || [])) { try { Q.addLine(q, { service_id: sid }); } catch (e) { flash(req, 'error', e.message); } }
  audit(req.user.id, 'quote.created', b.customer_id || null, `#${id}`, req.ip);
  res.redirect('/quotes/' + id);
});

router.get('/quotes/:id', requireRole(...SALES), (req, res) => {
  const q = db.prepare('SELECT q.*, c.name cname FROM quotes q LEFT JOIN customers c ON c.id=q.customer_id WHERE q.id=?').get(req.params.id);
  if (!q) return res.status(404).render('error', { title: 'Ikke fundet', message: 'Tilbuddet findes ikke.' });
  const lines = Q.lines(q.id);
  res.render('quote', { title: q.title, q, lines, UI: require('../uistore'), services: require('../services').list(), SV: require('../services'), SUBS: require('../subscriptions'), totals: quoteTotals(lines), print: req.query.print === '1', HOURS, Q, rate: Q.rateFor(q),
    decider: q.decided_by ? db.prepare('SELECT name FROM users WHERE id=?').get(q.decided_by) : null,
    project: q.project_id ? db.prepare('SELECT id, subject, status FROM tickets WHERE id=?').get(q.project_id) : null,
    order: q.order_id ? db.prepare('SELECT id, status FROM orders WHERE id=?').get(q.order_id) : null, SHOP: require('../shop') });
});

router.post('/quotes/:id/lines', requireRole(...SALES), (req, res) => {
  const q = getQ(req.params.id);
  if (!q) return res.redirect('/quotes');
  if (!Q.editable(q)) flash(req, 'error', 'Tilbuddet er besvaret og kan ikke længere rettes.');
  else try { Q.addLine(q, req.body); recheck(req, q); } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/quotes/' + q.id);
});
// Vare fra UniFi-priserne, evt. med UI Care
router.post('/quotes/:id/ui', requireRole(...SALES), (req, res) => {
  const q = getQ(req.params.id);
  if (!q) return res.redirect('/quotes');
  if (!Q.editable(q)) flash(req, 'error', 'Tilbuddet er besvaret og kan ikke længere rettes.');
  else try { require('../uistore').addToQuote(q, req.body); recheck(req, q); } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/quotes/' + q.id);
});
router.post('/quotes/:id/lines/:line/delete', requireRole(...SALES), (req, res) => {
  const q = getQ(req.params.id);
  if (q && Q.editable(q)) { Q.removeLine(q, req.params.line); recheck(req, q); }
  else flash(req, 'error', 'Tilbuddet er besvaret og kan ikke længere rettes.');
  res.redirect('/quotes/' + req.params.id);
});
// Avance pr. linje (m_<linje-id>) eller samme avance på alle linjer (all)
router.post('/quotes/:id/margin', requireRole(...SALES), (req, res) => {
  const q = getQ(req.params.id), b = req.body, back = `/quotes/${req.params.id}#avance`;
  if (!q) return res.redirect('/quotes');
  if (!Q.editable(q)) { flash(req, 'error', 'Tilbuddet er besvaret og kan ikke længere rettes.'); return res.redirect(back); }
  try {
    const all = String(b.all || '').trim();
    const n = Q.setMarkup(q, Object.fromEntries(Q.lines(q.id).map((l) => [l.id, all || b[`m_${l.id}`]])));
    if (n) audit(req.user.id, 'quote.margin', q.customer_id, `#${q.id}: ${Q.lines(q.id).filter((l) => q.touched.has(l.id)).map((l) => `${l.description} ${Q.markupOf(l).toFixed(1).replace('.', ',')} %`).join(', ')}`, req.ip);
    flash(req, 'ok', n ? 'Avancen er rettet.' : 'Ingen ændringer.');
    recheck(req, q);
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect(back);
});
// Sælgeren beder om godkendelse af lav avance; ledelsen eller en med rettigheden quotes.approve svarer
router.post('/quotes/:id/approval/ask', requireRole(...SALES), (req, res) => {
  const q = getQ(req.params.id), note = String(req.body.note || '').trim().slice(0, 1000);
  if (!q) return res.redirect('/quotes');
  if (!Q.needsApproval(q)) flash(req, 'error', 'Tilbuddet kræver ikke godkendelse.');
  else {
    Q.askApproval(q, req.user, note);
    audit(req.user.id, 'quote.approval_requested', q.customer_id, `#${q.id}${note ? ': ' + note : ''}`, req.ip);
    Q.notifyApproval(q, req.user, 'ask', note).catch((e) => console.error('Tilbudsmail:', e.message));
    flash(req, 'ok', 'Tilbuddet er sendt til intern godkendelse.');
  }
  res.redirect(`/quotes/${q.id}#godkend`);
});
router.post('/quotes/:id/approval', requireRole(...SALES), (req, res) => {
  const q = getQ(req.params.id), ok = req.body.ok === '1', note = String(req.body.note || '').trim().slice(0, 1000);
  if (!q) return res.redirect('/quotes');
  if (!Q.canApprove(req.user)) return res.status(403).render('error', { title: 'Ingen adgang', message: 'Du kan ikke godkende tilbud.' });
  if (!Q.needsApproval(q)) flash(req, 'error', 'Tilbuddet kræver ikke godkendelse.');
  else if (req.body.key !== Q.lineKey(q.id)) flash(req, 'error', 'Tilbuddet er ændret, siden du åbnede siden. Se det igennem igen.');
  else {
    const asked = q.asked_by;
    Q.decideApproval(q, req.user, ok, note);
    audit(req.user.id, ok ? 'quote.approval_granted' : 'quote.approval_refused', q.customer_id, `#${q.id}${note ? ': ' + note : ''}`, req.ip);
    if (asked && asked !== req.user.id) Q.notifyApproval(q, req.user, ok ? 'ok' : 'no', note).catch((e) => console.error('Tilbudsmail:', e.message));
    flash(req, 'ok', ok ? 'Avancen er godkendt. Tilbuddet kan nu sendes.' : 'Avancen er afvist.');
  }
  res.redirect('/quotes/' + q.id);
});
// Oplysninger: titel, gyldighed, timepris, tekst til kunden og hvornår engangsbeløb faktureres
router.post('/quotes/:id/edit', requireRole(...SALES), (req, res) => {
  const q = getQ(req.params.id), b = req.body;
  if (!q) return res.redirect('/quotes');
  if (!Q.editable(q)) { flash(req, 'error', 'Tilbuddet er besvaret og kan ikke længere rettes.'); return res.redirect('/quotes/' + q.id); }
  const rate = String(b.hourly_rate ?? '').trim() === '' ? null : Number(String(b.hourly_rate).replace(',', '.'));
  db.prepare('UPDATE quotes SET title=?, valid_until=?, hourly_rate=?, notes=?, bill_once=? WHERE id=?')
    .run(String(b.title || q.title).trim().slice(0, 200) || q.title, /^\d{4}-\d{2}-\d{2}$/.test(b.valid_until || '') ? b.valid_until : null,
      Number.isFinite(rate) ? rate : null, String(b.notes || '').trim().slice(0, 4000) || null, Q.BILL_ONCE[b.bill_once] ? b.bill_once : 'accept', q.id);
  flash(req, 'ok', 'Tilbuddet er gemt.');
  res.redirect('/quotes/' + q.id);
});
router.get('/quotes/:id/pdf', requireRole(...SALES), async (req, res) => {
  const q = getQ(req.params.id);
  if (!q) return res.status(404).render('error', { title: 'Ikke fundet', message: 'Tilbuddet findes ikke.' });
  DD.send(res, await DD.quotePdf(q), `tilbud-${q.id}.pdf`);
});
// Send til kunden: tilbuddet vises i kundeportalen til godkendelse, og kunden får en mail
router.post('/quotes/:id/send', requireRole(...SALES), (req, res) => {
  const q = getQ(req.params.id);
  if (!q) return res.redirect('/quotes');
  if (!q.customer_id) { flash(req, 'error', 'Tilbud til en ny kunde kan ikke godkendes i portalen, da kunden ikke har et login endnu. Registrér svaret under Status.'); return res.redirect('/quotes/' + q.id); }
  if (!Q.lines(q.id).length) { flash(req, 'error', 'Tilføj mindst én linje, før tilbuddet sendes.'); return res.redirect('/quotes/' + q.id); }
  if (!Q.editable(q)) { flash(req, 'error', 'Tilbuddet er allerede besvaret.'); return res.redirect('/quotes/' + q.id); }
  if (Q.needsApproval(q)) { flash(req, 'error', 'Avancen er under grænsen. Tilbuddet skal godkendes internt først.'); return res.redirect(`/quotes/${q.id}#godkend`); }
  db.prepare("UPDATE quotes SET status='sent', sent_at=datetime('now') WHERE id=?").run(q.id);
  DD.lockTerms(q.id);
  audit(req.user.id, 'quote.sent', q.customer_id, `#${q.id}`, req.ip);
  Q.notifySent(q).catch((e) => console.error('Tilbudsmail:', e.message));
  flash(req, 'ok', 'Tilbuddet er sendt. Kunden kan se og godkende det i kundeportalen.');
  res.redirect('/quotes/' + q.id);
});
router.post('/quotes/:id/status', requireRole(...SALES), (req, res) => {
  const q = getQ(req.params.id);
  if (!q) return res.redirect('/quotes');
  const status = ['draft', 'sent', 'accepted', 'rejected'].includes(req.body.status) ? req.body.status : q.status;
  if (status === q.status) return res.redirect('/quotes/' + q.id);
  if (q.status === 'accepted' && q.billed_at) { flash(req, 'error', 'Tilbuddet er godkendt og lagt i faktureringen. Ret abonnementer, klippekort og materialer på kunden.'); return res.redirect('/quotes/' + q.id); }
  if (['sent', 'accepted'].includes(status)) if (Q.needsApproval(q)) { flash(req, 'error', 'Avancen er under grænsen. Tilbuddet skal godkendes internt først.'); return res.redirect(`/quotes/${q.id}#godkend`); }
  const who = String(req.body.decided_name || '').trim().slice(0, 120) || 'kunden';
  const via = `${String(req.body.how || '').trim().slice(0, 60) || 'registreret'} af ${req.user.name}`;
  if (status === 'accepted') {
    let r;
    try { r = Q.accept(q, { name: who, via, note: String(req.body.note || '').trim().slice(0, 2000) || null }); }
    catch (e) { flash(req, 'error', e.message); return res.redirect('/quotes/' + q.id); }
    audit(req.user.id, 'quote.accepted', q.customer_id, `#${q.id}${r.done.length ? ': ' + r.done.join(', ') : ''}`, req.ip);
    if (r.created) { flash(req, 'ok', 'Tilbuddet er accepteret, og kunden er oprettet. Udfyld kundens oplysninger.'); return res.redirect(`/customers/${q.customer_id}/edit`); }
    flash(req, 'ok', r.done.length ? `Tilbuddet er godkendt. Oprettet: ${r.done.join(', ')}.` : 'Tilbuddet er godkendt.');
    return res.redirect('/quotes/' + q.id);
  }
  if (status === 'rejected') Q.reject(q, { name: who, via, note: String(req.body.note || '').trim().slice(0, 2000) || null });
  else db.prepare('UPDATE quotes SET status=?, decided_at=NULL, decided_by=NULL, decided_name=NULL, decided_via=NULL, decision_note=NULL WHERE id=?').run(status, q.id);
  audit(req.user.id, 'quote.status', q.customer_id, `#${q.id} → ${status}`, req.ip);
  res.redirect('/quotes/' + q.id);
});
// Læg engangsbeløb og timer på næste faktura (når tilbuddet er sat til at faktureres manuelt, fx ved levering)
router.post('/quotes/:id/bill', requireRole(...SALES), (req, res) => {
  const q = getQ(req.params.id);
  if (!q || q.status !== 'accepted') { flash(req, 'error', 'Tilbuddet skal være godkendt først.'); return res.redirect('/quotes/' + req.params.id); }
  const done = Q.bill(q, { once: true });
  audit(req.user.id, 'quote.billed', q.customer_id, `#${q.id}: ${done.join(', ')}`, req.ip);
  flash(req, 'ok', done.length ? `Lagt på næste faktura: ${done.join(', ')}.` : 'Alle linjer er allerede faktureret.');
  res.redirect('/quotes/' + q.id);
});
// Tilbud → projekt og/eller ordre
router.post('/quotes/:id/convert', requireRole(...SALES), (req, res) => {
  const q = db.prepare('SELECT * FROM quotes WHERE id=?').get(req.params.id);
  if (!q) return res.redirect('/quotes');
  if (!q.customer_id) { flash(req, 'error', 'Sæt tilbuddet til Accepteret først, så kunden bliver oprettet.'); return res.redirect('/quotes/' + q.id); }
  if (Q.needsApproval(q)) { flash(req, 'error', 'Avancen er under grænsen. Tilbuddet skal godkendes internt først.'); return res.redirect(`/quotes/${q.id}#godkend`); }
  const b = req.body, pick = (k) => new Set([].concat(b[k] || []).map(Number));
  const lines = Q.lines(q.id);
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(q.customer_id);
  const done = [];
  try { db.transaction(() => {
    if (b.project && !q.project_id) {
      const tl = lines.filter((l) => pick('task').has(l.id));
      const once = lines.filter((l) => !l.recurring);
      const hours = once.filter((l) => HOURS.test(l.description)).reduce((a, l) => a + l.qty, 0);
      const pid = require('./tickets').createTicket({ customerId: c.id, subject: q.title, userId: req.user.id, source: 'quote', kind: 'project',
        body: `Oprettet ud fra tilbud #${q.id}. Engangsbeløb ${lib.kr(quoteTotals(lines).once)}${lib.exVat()}${quoteTotals(lines).monthly ? `, ${lib.kr(quoteTotals(lines).monthly)} pr. måned` : ''}.`,
        fields: { budget_amount: quoteTotals(lines).once || null, budget_hours: hours || null } });
      tl.forEach((l, i) => db.prepare('INSERT INTO project_tasks(ticket_id,title,sort) VALUES (?,?,?)').run(pid, (l.qty !== 1 ? `${l.qty} × ` : '') + l.description, i));
      db.prepare('UPDATE quotes SET project_id=? WHERE id=?').run(pid, q.id);
      done.push(`projekt PRJ-${pid} med ${tl.length} ${tl.length === 1 ? 'opgave' : 'opgaver'}`);
    }
    if (b.order && !q.order_id) {
      const ol = lines.filter((l) => pick('item').has(l.id) && !l.recurring);
      if (!ol.length) throw new Error('Vælg mindst én linje til ordren.');
      // Er linjerne allerede faktureret via tilbuddet, faktureres ordren ikke igen ved levering
      const pay = ol.some((l) => l.billed) ? 'tilbud' : 'faktura';
      const oid = db.prepare("INSERT INTO orders(customer_id,user_id,name,email,phone,company,address,note,pay,is_quote,quote_id,status,updated_at) VALUES (?,?,?,?,?,?,?,?,?,0,?,'confirmed',datetime('now'))")
        .run(c.id, req.user.id, c.contact_name || c.name, c.email || '', c.phone || '', c.name, c.address || '', `Fra tilbud #${q.id}: ${q.title}`, pay, q.id).lastInsertRowid;
      for (const l of ol) {
        const it = db.prepare('SELECT * FROM shop_items WHERE lower(name)=lower(?) OR (model IS NOT NULL AND model<>\'\' AND lower(?) LIKE \'%\' || lower(model) || \'%\')').get(l.description, l.description);
        db.prepare('INSERT INTO order_lines(order_id,item_id,description,vendor,model,qty,unit_price,warranty_months) VALUES (?,?,?,?,?,?,?,?)')
          .run(oid, it?.id || null, l.description, it?.vendor || null, it?.model || null, Math.max(1, Math.round(l.qty)), l.unit_price, it?.warranty_months ?? 24);
        if (it && it.stock != null) db.prepare('UPDATE shop_items SET stock=MAX(0, stock-?) WHERE id=?').run(Math.round(l.qty), it.id);
      }
      db.prepare('UPDATE quotes SET order_id=? WHERE id=?').run(oid, q.id);
      done.push(`ordre #${oid} med ${ol.length} ${ol.length === 1 ? 'linje' : 'linjer'}`);
    }
  })(); } catch (e) { flash(req, 'error', e.message); return res.redirect('/quotes/' + q.id); }
  if (q.status !== 'accepted') db.prepare("UPDATE quotes SET status='accepted' WHERE id=?").run(q.id);
  audit(req.user.id, 'quote.converted', c.id, `#${q.id}: ${done.join(', ')}`, req.ip);
  flash(req, done.length ? 'ok' : 'error', done.length ? `Oprettet: ${done.join(' og ')}.` : 'Vælg projekt, ordre eller begge.');
  res.redirect('/quotes/' + q.id);
});
router.post('/quotes/:id/delete', requireRole(...SALES), (req, res) => {
  db.prepare('DELETE FROM quotes WHERE id=?').run(req.params.id);
  res.redirect('/quotes');
});

// ---------- Pakker ----------
// Ses af salg; rettes med rettigheden "settings", fordi prisen slår igennem på alle pakkens kunder
const PKG = lib.PKG;
router.post('/packages', requirePerm('settings'), (req, res) => {
  try { const k = PKG.create(req.body); audit(req.user.id, 'package.created', null, PKG.NAMES[k], req.ip); flash(req, 'ok', 'Pakken er oprettet.'); }
  catch (e) { flash(req, 'error', e.message); }
  res.redirect('/services#pakker');
});
router.post('/packages/:key', requirePerm('settings'), (req, res) => {
  const old = PKG.get(req.params.key); if (!old) return res.status(404).end();
  try {
    PKG.update(old.key, req.body);
    const now = PKG.get(old.key), diff = Object.keys(now).filter((c) => c !== 'description' && now[c] !== old[c]).map((c) => `${c}: ${old[c] ?? '–'} → ${now[c] ?? '–'}`);
    audit(req.user.id, 'package.updated', null, `${now.name}${diff.length ? ` (${diff.join(', ')})` : ''}`, req.ip); flash(req, 'ok', 'Pakken er gemt.');
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect('/services#pakker');
});
router.post('/packages/:key/delete', requirePerm('settings'), (req, res) => {
  const p = PKG.get(req.params.key);
  if (p) try { PKG.remove(p.key); audit(req.user.id, 'package.deleted', null, p.name, req.ip); flash(req, 'ok', 'Pakken er slettet.'); }
  catch (e) { flash(req, 'error', e.message); }
  res.redirect('/services#pakker');
});

// ---------- Prisliste over ydelser ----------
const SV = require('../services');
router.get('/services', requireRole(...SALES), (req, res) => {
  res.render('services', { title: 'Ydelser', services: SV.list(true), SV, pkgUse: Object.fromEntries(PKG.list().map((p) => [p.key, PKG.usage(p.key)])), SUBS: require('../subscriptions'), DTYPES: require('../devices').TYPES });
});
router.post('/services', requireRole(...SALES), (req, res) => {
  try { const id = SV.create(req.body); audit(req.user.id, 'service.created', null, `#${id} ${req.body.name}`, req.ip); flash(req, 'ok', 'Ydelsen er oprettet.'); }
  catch (e) { flash(req, 'error', e.message); }
  res.redirect('/services');
});
router.post('/services/:id', requireRole(...SALES), (req, res) => {
  if (!SV.get(req.params.id)) return res.status(404).end();
  try { SV.update(req.params.id, req.body); audit(req.user.id, 'service.updated', null, `#${req.params.id} ${req.body.name}`, req.ip); flash(req, 'ok', 'Ydelsen er gemt.'); }
  catch (e) { flash(req, 'error', e.message); }
  res.redirect('/services');
});
// Sletning påvirker ikke tilbud, hvor ydelsen allerede står
router.post('/services/:id/delete', requireRole(...SALES), (req, res) => {
  const sv = SV.get(req.params.id);
  if (sv) { db.prepare('DELETE FROM services WHERE id=?').run(sv.id); audit(req.user.id, 'service.deleted', null, `#${sv.id} ${sv.name}`, req.ip); flash(req, 'ok', 'Ydelsen er slettet. Tilbud, den står på, er uændrede.'); }
  res.redirect('/services');
});

module.exports = router;
