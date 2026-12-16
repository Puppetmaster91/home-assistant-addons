const router = require('express').Router();
const bcrypt = require('bcryptjs');
const QRCode = require('qrcode');
const otp = require('otplib');
const { db, audit, getSettings } = require('../db');
const { requireLogin, flash } = require('../auth');

const attempts = new Map(); // simpel brute-force-beskyttelse pr. IP
function limited(ip) {
  const a = attempts.get(ip) || { n: 0, t: Date.now() };
  if (Date.now() - a.t > 15 * 60e3) { a.n = 0; a.t = Date.now(); }
  return a;
}

router.get('/login', (req, res) => {
  if (req.user) return res.redirect('/');
  res.render('login', { title: 'Log ind', error: null, next: req.query.next || '', demo: process.env.SEED_DEMO !== 'false' });
});

router.post('/login', (req, res) => {
  const a = limited(req.ip);
  if (a.n >= 10) return res.render('login', { title: 'Log ind', error: 'For mange forsøg. Vent 15 minutter.', next: '', demo: false });
  const u = db.prepare('SELECT * FROM users WHERE email=? AND active=1').get((req.body.email || '').trim().toLowerCase());
  if (!u || !bcrypt.compareSync(req.body.password || '', u.password_hash)) {
    a.n++; attempts.set(req.ip, a);
    audit(u?.id, 'login.failed', null, req.body.email, req.ip);
    return res.render('login', { title: 'Log ind', error: 'Forkert e-mail eller adgangskode.', next: req.body.next || '', demo: process.env.SEED_DEMO !== 'false' });
  }
  const nextUrl = (req.body.next || '').startsWith('/') && !req.body.next.startsWith('//') ? req.body.next : '/';
  req.session.regenerate(() => {
    req.session.userId = u.id;
    req.session.twofaOk = !u.totp_enabled;
    req.session.next = nextUrl;
    if (u.totp_enabled) return res.redirect('/login/2fa');
    audit(u.id, 'login', u.customer_id, null, req.ip);
    res.redirect(nextUrl);
  });
});

router.get('/login/2fa', (req, res) => {
  if (!req.session.userId) return res.redirect('/login');
  res.render('login2fa', { title: 'To-faktor', error: null });
});
router.post('/login/2fa', (req, res) => {
  const u = req.session.userId && db.prepare('SELECT * FROM users WHERE id=?').get(req.session.userId);
  if (!u) return res.redirect('/login');
  const ok = otp.verifySync({ secret: u.totp_secret, token: String(req.body.code || '').replace(/\s/g, '') }).valid;
  if (!ok) { audit(u.id, 'login.2fa_failed', null, null, req.ip); return res.render('login2fa', { title: 'To-faktor', error: 'Forkert kode.' }); }
  req.session.twofaOk = true;
  audit(u.id, 'login', u.customer_id, '2FA', req.ip);
  res.redirect(req.session.next || '/');
});

router.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

// Profil + 2FA-opsætning
router.get('/profile', requireLogin, async (req, res) => {
  let qr = null, secret = null;
  if (!req.user.totp_enabled) {
    secret = req.session.pendingTotp || otp.generateSecret();
    req.session.pendingTotp = secret;
    qr = await QRCode.toDataURL(otp.generateURI({ issuer: getSettings().company_name, label: req.user.email, secret }));
  }
  res.render('profile', { title: 'Min profil', qr, secret });
});
router.post('/profile/2fa/enable', requireLogin, (req, res) => {
  const secret = req.session.pendingTotp;
  if (!secret || !otp.verifySync({ secret, token: String(req.body.code || '').replace(/\s/g, '') }).valid) {
    flash(req, 'error', 'Koden passede ikke. Prøv igen.');
    return res.redirect('/profile');
  }
  db.prepare('UPDATE users SET totp_secret=?, totp_enabled=1 WHERE id=?').run(secret, req.user.id);
  delete req.session.pendingTotp;
  audit(req.user.id, '2fa.enabled', null, null, req.ip);
  flash(req, 'ok', 'To-faktor er slået til.');
  res.redirect('/profile');
});
router.post('/profile/2fa/disable', requireLogin, (req, res) => {
  if (!otp.verifySync({ secret: req.user.totp_secret, token: String(req.body.code || '') }).valid) {
    flash(req, 'error', 'Forkert kode.'); return res.redirect('/profile');
  }
  db.prepare('UPDATE users SET totp_secret=NULL, totp_enabled=0 WHERE id=?').run(req.user.id);
  audit(req.user.id, '2fa.disabled', null, null, req.ip);
  flash(req, 'ok', 'To-faktor er slået fra.');
  res.redirect('/profile');
});
router.post('/profile/password', requireLogin, (req, res) => {
  const { current, password } = req.body;
  if (!bcrypt.compareSync(current || '', req.user.password_hash) || !password || password.length < 10) {
    flash(req, 'error', 'Nuværende adgangskode er forkert, eller den nye er under 10 tegn.');
    return res.redirect('/profile');
  }
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(password, 10), req.user.id);
  audit(req.user.id, 'password.changed', null, null, req.ip);
  flash(req, 'ok', 'Adgangskoden er skiftet.');
  res.redirect('/profile');
});

module.exports = router;
