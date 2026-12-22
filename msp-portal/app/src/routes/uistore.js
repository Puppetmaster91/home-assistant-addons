// UniFi-priser (/ui-prices): søgning i butikkens varer, prishistorik pr. vare, hentning nu og avance til tilbud
const router = require('express').Router();
const { db, audit, setSetting } = require('../db');
const UI = require('../uistore');
const { requireRole, flash } = require('../auth');

const SALES = requireRole('director', 'sales');
const SHOW = ['all', 'stock', 'changed', 'off', 'gone'];

router.get('/ui-prices', SALES, (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 100), cat = String(req.query.cat || ''), show = SHOW.includes(req.query.show) ? req.query.show : 'all';
  res.render('uiprices', { title: 'UniFi-priser', q, cat, show, items: UI.list({ q, cat, show }), cats: UI.categories(), state: UI.state(), UI });
});
router.get('/ui-prices/:id', SALES, (req, res) => {
  const p = UI.get(req.params.id);
  if (!p) return res.status(404).render('error', { title: 'Ikke fundet', message: 'Varen findes ikke.' });
  res.render('uiprice', { title: p.name, p, hist: UI.history(p.id), UI, navOn: '/ui-prices',
    quotes: db.prepare("SELECT id, title FROM quotes WHERE status IN ('draft','sent') ORDER BY id DESC LIMIT 50").all() });
});
// Den første hentning tager nogle minutter, så den kører videre i baggrunden, og resultatet står på siden
router.post('/ui-prices/refresh', SALES, (req, res) => {
  UI.refresh().then((r) => audit(req.user.id, 'uistore.fetched', null, `${r.count} varer, ${r.changed} ændrede priser`, req.ip)).catch((e) => console.error('UniFi-priser:', e.message));
  flash(req, 'ok', 'Priserne hentes nu i baggrunden. Det kan tage nogle minutter.');
  res.redirect('/ui-prices');
});
// Fluebenet "Føres" på én vare (fra listen, JSON) eller på alle varer i den viste søgning
router.post('/ui-prices/carry', SALES, (req, res) => {
  const b = req.body, on = b.on === '1', show = SHOW.includes(b.show) ? b.show : 'all', q = String(b.q || '').trim().slice(0, 100), cat = String(b.cat || '');
  const ids = UI.list({ q, cat, show }).map((p) => p.id);
  UI.carry(ids, on);
  audit(req.user.id, 'uistore.updated', null, `${ids.length} varer ${on ? 'føres' : 'føres ikke'}${q || cat ? ` (${[cat, q].filter(Boolean).join(', ')})` : ''}`, req.ip);
  flash(req, 'ok', on ? `${ids.length} varer føres nu.` : `${ids.length} varer føres ikke længere. Du finder dem under Varer, vi ikke fører.`);
  res.redirect('/ui-prices');
});
router.post('/ui-prices/:id/carry', SALES, (req, res) => {
  const p = UI.get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Varen findes ikke.' });
  UI.carry([p.id], req.body.on === '1');
  audit(req.user.id, 'uistore.updated', null, `${p.sku} ${req.body.on === '1' ? 'føres' : 'føres ikke'}`, req.ip);
  res.json({ ok: true });
});
router.post('/ui-prices/settings', SALES, (req, res) => {
  const num = (v) => { const t = String(v ?? '').trim(); return t === '' ? NaN : Number(t.replace(',', '.')); };
  const markup = num(req.body.markup), rate = num(req.body.eur_rate);
  if (!(markup >= 0 && markup <= 500) || !(rate >= 1 && rate <= 20)) { flash(req, 'error', 'Avancen skal være 0-500 %, og eurokursen et tal som 7,46.'); return res.redirect('/ui-prices#indstillinger'); }
  setSetting('uistore.markup', String(markup)); setSetting('uistore.eur_rate', String(rate)); setSetting('uistore.auto', [].concat(req.body.auto).pop() === '1' ? '1' : '0');
  audit(req.user.id, 'uistore.updated', null, `avance ${markup} %, eurokurs ${rate}`, req.ip);
  flash(req, 'ok', 'Indstillingerne er gemt.');
  res.redirect('/ui-prices');
});

module.exports = router;
