// Service worker: gør portalen installerbar og viser en forklaring, når den ikke kan nås.
// Sider med kundedata gemmes aldrig på telefonen; kun offline-siden ligger i cachen.
const CACHE = 'msp-__VERSION__', OFFLINE = '/static/offline.html';
self.addEventListener('install', (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.add(new Request(OFFLINE, { cache: 'reload' }))).then(() => self.skipWaiting())); });
self.addEventListener('activate', (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('msp-') && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())); });
const offline = async (r) => (await caches.match(OFFLINE)) || r || Response.error();
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate' || e.request.method !== 'GET') return;
  // Portalens egne svar har X-MSP-Portal. 403 eller 5xx uden den kommer fra proxyen (afvist netværk eller portal nede)
  e.respondWith(fetch(e.request).then((r) => ([403, 502, 503, 504].includes(r.status) && !r.headers.get('X-MSP-Portal') ? offline(r) : r)).catch(() => offline()));
});
// Notifikationer fra src/webpush.js. Samme tag erstatter den forrige besked (alarm → løst)
self.addEventListener('push', (e) => {
  let m = {}; try { m = e.data.json(); } catch { /* tom besked */ }
  e.waitUntil(self.registration.showNotification(m.title || 'MSP-portal', { body: m.body || '', tag: m.tag || 'msp', renotify: true, icon: '/static/icons/icon-192.png', badge: '/static/icons/badge-96.png', data: { url: m.url || '/app' } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const u = new URL(e.notification.data?.url || '/app', self.location.origin), url = u.origin === self.location.origin ? u.href : self.location.origin + '/app';
  // Altid et nyt vindue eller appens eget: en åben side kan have en halvt udfyldt formular
  e.waitUntil(self.clients.openWindow(url));
});
