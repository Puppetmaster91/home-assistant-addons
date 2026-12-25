// Notifikationer i appen: slå til og fra på telefonen (JSON fra public/push.js), valg af beskeder og test
const router = require('express').Router();
const P = require('../webpush');
const { audit } = require('../db');
const { requireRole, flash } = require('../auth');

const STAFF = requireRole('director', 'support');

router.post('/push/on', STAFF, (req, res) => (P.subscribe(req, req.body || {}) ? res.json({ on: true }) : res.status(400).json({ on: false })));
router.post('/push/seen', STAFF, (req, res) => res.json({ on: P.seen(req, req.body?.endpoint) }));
router.post('/push/off', STAFF, (req, res) => { P.remove(req.user.id, { endpoint: req.body?.endpoint }); res.json({ on: false }); });
// Tilmeldingen gik galt på telefonen: skriv trin og årsag, så det kan findes i aktivitetsloggen
router.post('/push/problem', STAFF, (req, res) => {
  const t = (v, n) => String(v ?? '').replace(/[\r\n]+/g, ' ').slice(0, n), b = req.body || {};
  audit(req.user.id, 'push.failed', null, `Trin: ${t(b.step, 20)} · ${t(b.error, 200)} · tilladelse: ${t(b.permission, 20)} · ${t(req.get('user-agent'), 200)}`);
  res.json({ ok: true });
});
router.post('/push/devices/:id/delete', STAFF, (req, res) => { P.remove(req.user.id, { id: req.params.id }); flash(req, 'ok', 'Enheden får ikke flere notifikationer.'); res.redirect('/profile#push'); });
router.post('/push/prefs', STAFF, (req, res) => { P.savePrefs(req.user.id, req.body); flash(req, 'ok', 'Gemt.'); res.redirect('/profile#push'); });
router.post('/push/test', STAFF, async (req, res) => {
  const r = await P.test(req.user);
  flash(req, r.ok ? 'ok' : 'error', r.ok ? `Testen er sendt til ${r.ok} af ${r.all} enheder.` : r.all ? 'Testen kunne ikke sendes. Se fejlen ved enheden.' : 'Ingen enheder er slået til. Tryk Slå til på telefonen først.');
  res.redirect('/profile#push');
});

module.exports = router;
