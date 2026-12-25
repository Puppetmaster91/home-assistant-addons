const router = require('express').Router();
const bcrypt = require('bcryptjs');
const QRCode = require('qrcode');
const otp = require('otplib');
const { db, audit, getSettings } = require('../db');
const { requireLogin, flash } = require('../auth');
const U = require('../users');
const LDAP = require('../ldap');

const attempts = new Map(); // simpel brute-force-beskyttelse pr. IP
function limited(ip) {
  const a = attempts.get(ip) || { n: 0, t: Date.now() };
  if (Date.now() - a.t > 15 * 60e3) { a.n = 0; a.t = Date.now(); }
  return a;
}

router.get('/login', (req, res) => {
  if (req.user) return res.redirect('/');
  const error = req.query.expired ? 'Du var blevet logget ud, så formularen blev ikke gemt. Log ind og prøv igen.' : null;
  res.render('login', { title: 'Log ind', error, next: req.query.next || '', demo: process.env.SEED_DEMO !== 'false' });
});

router.post('/login', async (req, res) => {
  const a = limited(req.ip);
  if (a.n >= 10) return res.render('login', { title: 'Log ind', error: 'For mange forsøg. Vent 15 minutter.', next: '', demo: false });
  const input = String(req.body.email || '').trim().toLowerCase(), password = String(req.body.password || '');
  let u = db.prepare('SELECT * FROM users WHERE email=? AND deleted_at IS NULL').get(input);
  const fail = (msg) => res.render('login', { title: 'Log ind', error: msg, next: req.body.next || '', demo: process.env.SEED_DEMO !== 'false' });
  // AD/LDAP: for AD-brugere og ukendte brugernavne. Lokale brugere og kunder logger altid ind lokalt.
  if (LDAP.on() && input && (!u || u.auth_source === 'ldap')) {
    let r = null;
    try { r = await LDAP.login(input, password); } catch (e) {
      if (!e.expose) console.error('LDAP-fejl:', e.message);
      a.n++; attempts.set(req.ip, a);
      audit(u?.id, 'login.failed', null, `${input} (AD: ${e.expose ? e.message : 'fejl'})`, req.ip);
      return fail(e.expose ? e.message : 'Kunne ikke kontakte AD. Prøv igen om lidt.');
    }
    if (r?.error) { a.n++; attempts.set(req.ip, a); audit(u?.id, 'login.denied', null, `${input}: ${r.error}`, req.ip); return fail(r.error); }
    if (!r) { a.n++; attempts.set(req.ip, a); audit(u?.id, 'login.failed', null, input + ' (AD)', req.ip); return fail('Forkert brugernavn eller adgangskode.'); }
    u = r.user;
  } else if (!u || u.auth_source === 'ldap' || !bcrypt.compareSync(password, u.password_hash)) {
    a.n++; attempts.set(req.ip, a);
    if (u && u.auth_source !== 'ldap' && U.canLogin(u)) {
      const n = u.failed_logins + 1;
      db.prepare('UPDATE users SET failed_logins=?, locked=? WHERE id=?').run(n, n >= 5 ? 1 : 0, u.id);
      if (n >= 5) U.log(null, u, 'user.locked', '5 fejlede loginforsøg', req.ip);
    }
    audit(u?.id, 'login.failed', null, req.body.email, req.ip);
    return fail(u?.auth_source === 'ldap' ? 'Log ind med din AD-bruger. AD-login er slået fra lige nu.' : 'Forkert e-mail eller adgangskode.');
  }
  const st = U.status(u);
  if (st !== 'active') {
    audit(u.id, 'login.denied', null, st, req.ip);
    return fail(st === 'locked' ? 'Kontoen er låst efter for mange forkerte forsøg. Kontakt os for at få den låst op.' : st === 'future' ? 'Din konto er ikke aktiv endnu.' : 'Kontoen er ikke aktiv. Kontakt os, hvis det er en fejl.');
  }
  db.prepare("UPDATE users SET failed_logins=0, last_login=datetime('now'), last_ip=? WHERE id=?").run(req.ip, u.id);
  const nextUrl = (req.body.next || '').startsWith('/') && !req.body.next.startsWith('//') ? req.body.next : '/';
  req.session.regenerate(() => {
    req.session.userId = u.id;
    req.session.sv = u.session_version;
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
  // Tæller pr. bruger, så koden ikke kan gættes ved at logge ind igen eller skifte adresse
  const a = limited('2fa:' + u.id);
  if (a.n >= 5) return res.render('login2fa', { title: 'To-faktor', error: 'For mange forsøg. Vent 15 minutter.' });
  const ok = otp.verifySync({ secret: u.totp_secret, token: String(req.body.code || '').replace(/\s/g, '') }).valid;
  if (!ok) { a.n++; attempts.set('2fa:' + u.id, a); audit(u.id, 'login.2fa_failed', null, null, req.ip); return res.render('login2fa', { title: 'To-faktor', error: 'Forkert kode.' }); }
  attempts.delete('2fa:' + u.id);
  req.session.twofaOk = true;
  audit(u.id, 'login', u.customer_id, '2FA', req.ip);
  res.redirect(req.session.next || '/');
});

router.post('/logout', (req, res) => {
  require('../webpush').loggedOut(req); // ingen kundenavne på en telefon, der er logget ud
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
  const docs = db.prepare('SELECT * FROM user_documents WHERE user_id=? AND visible=1 ORDER BY created_at DESC').all(req.user.id);
  res.render('profile', { title: 'Min profil', qr, secret, docs, U, MAIL: require('../mail') });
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
  if (U.must2fa(req.user, getSettings())) { flash(req, 'error', 'To-faktor er et krav og kan ikke slås fra.'); return res.redirect('/profile'); }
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
  if (req.user.auth_source === 'ldap') { flash(req, 'error', 'Din adgangskode styres i Active Directory.'); return res.redirect('/profile'); }
  if (!bcrypt.compareSync(current || '', req.user.password_hash) || !password || password.length < 12) {
    flash(req, 'error', 'Nuværende adgangskode er forkert, eller den nye er under 12 tegn.');
    return res.redirect('/profile');
  }
  if (password !== req.body.password2) { flash(req, 'error', 'De to nye adgangskoder er ikke ens.'); return res.redirect('/profile'); }
  db.prepare("UPDATE users SET password_hash=?, must_change=0, pw_set_at=datetime('now') WHERE id=?").run(bcrypt.hashSync(password, 10), req.user.id);
  audit(req.user.id, 'password.changed', null, null, req.ip);
  flash(req, 'ok', 'Adgangskoden er skiftet.');
  res.redirect('/profile');
});

module.exports = router;
