// Portalen som app på telefonen: manifest, service worker (public/sw.js) og versionen på statiske filer.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { getSettings } = require('./db');

const PUB = path.join(__dirname, '..', 'public');
const read = (f) => fs.readFileSync(path.join(PUB, f), 'utf8');
// Skifter, når filerne ændres, så hverken telefonen eller proxyen bruger en gammel udgave
const VERSION = crypto.createHash('sha256').update(read('style.css') + read('push.js') + read('sw.js') + read('offline.html')).digest('hex').slice(0, 10);
const SW = read('sw.js').replace('__VERSION__', VERSION);

const router = require('express').Router();
router.use((req, res, next) => { res.set('X-MSP-Portal', '1'); next(); });
router.get('/manifest.webmanifest', (req, res) => {
  const s = getSettings(), en = s.default_lang === 'en', t = (da, e) => (en ? e : da), name = s.company_name || 'MSP-portal';
  res.set('Cache-Control', 'no-cache').type('application/manifest+json').send(JSON.stringify({
    id: '/app', start_url: '/app', scope: '/', display: 'standalone', lang: en ? 'en' : 'da', name, short_name: name.length > 12 ? name.split(' ')[0].slice(0, 12) : name,
    background_color: '#f4f6f9', theme_color: '#151b26',
    icons: [{ src: '/static/icons/icon-192.png', sizes: '192x192', type: 'image/png' }, { src: '/static/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/static/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' }],
    shortcuts: [{ name: t('Registrér tid', 'Log time'), url: '/app?f=time' }, { name: t('Registrér kørsel', 'Log mileage'), url: '/app?f=km' }, { name: t('Registrér overarbejde', 'Log overtime'), url: '/app?f=ot' }],
  }));
});
router.get('/sw.js', (req, res) => { res.set('Cache-Control', 'no-cache').set('Service-Worker-Allowed', '/').type('text/javascript').send(SW); });

module.exports = { VERSION, router };
