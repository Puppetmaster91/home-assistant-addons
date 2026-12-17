const router = require('express').Router();
const { db, audit, getSettings } = require('../db');
const lib = require('../lib');
const { requireRole, flash } = require('../auth');

const SALES = ['director', 'sales'];
// Et accepteret tilbud kan blive til et projekt (med opgaver og budget) og/eller en ordre på udstyr
{ const qc = db.prepare('PRAGMA table_info(quotes)').all().map((c) => c.name);
  if (!qc.includes('project_id')) db.exec('ALTER TABLE quotes ADD COLUMN project_id INTEGER');
  if (!qc.includes('order_id')) db.exec('ALTER TABLE quotes ADD COLUMN order_id INTEGER'); }
require('../shop');
const HOURS = /\b(timer?|time|arbejde|installation|opsætning|konfiguration|montering)\b/i;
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
  res.render('quote', { title: q.title, q, lines, totals: quoteTotals(lines), print: req.query.print === '1', HOURS,
    project: q.project_id ? db.prepare('SELECT id, subject, status FROM tickets WHERE id=?').get(q.project_id) : null,
    order: q.order_id ? db.prepare('SELECT id, status FROM orders WHERE id=?').get(q.order_id) : null, SHOP: require('../shop') });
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
// Tilbud → projekt og/eller ordre
router.post('/quotes/:id/convert', requireRole(...SALES), (req, res) => {
  const q = db.prepare('SELECT * FROM quotes WHERE id=?').get(req.params.id);
  if (!q) return res.redirect('/quotes');
  if (!q.customer_id) { flash(req, 'error', 'Sæt tilbuddet til Accepteret først, så kunden bliver oprettet.'); return res.redirect('/quotes/' + q.id); }
  const b = req.body, pick = (k) => new Set([].concat(b[k] || []).map(Number));
  const lines = db.prepare('SELECT * FROM quote_lines WHERE quote_id=?').all(q.id);
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(q.customer_id);
  const done = [];
  try { db.transaction(() => {
    if (b.project && !q.project_id) {
      const tl = lines.filter((l) => pick('task').has(l.id));
      const once = lines.filter((l) => !l.recurring);
      const hours = once.filter((l) => HOURS.test(l.description)).reduce((a, l) => a + l.qty, 0);
      const pid = require('./tickets').createTicket({ customerId: c.id, subject: q.title, userId: req.user.id, source: 'quote', kind: 'project',
        body: `Oprettet ud fra tilbud #${q.id}. Engangsbeløb ${lib.kr(quoteTotals(lines).once)} ekskl. moms${quoteTotals(lines).monthly ? `, ${lib.kr(quoteTotals(lines).monthly)} pr. måned` : ''}.`,
        fields: { budget_amount: quoteTotals(lines).once || null, budget_hours: hours || null } });
      tl.forEach((l, i) => db.prepare('INSERT INTO project_tasks(ticket_id,title,sort) VALUES (?,?,?)').run(pid, (l.qty !== 1 ? `${l.qty} × ` : '') + l.description, i));
      db.prepare('UPDATE quotes SET project_id=? WHERE id=?').run(pid, q.id);
      done.push(`projekt PRJ-${pid} med ${tl.length} ${tl.length === 1 ? 'opgave' : 'opgaver'}`);
    }
    if (b.order && !q.order_id) {
      const ol = lines.filter((l) => pick('item').has(l.id) && !l.recurring);
      if (!ol.length) throw new Error('Vælg mindst én linje til ordren.');
      const oid = db.prepare("INSERT INTO orders(customer_id,user_id,name,email,phone,company,address,note,pay,is_quote,quote_id,status,updated_at) VALUES (?,?,?,?,?,?,?,?,'faktura',0,?,'confirmed',datetime('now'))")
        .run(c.id, req.user.id, c.contact_name || c.name, c.email || '', c.phone || '', c.name, c.address || '', `Fra tilbud #${q.id}: ${q.title}`, q.id).lastInsertRowid;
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

module.exports = router;
