const express = require('express');
const session = require('express-session');
const SqliteStore = require('better-sqlite3-session-store')(session);
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const { db, getSettings, DATA_DIR } = require('./db');
const lib = require('./lib');
require('./status');
require('./recurring');
require('./templates'); // svarbiblioteket til sager
require('./notify');
require('./webpush');
require('./monitors');
require('./kb');
require('./omada');
const unifi = require('./unifi');
require('./topology'); // kolonner til "forbundet via" (enhedernes topologi)
const U = require('./users');
const shop = require('./shop');
const ai = require('./ai');
const hr = require('./hr');
hr.seedDemo();
const OT = require('./overtime');
const rbac = require('./rbac');
require('./custcode');
require('./mileage');
require('./vault'); // boksen med kunders adgangskoder (tabel + evt. oplåsning fra nøglefil)
const DEV = require('./devices');
const PWA = require('./pwa');
const { is, may } = require('./auth');
OT.seedDemo();

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));
app.set('trust proxy', 'loopback, linklocal, uniquelocal'); // bag Nginx Proxy Manager på lokalnettet
app.disable('x-powered-by');

app.use(PWA.router); // app-manifest og service worker: uden session, så de altid kan hentes
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(express.json({ limit: '1mb' }));
app.use('/static', express.static(path.join(__dirname, '..', 'public')));

const sessDb = new Database(path.join(DATA_DIR, 'sessions.db'));
// Probe-API og installation: ingen session, ingen CSRF (nøgle pr. probe)
app.use(require('./routes/monitors').api);
app.use(session({
  store: new SqliteStore({ client: sessDb, expired: { clear: true, intervalMs: 15 * 60e3 } }),
  secret: process.env.SESSION_SECRET || 'skift-mig-' + crypto.randomBytes(8).toString('hex'),
  resave: false, saveUninitialized: false, rolling: true, name: 'msp.sid', // rolling: 12 timer fra sidste aktivitet, ikke fra login
  cookie: { httpOnly: true, sameSite: 'lax', // 'auto': sikker cookie over HTTPS (via proxy), almindelig cookie ved direkte http://ip:port
    secure: process.env.COOKIE_SECURE === 'false' ? false : 'auto', maxAge: 12 * 3600e3 },
}));

// Sikkerhedsheadere
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'same-origin');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  next();
});

// CSRF-token pr. session (tjekkes på alle POST)
app.use((req, res, next) => {
  if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
  res.locals.csrf = req.session.csrf;
  if (req.method === 'POST') {
    const t = req.body?._csrf || req.get('x-csrf-token') || req.query._csrf;
    if (t !== req.session.csrf) {
      const why = !req.session.userId ? 'ikke logget ind (udløbet session)' : !t ? 'intet token' : 'forkert token';
      console.log(`CSRF afvist: ${req.method} ${req.path} – ${why}`);
      // Udløbet session (fx en fane, der har stået åben natten over): send til login i stedet for en blindgyde
      if (!req.session.userId && req.accepts('html') && !req.get('x-csrf-token')) {
        let back = '';
        try { const r = new URL(req.get('referer') || ''); if (r.host === req.get('host') && r.pathname !== '/login') back = r.pathname + r.search; } catch { /* ingen henviser */ }
        return res.redirect(303, '/login?expired=1' + (back ? '&next=' + encodeURIComponent(back) : ''));
      }
      return res.status(403).send('Ugyldig formular (CSRF). Gå tilbage og prøv igen. Sker det hver gang, så tjek at browseren tillader cookies, og at du bruger samme adresse hele vejen (enten domænet eller IP-adressen).');
    }
  }
  next();
});
// Friskt token til åbne sider (fx efter nyt login i en anden fane), så formularer ikke afvises
app.get('/csrf', (req, res) => { res.set('Cache-Control', 'no-store'); res.json({ token: req.session.csrf, user: !!(req.session.userId && req.session.twofaOk) }); });

// Bruger + fælles skabelon-data
app.use((req, res, next) => {
  const u = req.session.userId ? db.prepare('SELECT * FROM users WHERE id=? AND deleted_at IS NULL').get(req.session.userId) : null;
  // Sessionen gælder kun, hvis brugeren stadig må logge ind og ikke er logget ud overalt
  const valid = u && U.canLogin(u) && (req.session.sv ?? 1) === u.session_version;
  req.user = valid && req.session.twofaOk ? u : null;
  if (req.user) { const R = rbac.resolve(req.user); Object.assign(req.user, { areas: R.areas, perms: R.perms, roles: R.roles }); }
  Object.assign(res.locals, lib, { CASES: require('./cases'), COMPANY: require('./company'), DOCS: require('./docdesign'), ATT: require('./attachments'), ASSET_V: PWA.VERSION, mailOn: require('./mail').on(),
    user: req.user, settings: getSettings(), path: req.path, flash: req.session.flash, query: req.query,
    unifiLive: unifi.isLive(), consoleUrl: unifi.consoleUrl, unifiAccess: unifi.accessState,
    can: (...roles) => is(req.user, ...roles), may: (p) => may(req.user, p), RB: rbac,
    aiFeature: ai.on(), ldapOn: require('./ldap').on(), shopOn: shop.on(), DAYS_OFF: hr.DAYS_OFF, DEVTYPES: DEV.TYPES, RNK: require('./renewals'), SLA: require('./sla'), PUSH: require('./webpush'), siteNav: require('./website').nav(),
  });
  delete req.session.flash;
  // Kræv 2FA, når det er slået til under Indstillinger: 1 = medarbejdere, all = også kundelogins
  res.locals.must2fa = U.must2fa(req.user, res.locals.settings);
  if (res.locals.must2fa && !req.user.totp_enabled && !/^\/(profile|logout|static|site-media)/.test(req.path)) {
    req.session.flash = { type: 'error', msg: 'Slå to-faktor til for at fortsætte. Det er et krav for at bruge portalen.' };
    return res.redirect('/profile');
  }
  // Midlertidig adgangskode skal skiftes, før man kan bruge portalen
  if (req.user?.must_change && !/^\/(profile|logout|static|user-docs)/.test(req.path)) {
    req.session.flash = { type: 'error', msg: 'Vælg din egen adgangskode, før du fortsætter.' };
    return res.redirect('/profile');
  }
  if (req.user?.role === 'customer') res.locals.kbPortal = db.prepare("SELECT 1 FROM kb_articles WHERE visibility='customer' AND (customer_id IS NULL OR customer_id=?) LIMIT 1").get(req.user.customer_id);
  if (may(req.user, 'settings')) { const h = require('./backup').health(); if (h.warn) res.locals.backupBad = h.problems; }
  if (req.user && req.user.role !== 'customer') {
    res.locals.openAlerts = db.prepare('SELECT COUNT(*) c FROM alerts WHERE resolved_at IS NULL AND acknowledged_by IS NULL').get().c;
    res.locals.newContacts = db.prepare('SELECT COUNT(*) c FROM contact_requests WHERE handled=0').get().c;
    res.locals.monBad = db.prepare("SELECT COUNT(*) n FROM monitors WHERE enabled=1 AND state='crit'").get().n;
    res.locals.openStatus = db.prepare('SELECT COUNT(*) n FROM status_posts WHERE resolved_at IS NULL').get().n;
    if (is(req.user, 'director', 'support')) res.locals.slaBad = require('./sla').badCount();
    if (may(req.user, 'billing')) res.locals.ecoBad = require('./economy').badCount();
    if (is(req.user, 'director', 'sales') && require('./quotes').canApprove(req.user)) res.locals.quotesToApprove = require('./quotes').pendingApprovals();
    res.locals.newOrders = db.prepare("SELECT COUNT(*) c FROM orders WHERE status='new'").get().c;
    const c = hr.ctx();
    res.locals.isLeader = is(req.user, 'director', 'hr') || c.below(req.user.id).length > 0;
    res.locals.hasOncall = c.depts.some((d) => d.has_oncall);
    res.locals.leaveToDecide = [...db.prepare("SELECT user_id FROM leave_requests WHERE status='pending'").all(), ...db.prepare("SELECT user_id FROM vacation_transfers WHERE status='pending'").all()].filter((r) => hr.canDecide(req.user, r, c)).length;
    const mine = c.users.filter((x) => c.managerOf(x.id) === req.user.id).map((x) => x.id);
    res.locals.calToDecide = mine.length ? db.prepare(`SELECT (SELECT COUNT(*) FROM overtime WHERE status='pending' AND user_id IN (${mine.join(',')})) + (SELECT COUNT(*) FROM payouts WHERE status='pending' AND user_id IN (${mine.join(',')})) n`).get().n : 0;
    res.locals.kmToDecide = mine.length ? db.prepare(`SELECT COUNT(*) n FROM mileage WHERE status='pending' AND user_id IN (${mine.join(',')})`).get().n : 0;
    res.locals.payrollTodo = may(req.user, 'payroll') ? db.prepare("SELECT (SELECT COUNT(*) FROM payouts WHERE status='approved') + (SELECT COUNT(DISTINCT user_id) FROM mileage WHERE status='approved' AND amount>0) n").get().n : 0;
    res.locals.hrRequests = is(req.user, 'director', 'hr') ? db.prepare("SELECT COUNT(*) n FROM hr_requests WHERE status='pending'").get().n : 0;
  }
  next();
});

// Sprog (dansk/engelsk): ?lang=en skifter og huskes på brugeren
app.use(require('./i18n').middleware(() => getSettings().default_lang, (id, l) => db.prepare('UPDATE users SET lang=? WHERE id=?').run(l, id)));

// Ændringer i ferie, overarbejde og vagter sendes hurtigt videre til medarbejdernes kalendere
app.use((req, res, next) => {
  if (req.method === 'POST' && /^\/(leave|overtime|oncall|calendar\/sync)/.test(req.path)) res.on('finish', () => require('./calsync').nudge());
  next();
});
app.use(require('./routes/files'));
app.use(require('./routes/public'));
app.use(require('./routes/auth'));
app.use(require('./routes/users'));
app.use(require('./routes/roles'));
app.use(require('./routes/website'));
app.use(require('./routes/hr'));
app.use(require('./routes/calendar'));
app.use(require('./routes/mileage'));
app.use(require('./routes/shop'));
app.use(require('./routes/sites'));
app.use(require('./routes/renewals'));
app.use(require('./routes/uistore'));
app.use(require('./routes/products'));
app.use(require('./routes/recurring'));
app.use(require('./routes/templates'));
app.use(require('./routes/kb'));
app.use(require('./routes/status'));
app.use(require('./routes/monitors').router);
app.use(require('./routes/audit'));
app.use(require('./routes/push'));
app.use(require('./routes/admin'));
app.use(require('./routes/tickets'));
app.use(require('./routes/sales'));
app.use(require('./routes/billing'));
app.use(require('./routes/vault'));
app.use(require('./routes/portal'));

app.use((req, res) => res.status(404).render('error', { title: 'Ikke fundet', message: 'Siden findes ikke.' }));
app.use((err, req, res, next) => {
  console.error(err);
  res.status(err.status || 500).render('error', { title: 'Fejl', message: err.expose ? err.message : 'Der skete en fejl.' });
});

// Baggrundsjob: synk enheder + udløb adgang
// Intervallet læses hver gang, så en ændring i portalen virker uden genstart
const { cfg } = require('./config');
let lastSync = 0;
async function tick() {
  try { DEV.fill(); } catch (e) { console.error('Enheds-fejl:', e.message); }
  require('./backup').tick();
  require('./renewals').tick();
  require('./uistore').tick().catch((e) => console.error('UniFi-priser:', e.message));
  require('./pricewatch').tick().catch((e) => console.error('Prisrobot:', e.message));
  require('./recurring').tick();
  require('./billing').tick();
  require('./xpay').tick();
  require('./report').tick();
  try { require('./sla').tick(); } catch (e) { console.error('SLA-fejl:', e.message); }
  require('./extalerts').tick();
  require('./calsync').tick();
  require('./netbox').tick();
  lib.expireGrants();
  try { require('./alarms').sweep(); } catch (e) { console.error('Alarm-fejl:', e.message); }
  try { require('./users').lifecycle(); } catch (e) { console.error('Brugerjob-fejl:', e.message); }
  require('./mtr').tick().catch((e) => console.error('MTR-fejl:', e.message)); // kører for sig selv
  require('./mail').poll().catch((e) => console.error('Mail-fejl:', e.message));
  const every = Math.max(1, Number(cfg('sync_interval_minutes')) || 5) * 60e3;
  if (Date.now() - lastSync < every) return;
  lastSync = Date.now();
  try { await unifi.sync(); } catch (e) { console.error('Sync-fejl:', e.message); }
  require('./topology').syncUnifi().catch((e) => console.error('Topologi-fejl:', e.message)); // højst hver time pr. kunde
  try { await require('./omada').sync(); } catch (e) { console.error('Omada-fejl:', e.message); }
}
setInterval(tick, 60e3);
// Overvågningens checks kører med deres eget interval (ned til 30 sekunder)
setInterval(() => { try { require('./monitors').tick(); } catch (e) { console.error('Overvågnings-fejl:', e.message); } }, 10e3);
// Kritiske incidents giver besked på SMS/push (tjekkes hvert 15. sekund)
setInterval(() => require('./notify').tick(), 15e3);
// Notifikationer i appen: nye sager og alarmer
setInterval(() => { try { require('./webpush').tick(); } catch (e) { console.error('Push-fejl:', e.message); } }, 10e3);
setTimeout(tick, 5000);

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`MSP-portal kører på http://localhost:${PORT} (UniFi: ${unifi.isLive() ? 'live' : 'demo-data'})`));
