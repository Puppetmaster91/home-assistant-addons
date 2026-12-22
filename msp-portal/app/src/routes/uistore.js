// UniFi-priser (/ui-prices): søgning i butikkens varer, prishistorik pr. vare, hentning nu og avance til tilbud
const router = require('express').Router();
const { db, audit, setSetting } = require('../db');
const UI = require('../uistore');
const PW = require('../pricewatch');
const { canApprove } = require('../quotes');
const { requireRole, flash } = require('../auth');

const SALES = requireRole('director', 'sales');
const SHOW = ['all', 'stock', 'new', 'changed', 'surcharge', 'off', 'gone'];

// Faner som i butikken: hovedkategorier øverst, underkategorier under. Uden søgning og valg vises den første kategori.
router.get('/ui-prices', SALES, (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 100), show = SHOW.includes(req.query.show) ? req.query.show : 'all', cats = UI.categories();
  if (['cards', 'list'].includes(req.query.view)) req.session.uiView = req.query.view;
  const all = UI.list({ q, show }), count = (k) => all.filter((p) => (p.cats || '').includes(`|${k}|`)).length;
  let cat = String(req.query.cat || '');
  if (!cat && !q && show === 'all' && cats.length) cat = cats[0][0];
  const tabs = cats.map(([m, subs]) => ({ name: m, n: count(m), subs: subs.map((x) => ({ name: x, key: `${m} › ${x}`, n: count(`${m} › ${x}`) })) }));
  res.render('uiprices', { title: 'UniFi-priser', news: new Set(UI.newest(UI.list()).map((p) => p.url)).size, q, cat, show, view: req.session.uiView || 'cards', tabs, items: cat === 'nyheder' ? UI.newest(all) : cat ? all.filter((p) => (p.cats || '').includes(`|${cat}|`)) : all, state: UI.state(), UI, Q: require('../quotes'), watched: new Set(PW.forUser(req.user.id).map((w) => w.product_id)) });
});
// Prisrobotter: hver bruger ser og retter kun sine egne
router.get('/ui-prices/robots', SALES, (req, res) => res.render('uirobots', { title: 'Prisrobotter', robots: PW.forUser(req.user.id), navOn: '/ui-prices' }));
// Butikkens hukommelsestillæg pr. vare, og hvornår det forsvinder
router.get('/ui-prices/surcharge', SALES, (req, res) => res.render('uisurcharge', { title: 'Hukommelsestillæg', ...UI.surcharges(), UI, navOn: '/ui-prices' }));
router.get('/ui-prices/:id', SALES, (req, res) => {
  const p = UI.get(req.params.id);
  if (!p) return res.status(404).render('error', { title: 'Ikke fundet', message: 'Varen findes ikke.' });
  res.render('uiprice', { title: p.name, p, hist: UI.history(p.id), UI, navOn: '/ui-prices', robot: PW.get(req.user.id, p.id),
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
  const ids = (cat === 'nyheder' ? UI.newest(UI.list({ q, show })) : UI.list({ q, cat, show })).map((p) => p.id);
  UI.carry(ids, on);
  audit(req.user.id, 'uistore.updated', null, `${ids.length} varer ${on ? 'føres' : 'føres ikke'}${q || cat ? ` (${[cat, q].filter(Boolean).join(', ')})` : ''}`, req.ip);
  flash(req, 'ok', on ? `${ids.length} varer føres nu.` : `${ids.length} varer føres ikke længere. Du finder dem under Varer, vi ikke fører.`);
  res.redirect('/ui-prices');
});
router.post('/ui-prices/:id/robot', SALES, (req, res) => {
  const p = UI.get(req.params.id);
  if (!p) return res.redirect('/ui-prices');
  try {
    const reached = PW.save(req.user.id, p, req.body);
    audit(req.user.id, 'uistore.robot', null, `${p.sku}, grænse ${PW.get(req.user.id, p.id).target} kr.`, req.ip);
    flash(req, 'ok', reached ? 'Prisrobotten er gemt. Prisen er allerede nået, så du får først en mail ved et yderligere fald.' : 'Prisrobotten er gemt. Du får en mail, når prisen når din grænse.');
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect(`/ui-prices/${p.id}#robot`);
});
router.post('/ui-prices/:id/robot/delete', SALES, (req, res) => {
  if (PW.remove(req.user.id, req.params.id)) flash(req, 'ok', 'Prisrobotten er slettet.');
  res.redirect(req.body.back === 'list' ? '/ui-prices/robots' : `/ui-prices/${Number(req.params.id) || ''}#robot`);
});
router.post('/ui-prices/:id/carry', SALES, (req, res) => {
  const p = UI.get(req.params.id);
  if (!p) return res.status(404).json({ error: 'Varen findes ikke.' });
  UI.carry([p.id], req.body.on === '1');
  audit(req.user.id, 'uistore.updated', null, `${p.sku} ${req.body.on === '1' ? 'føres' : 'føres ikke'}`, req.ip);
  res.json({ ok: true });
});
// Avancen og sælgernes grænse sættes af dem, der må godkende tilbud
router.post('/ui-prices/settings', SALES, (req, res) => {
  if (!canApprove(req.user)) return res.status(403).render('error', { title: 'Ingen adgang', message: 'Du kan ikke rette avancen.' });
  const num = (v) => { const t = String(v ?? '').trim(); return t === '' ? NaN : Number(t.replace(',', '.')); };
  const markup = num(req.body.markup), min = num(req.body.min_markup), rate = num(req.body.eur_rate);
  if (!(markup >= 0 && markup <= 500) || !(min >= 0 && min <= markup) || !(rate >= 1 && rate <= 20)) { flash(req, 'error', 'Avancen skal være 0-500 %, den laveste avance højst det samme, og eurokursen et tal som 7,46.'); return res.redirect('/ui-prices#indstillinger'); }
  setSetting('uistore.markup', String(markup)); setSetting('quote_min_markup', String(min)); setSetting('uistore.eur_rate', String(rate)); setSetting('uistore.auto', [].concat(req.body.auto).pop() === '1' ? '1' : '0');
  audit(req.user.id, 'uistore.updated', null, `avance ${markup} %, laveste avance ${min} %, eurokurs ${rate}`, req.ip);
  flash(req, 'ok', 'Indstillingerne er gemt.');
  res.redirect('/ui-prices');
});

module.exports = router;
