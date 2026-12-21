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
