const router = require('express').Router();
const { db, getSettings } = require('../db');
const { driftPrice } = require('../lib');
const { is } = require('../auth');

router.get('/', (req, res) => {
  if (req.user) return res.redirect(req.user.role === 'customer' ? '/portal' : is(req.user, 'director', 'sales', 'support') ? '/dashboard' : is(req.user, 'hr') ? '/staff' : '/calendar');
  const s = getSettings();
  res.render('landing', { title: s.company_name, sent: req.query.sent });
});

// Kontaktformular (med simpel honeypot + rate limit pr. session)
router.post('/contact', (req, res) => {
  const { name, email, phone, company, message, website } = req.body;
  if (website) return res.redirect('/?sent=1#kontakt'); // bot
  const last = req.session.lastContact || 0;
  if (Date.now() - last < 60e3) return res.redirect('/?sent=1#kontakt');
  if (!name || !email || !message || message.length > 5000) return res.redirect('/?sent=0#kontakt');
  db.prepare('INSERT INTO contact_requests(name,email,phone,company,message) VALUES (?,?,?,?,?)').run(name.slice(0, 200), email.slice(0, 200), (phone || '').slice(0, 50), (company || '').slice(0, 200), message);
  req.session.lastContact = Date.now();
  res.redirect('/?sent=1#kontakt');
});

// Prisberegner på forsiden (Drift)
router.get('/api/price', (req, res) => {
  if (getSettings().pub_prices === '0') return res.status(404).json({ error: 'Priser er skjult' });
  const p = driftPrice({ package: 'drift', network_size: req.query.size || 'small', distance_km: Number(req.query.km || 0) });
  res.json({ price: p });
});

module.exports = router;
