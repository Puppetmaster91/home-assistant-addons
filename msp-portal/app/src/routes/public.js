const router = require('express').Router();
const { db, getSettings } = require('../db');
const PKG = require('../packages');
const { is } = require('../auth');

const W = require('../website');
const path = require('path');
const fs = require('fs');
function renderPage(req, res, page) {
  const canEdit = !!req.user?.perms?.has('website');
  if (!page || (!page.published && !canEdit)) return res.status(404).render('error', { title: 'Ikke fundet', message: 'Siden findes ikke.' });
  res.render('page', { title: page.is_home ? getSettings().company_name : page.title, page, blocks: W.blocks(page.id), W, sent: req.query.sent, pagePath: W.url(page), canEdit });
}
router.get('/', (req, res) => {
  if (req.user) return res.redirect(req.user.role === 'customer' ? '/portal' : is(req.user, 'director', 'sales', 'support') ? '/dashboard' : is(req.user, 'hr') ? '/staff' : '/calendar');
  renderPage(req, res, W.home());
});
router.get('/side/:slug', (req, res) => renderPage(req, res, db.prepare('SELECT * FROM site_pages WHERE slug=?').get(req.params.slug)));
// Billeder til hjemmesiden (kun filnavne, portalen selv har lavet)
router.get('/site-media/:file', (req, res) => {
  if (!/^[a-f0-9]{32}\.(png|jpe?g|webp|gif)$/.test(req.params.file)) return res.status(404).end();
  const f = path.join(W.MEDIA, req.params.file);
  if (!fs.existsSync(f)) return res.status(404).end();
  res.set('Cache-Control', 'public, max-age=86400').set('X-Content-Type-Options', 'nosniff').sendFile(f);
});

// Kontaktformular (med simpel honeypot + rate limit pr. session)
router.post('/contact', (req, res) => {
  const { name, email, phone, company, message, website } = req.body;
  const back = /^\/(?!\/)[a-z0-9/_-]*$/.test(req.body.back || '') ? req.body.back : '/';
  if (website) return res.redirect(back + '?sent=1#kontakt'); // bot
  const last = req.session.lastContact || 0;
  if (Date.now() - last < 60e3) return res.redirect(back + '?sent=1#kontakt');
  if (!name || !email || !message || message.length > 5000) return res.redirect(back + '?sent=0#kontakt');
  db.prepare('INSERT INTO contact_requests(name,email,phone,company,message) VALUES (?,?,?,?,?)').run(name.slice(0, 200), email.slice(0, 200), (phone || '').slice(0, 50), (company || '').slice(0, 200), message);
  req.session.lastContact = Date.now();
  res.redirect(back + '?sent=1#kontakt');
});

// Prisberegner på forsiden (pakker til fast månedspris, som vises på hjemmesiden)
router.get('/api/price', (req, res) => {
  if (getSettings().pub_prices === '0') return res.status(404).json({ error: 'Priser er skjult' });
  const p = PKG.list().find((x) => x.key === String(req.query.pkg || 'drift') && x.active && x.public && x.billing === 'monthly');
  if (!p) return res.status(404).json({ error: 'Pakken findes ikke' });
  res.json({ price: PKG.price(p, String(req.query.size || 'small'), Number(req.query.km) || 0) });
});

module.exports = router;
