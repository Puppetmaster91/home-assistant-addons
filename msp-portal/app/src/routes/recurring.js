// Gentagende opgaver: oversigt, opret, ret, slå til/fra, opret nu og slet
const router = require('express').Router();
const { db, audit } = require('../db');
const R = require('../recurring');
const { requireRole, flash } = require('../auth');

const STAFF = requireRole('director', 'support');
const back = (req) => (req.body.back && /^\/recurring\?customer=\d+$/.test(req.body.back) ? req.body.back : '/recurring');

router.get('/recurring', STAFF, (req, res) => {
  const cid = Number(req.query.customer) || null;
  res.render('recurring', { title: 'Gentagende opgaver', tasks: cid ? R.list('r.customer_id=? OR r.customer_id IS NULL', cid) : R.list(), cid,
    customers: db.prepare('SELECT id, name, code FROM customers WHERE active=1 ORDER BY name').all(),
    staff: db.prepare("SELECT id, name FROM users WHERE role!='customer' AND deleted_at IS NULL ORDER BY name").all(), RK: R });
});

router.post('/recurring', STAFF, (req, res) => {
  const v = R.fields(req.body);
  if (!v.title || !v.next_on) { flash(req, 'error', 'Angiv titel og første forfaldsdato.'); return res.redirect(back(req)); }
  if (v.customer_id && !db.prepare('SELECT 1 FROM customers WHERE id=?').get(v.customer_id)) return res.redirect(back(req));
  if (req.body.id) {
    const r = db.prepare('SELECT * FROM recurring_tasks WHERE id=?').get(req.body.id);
    if (!r) return res.redirect(back(req));
    db.prepare(`UPDATE recurring_tasks SET customer_id=@customer_id,package=@package,title=@title,body=@body,checklist=@checklist,kind=@kind,priority=@priority,assigned_to=@assigned_to,
      every=@every,unit=@unit,next_on=@next_on,lead_days=@lead_days,active=@active WHERE id=@id`).run({ ...v, id: r.id });
    audit(req.user.id, 'recurring.updated', v.customer_id, v.title, req.ip);
    flash(req, 'ok', `${v.title} er gemt.`);
  } else {
    db.prepare(`INSERT INTO recurring_tasks(customer_id,package,title,body,checklist,kind,priority,assigned_to,every,unit,next_on,lead_days,active,created_by)
      VALUES (@customer_id,@package,@title,@body,@checklist,@kind,@priority,@assigned_to,@every,@unit,@next_on,@lead_days,@active,@created_by)`).run({ ...v, created_by: req.user.id });
    audit(req.user.id, 'recurring.created', v.customer_id, v.title, req.ip);
    flash(req, 'ok', `${v.title} er oprettet. Første sag oprettes ${v.lead_days ? v.lead_days + ' dage før ' : 'den '}${v.next_on.split('-').reverse().join('.')}.`);
  }
  res.redirect(back(req));
});

// Opret sagen for næste forekomst nu og ryk datoen en periode frem
router.post('/recurring/:id/run', STAFF, (req, res) => {
  const r = db.prepare('SELECT * FROM recurring_tasks WHERE id=?').get(req.params.id);
  if (!r) return res.redirect(back(req));
  const n = R.create(r, r.next_on, req.user.id);
  db.prepare('UPDATE recurring_tasks SET next_on=? WHERE id=?').run(R.step(r.next_on, r), r.id);
  audit(req.user.id, 'recurring.run', r.customer_id, `${r.title}: ${n}`, req.ip);
  flash(req, 'ok', `${n} ${n === 1 ? 'sag er oprettet' : 'sager er oprettet'} for ${r.title}.`);
  res.redirect(back(req));
});

router.post('/recurring/:id/toggle', STAFF, (req, res) => {
  const r = db.prepare('SELECT * FROM recurring_tasks WHERE id=?').get(req.params.id);
  if (r) { db.prepare('UPDATE recurring_tasks SET active=? WHERE id=?').run(r.active ? 0 : 1, r.id); audit(req.user.id, r.active ? 'recurring.paused' : 'recurring.resumed', r.customer_id, r.title, req.ip); flash(req, 'ok', `${r.title} er ${r.active ? 'sat på pause' : 'slået til igen'}.`); }
  res.redirect(back(req));
});

router.post('/recurring/:id/delete', STAFF, (req, res) => {
  const r = db.prepare('SELECT * FROM recurring_tasks WHERE id=?').get(req.params.id);
  if (r) { db.prepare('DELETE FROM recurring_tasks WHERE id=?').run(r.id); audit(req.user.id, 'recurring.deleted', r.customer_id, r.title, req.ip); flash(req, 'ok', `${r.title} er slettet. Oprettede sager bliver liggende.`); }
  res.redirect(back(req));
});

module.exports = router;
