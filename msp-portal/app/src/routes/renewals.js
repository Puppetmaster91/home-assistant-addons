// Udløb: licenser, abonnementer, domæner, certifikater og aftaler + samlet oversigt med garanti og service
const router = require('express').Router();
const { db, audit, setSetting, getSettings } = require('../db');
const RN = require('../renewals');
const { requireRole, requirePerm, flash } = require('../auth');

const VIEW = requireRole('director', 'support', 'sales');
const back = (cid) => `/customers/${cid}?tab=warranty#licenser`;

router.get('/renewals', VIEW, (req, res) => {
  const days = [30, 90, 180, 365].includes(Number(req.query.days)) ? Number(req.query.days) : 90;
  const type = String(req.query.type || '');
  let items = RN.upcoming(days);
  const types = [...new Set(items.map((i) => i.type))].sort((a, b) => a.localeCompare(b, 'da'));
  if (type) items = items.filter((i) => i.type === type);
  let last = null; try { last = JSON.parse(getSettings().renew_last || 'null'); } catch { /* ingen */ }
  res.render('renewals', { title: 'Udløb', items, days, type, types, last });
});

router.post('/customers/:id/renewals', VIEW, (req, res) => {
  const c = db.prepare('SELECT id FROM customers WHERE id=?').get(req.params.id);
  if (!c) return res.status(404).render('error', { title: 'Ikke fundet', message: 'Kunden findes ikke.' });
  const v = RN.fields(req.body);
  if (!v.name || !v.expires_on) { flash(req, 'error', 'Angiv navn og udløbsdato.'); return res.redirect(back(c.id)); }
  if (req.body.renewal_id) {
    const r = db.prepare('SELECT * FROM renewals WHERE id=? AND customer_id=?').get(req.body.renewal_id, c.id);
    if (!r) return res.redirect(back(c.id));
    db.prepare(`UPDATE renewals SET kind=@kind,name=@name,vendor=@vendor,quantity=@quantity,expires_on=@expires_on,period_months=@period_months,auto_renew=@auto_renew,
      notify_days=@notify_days,notify_customer=@notify_customer,cost=@cost,price=@price,bill=@bill,reference=@reference,notes=@notes WHERE id=@id`).run({ ...v, id: r.id });
    if (r.expires_on !== v.expires_on) db.prepare('DELETE FROM renewal_notices WHERE key=?').run('r' + r.id);
    audit(req.user.id, 'renewal.updated', c.id, v.name, req.ip);
    flash(req, 'ok', `${v.name} er gemt.`);
  } else {
    db.prepare(`INSERT INTO renewals(customer_id,kind,name,vendor,quantity,expires_on,period_months,auto_renew,notify_days,notify_customer,cost,price,bill,reference,notes)
      VALUES (@customer_id,@kind,@name,@vendor,@quantity,@expires_on,@period_months,@auto_renew,@notify_days,@notify_customer,@cost,@price,@bill,@reference,@notes)`).run({ ...v, customer_id: c.id });
    audit(req.user.id, 'renewal.created', c.id, v.name, req.ip);
    flash(req, 'ok', `${v.name} er tilføjet.`);
  }
  res.redirect(back(c.id));
});

router.post('/renewals/:id/renew', VIEW, (req, res) => {
  const r = db.prepare('SELECT * FROM renewals WHERE id=?').get(req.params.id);
  if (!r) return res.redirect('/renewals');
  const next = RN.renew(r, req.body.to);
  audit(req.user.id, 'renewal.renewed', r.customer_id, `${r.name} til ${next}`, req.ip);
  flash(req, 'ok', `${r.name} er fornyet til ${next.split('-').reverse().join('.')}.`);
  res.redirect(req.body.back === 'list' ? '/renewals' : back(r.customer_id));
});

router.post('/renewals/:id/delete', requireRole('director', 'support'), (req, res) => {
  const r = db.prepare('SELECT * FROM renewals WHERE id=?').get(req.params.id);
  if (!r) return res.redirect('/renewals');
  db.prepare('DELETE FROM renewals WHERE id=?').run(r.id);
  db.prepare('DELETE FROM renewal_notices WHERE key=?').run('r' + r.id);
  audit(req.user.id, 'renewal.deleted', r.customer_id, r.name, req.ip);
  flash(req, 'ok', `${r.name} er slettet.`);
  res.redirect(back(r.customer_id));
});

router.post('/settings/renewals', requirePerm('settings'), (req, res) => {
  const to = String(req.body.renew_mail_to || '').split(/[,;\s]+/).filter(Boolean);
  if (to.some((x) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(x))) { flash(req, 'error', 'En af mailadresserne ser forkert ud.'); return res.redirect('/settings#renewals'); }
  setSetting('renew_mail_enabled', req.body.renew_mail_enabled ? '1' : '0');
  setSetting('renew_mail_to', to.join(', '));
  audit(req.user.id, 'settings.renewals', null, null, req.ip);
  flash(req, 'ok', 'Indstillingerne for udløbsadvarsler er gemt.');
  res.redirect('/settings#renewals');
});
router.post('/settings/renewals/run', requirePerm('settings'), async (req, res) => {
  try {
    const r = await RN.run({ force: true });
    flash(req, 'ok', `${r.items} ${r.items === 1 ? 'ting' : 'ting'} nærmer sig udløb${r.auto ? `, ${r.auto} fornyet automatisk` : ''}. ${r.mailed ? 'Mailen er sendt.' : 'Der er ikke sendt mail (mail er slået fra, eller der var intet at sende).'}`);
  } catch (e) { flash(req, 'error', 'Fejl: ' + e.message); }
  res.redirect('/settings#renewals');
});

module.exports = router;
