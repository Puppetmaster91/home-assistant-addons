const express = require('express');
const session = require('express-session');
const SqliteStore = require('better-sqlite3-session-store')(session);
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const { db, getSettings, DATA_DIR } = require('./db');
const lib = require('./lib');
const unifi = require('./unifi');

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));
app.set('trust proxy', 'loopback, linklocal, uniquelocal'); // bag Nginx Proxy Manager på lokalnettet
app.disable('x-powered-by');

app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(express.json({ limit: '1mb' }));
app.use('/static', express.static(path.join(__dirname, '..', 'public')));

const sessDb = new Database(path.join(DATA_DIR, 'sessions.db'));
app.use(session({
  store: new SqliteStore({ client: sessDb, expired: { clear: true, intervalMs: 15 * 60e3 } }),
  secret: process.env.SESSION_SECRET || 'skift-mig-' + crypto.randomBytes(8).toString('hex'),
  resave: false, saveUninitialized: false, name: 'msp.sid',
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
    if (t !== req.session.csrf) return res.status(403).send('Ugyldig formular (CSRF). Gå tilbage og prøv igen. Sker det hver gang, så tjek at browseren tillader cookies, og at du bruger samme adresse hele vejen (enten domænet eller IP-adressen).');
  }
  next();
});

// Bruger + fælles skabelon-data
app.use((req, res, next) => {
  const u = req.session.userId ? db.prepare('SELECT * FROM users WHERE id=? AND active=1').get(req.session.userId) : null;
  req.user = u && req.session.twofaOk ? u : null;
  Object.assign(res.locals, lib, {
    user: req.user, settings: getSettings(), path: req.path, flash: req.session.flash, query: req.query,
    unifiLive: unifi.isLive(), consoleUrl: unifi.consoleUrl,
    can: (...roles) => req.user && roles.includes(req.user.role),
  });
  delete req.session.flash;
  if (req.user && req.user.role !== 'customer') {
    res.locals.openAlerts = db.prepare('SELECT COUNT(*) c FROM alerts WHERE resolved_at IS NULL AND acknowledged_by IS NULL').get().c;
    res.locals.newContacts = db.prepare('SELECT COUNT(*) c FROM contact_requests WHERE handled=0').get().c;
  }
  next();
});

app.use(require('./routes/public'));
app.use(require('./routes/auth'));
app.use(require('./routes/admin'));
app.use(require('./routes/tickets'));
app.use(require('./routes/sales'));
app.use(require('./routes/billing'));
app.use(require('./routes/portal'));

app.use((req, res) => res.status(404).render('error', { title: 'Ikke fundet', message: 'Siden findes ikke.' }));
app.use((err, req, res, next) => {
  console.error(err);
  res.status(err.status || 500).render('error', { title: 'Fejl', message: err.expose ? err.message : 'Der skete en fejl.' });
});

// Baggrundsjob: synk enheder + udløb adgang
const SYNC_MIN = Number(process.env.SYNC_INTERVAL_MINUTES || 5);
async function tick() {
  try { await unifi.sync(); } catch (e) { console.error('Sync-fejl:', e.message); }
  lib.expireGrants();
}
setInterval(tick, SYNC_MIN * 60e3);
setTimeout(tick, 5000);

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`MSP-portal kører på http://localhost:${PORT} (UniFi: ${unifi.isLive() ? 'live' : 'demo-data'})`));
