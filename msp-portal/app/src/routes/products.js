// Egne produkter (/products) og søgning i alt udstyr til tilbud (/products/search)
const router = require('express').Router();
const { audit } = require('../db');
const P = require('../ownproducts');
const { requireRole, flash } = require('../auth');

const SALES = requireRole('director', 'sales');
const page = (req, res, form, edit) => res.render('products', { title: 'Egne produkter', navOn: '/ui-prices', q: String(req.query.q || '').trim().slice(0, 100), items: P.list({ q: String(req.query.q || '').slice(0, 100), all: true }), form, edit, cats: P.categories(), P });

router.get('/products', SALES, (req, res) => { const e = req.query.edit && P.get(req.query.edit); page(req, res, e || {}, e ? e.id : null); });
router.get('/products/search', SALES, (req, res) => res.set('Cache-Control', 'no-store').json(P.search(String(req.query.q || '').slice(0, 100))));
router.post(['/products', '/products/:id'], SALES, (req, res) => {
  const old = req.params.id ? P.get(req.params.id) : null;
  if (req.params.id && !old) { flash(req, 'error', 'Produktet findes ikke.'); return res.redirect('/products'); }
  try {
    const now = P.get(P.save(req.body, old?.id));
    const what = old ? Object.entries(P.LABELS).filter(([k]) => old[k] !== now[k]).map(([k, l]) => (['cost', 'price', 'active'].includes(k) ? `${l}: ${old[k] ?? 'tom'} → ${now[k] ?? 'tom'}` : l)).join(', ') : 'oprettet';
    audit(req.user.id, 'product.saved', null, `${now.name}${what ? `: ${what}` : ''}`, req.ip);
    flash(req, 'ok', old ? 'Produktet er gemt.' : 'Produktet er oprettet. Du kan nu finde det på tilbud.');
    res.redirect('/products');
  } catch (e) { // vis formularen igen med det, der blev skrevet
    res.locals.flash = { type: 'error', msg: e.message };
    page(req, res.status(400), req.body, old?.id || null);
  }
});
router.post('/products/:id/remove', SALES, (req, res) => {
  const p = P.get(req.params.id);
  if (p && P.remove(p.id)) { audit(req.user.id, 'product.deleted', null, p.name, req.ip); flash(req, 'ok', 'Produktet er slettet. Tilbud, det allerede står på, ændres ikke.'); }
  res.redirect('/products');
});

module.exports = router;
