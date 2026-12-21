// Boksen med kunders adgangskoder: opsætning, oplåsning, poster og visning/kopiering efter ny bekræftelse.
// Kræver rettigheden "vault" (kun Administrator som standard). Alle handlinger logges i adgangsloggen uden selve koden.
const express = require('express');
const { db, audit } = require('../db');
const { requirePerm, flash } = require('../auth');
const V = require('../vault');

const router = express.Router();
const P = requirePerm('vault');
const back = (req, cid) => (cid ? `/customers/${cid}?tab=vault` : req.get('referer') || '/customers');
const cust = (id) => db.prepare('SELECT id, name FROM customers WHERE id=?').get(id);
const noStore = (res) => res.set('Cache-Control', 'no-store, private');
const label = (e) => `"${e.title}"${e.username ? ' (' + e.username + ')' : ''}`;
// Skrivning og visning kræver en frisk bekræftelse og en låst-op boks
const ready = (req, res, json) => {
  const err = !V.isOpen() ? 'Boksen er låst. Lås den op med hovedadgangskoden.' : !V.confirmed(req) ? 'Bekræft med din adgangskode først.' : null;
  if (!err) return true;
  if (json) res.status(V.isOpen() ? 401 : 423).json({ error: err, confirm: V.isOpen() });
  else { flash(req, 'error', err); res.redirect(back(req, req.params.id && cust(req.params.id)?.id)); }
  return false;
};

// Kun fra godkendte netværk (interne net, VPN eller jumphost). Gælder alle boksens adresser.
const blocked = (req) => !V.ipAllowed(req.ip);
router.use(['/vault', '/customers/:id/vault'], (req, res, next) => {
  if (req.user && !V.enabled()) return req.get('x-csrf-token') ? res.status(404).json({ error: 'Adgangskoder er slået fra.' }) : res.status(404).render('error', { title: 'Ikke fundet', message: 'Adgangskoder er slået fra under Indstillinger.' });
  if (!req.user || !blocked(req)) return next();
  audit(req.user.id, 'vault.ip_denied', null, `${req.method} ${req.originalUrl.split('?')[0]} fra ${V.normIp(req.ip)}`, req.ip);
  const msg = `Adgangskoderne kan kun bruges fra godkendte netværk (internt net, VPN eller jumphost). Din adresse er ${V.normIp(req.ip)}.`;
  if (req.get('x-csrf-token')) return res.status(403).json({ error: msg });
  res.status(403).render('error', { title: 'Ingen adgang', message: msg });
});

router.post('/vault/networks', P, (req, res) => {
  if (!ready(req, res)) return;
  try {
    const before = V.netsText(), after = V.setNets(req.body.nets, req.ip);
    audit(req.user.id, 'vault.networks_changed', null, `${before} → ${after}`, req.ip);
    flash(req, 'ok', 'De godkendte netværk er gemt.');
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect(back(req));
});

router.post('/vault/setup', P, (req, res) => {
  const { pass, pass2 } = req.body;
  try {
    if (pass !== pass2) throw new Error('De to hovedadgangskoder er ikke ens.');
    V.setup(pass);
    audit(req.user.id, 'vault.setup', null, null, req.ip);
    flash(req, 'ok', 'Boksen er oprettet og låst op. Gem hovedadgangskoden et sikkert sted: uden den kan koderne ikke læses.');
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect(back(req));
});
router.post('/vault/unlock', P, (req, res) => {
  const tries = (req.session.vaultUnlockTries || []).filter((t) => Date.now() - t < 15 * 60e3);
  if (tries.length >= 5) { flash(req, 'error', 'For mange forkerte forsøg. Vent et kvarter.'); return res.redirect(back(req)); }
  if (V.unlock(req.body.pass || '')) { req.session.vaultUnlockTries = []; audit(req.user.id, 'vault.unlocked', null, null, req.ip); flash(req, 'ok', 'Boksen er låst op.'); }
  else { req.session.vaultUnlockTries = [...tries, Date.now()]; audit(req.user.id, 'vault.unlock_failed', null, null, req.ip); flash(req, 'error', 'Forkert hovedadgangskode.'); }
  res.redirect(back(req));
});
router.post('/vault/lock', P, (req, res) => {
  V.lock(); audit(req.user.id, 'vault.locked', null, null, req.ip);
  flash(req, 'ok', 'Boksen er låst for alle, indtil den låses op igen.');
  res.redirect(back(req));
});
router.post('/vault/passphrase', P, (req, res) => {
  try {
    if (req.body.new_pass !== req.body.new_pass2) throw new Error('De to nye hovedadgangskoder er ikke ens.');
    V.changePass(req.body.old_pass || '', req.body.new_pass);
    audit(req.user.id, 'vault.passphrase_changed', null, null, req.ip);
    flash(req, 'ok', 'Hovedadgangskoden er skiftet.');
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect(back(req));
});

// Ny bekræftelse (adgangskode + evt. to-faktor). Svarer med JSON, når den kaldes fra siden.
router.post('/vault/confirm', P, async (req, res) => {
  noStore(res);
  const err = await V.confirm(req, req.body.password, req.body.code);
  if (req.get('x-csrf-token')) return err ? res.status(401).json({ error: err }) : res.json({ ok: true, minutes: V.CONFIRM_MIN });
  flash(req, err ? 'error' : 'ok', err || `Bekræftet. Du kan se og rette koder de næste ${V.CONFIRM_MIN} minutter.`);
  res.redirect(back(req));
});

router.post('/customers/:id/vault', P, (req, res) => {
  const c = cust(req.params.id);
  if (!c) return res.status(404).end();
  if (!ready(req, res)) return;
  try {
    const id = V.save(c.id, req.body, req.user.id);
    audit(req.user.id, 'vault.created', c.id, label(V.get(id)), req.ip);
    flash(req, 'ok', 'Adgangskoden er gemt krypteret.');
  } catch (e) { flash(req, 'error', e.expose ? e.message : 'Kunne ikke gemme.'); }
  res.redirect(back(req, c.id));
});
router.post('/vault/:eid', P, (req, res) => {
  const e = V.get(req.params.eid);
  if (!e) return res.status(404).end();
  req.params.id = e.customer_id;
  if (!ready(req, res)) return;
  try {
    V.save(e.customer_id, req.body, req.user.id, e.id);
    const what = [req.body.secret ? 'ny kode' : req.body.clear_secret ? 'kode fjernet' : null, req.body.notes_touched ? 'noter' : null].filter(Boolean).join(', ');
    audit(req.user.id, 'vault.updated', e.customer_id, label(V.get(e.id)) + (what ? ' – ' + what : ''), req.ip);
    flash(req, 'ok', 'Posten er gemt.');
  } catch (x) { flash(req, 'error', x.expose ? x.message : 'Kunne ikke gemme.'); }
  res.redirect(back(req, e.customer_id));
});
router.post('/vault/:eid/delete', P, (req, res) => {
  const e = V.get(req.params.eid);
  if (!e) return res.status(404).end();
  req.params.id = e.customer_id;
  if (!ready(req, res)) return;
  V.remove(e.id);
  audit(req.user.id, 'vault.deleted', e.customer_id, label(e), req.ip);
  flash(req, 'ok', 'Posten er slettet.');
  res.redirect(back(req, e.customer_id));
});
// Vis eller kopiér: koden sendes kun som JSON til siden, aldrig i HTML, og logges
router.post('/vault/:eid/reveal', P, (req, res) => {
  noStore(res);
  const e = V.get(req.params.eid);
  if (!e) return res.status(404).json({ error: 'Posten findes ikke.' });
  if (!ready(req, res, true)) return;
  const field = req.body.field === 'notes' ? 'notes' : 'secret';
  const action = { view: 'viewed', copy: 'copied', edit: 'viewed' }[req.body.action] || 'viewed';
  let value;
  try { value = V.reveal(e, field); } catch { return res.status(500).json({ error: 'Koden kunne ikke dekrypteres.' }); }
  audit(req.user.id, `vault.${field === 'notes' ? 'notes_' : ''}${action}`, e.customer_id, label(e), req.ip);
  res.json({ value, show: V.SHOW_SEC, clear: V.CLEAR_SEC });
});

module.exports = router;
