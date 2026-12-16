#!/usr/bin/env node
// MSP-probe: kører hos kunden, henter sine checks fra portalen og sender resultaterne tilbage over HTTPS.
// Kun udgående forbindelser. Proben poller adresser på sit eget lokale net, så overlappende IP-net hos kunderne er ikke et problem.
// Miljø: PORTAL (fx https://portal.dit-domæne.dk) og TOKEN (vises, når proben oprettes i portalen).
'use strict';
const os = require('os');
let C; try { C = require('./checks'); } catch { C = require('../src/checks'); }

const PORTAL = String(process.env.PORTAL || '').replace(/\/$/, ''), TOKEN = process.env.TOKEN || '';
const VERSION = '1.0.' + C.VERSION;
if (!/^https?:\/\//.test(PORTAL) || !TOKEN) { console.error('Sæt PORTAL og TOKEN.'); process.exit(1); }
const log = (...a) => console.log(new Date().toISOString(), ...a);

let checks = new Map(), queue = [], next = new Map(), running = 0;
const MAX_QUEUE = 5000, CONCURRENCY = Number(process.env.CONCURRENCY) || 20;

async function api(path, body) {
  const r = await fetch(PORTAL + path, {
    method: body ? 'POST' : 'GET', signal: AbortSignal.timeout(20000),
    headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json', 'X-Probe-Version': VERSION, 'X-Probe-Host': os.hostname() },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401) { log('Portalen afviser nøglen (401). Er proben slettet eller nøglen fornyet?'); throw new Error('401'); }
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
async function sync() {
  try {
    const cfg = await api('/api/probe/v1/config');
    const fresh = new Map(cfg.checks.map((c) => [c.id, c]));
    for (const id of fresh.keys()) if (!next.has(id)) next.set(id, Date.now() + Math.random() * 5000); // spred starten
    for (const id of [...next.keys()]) if (!fresh.has(id)) next.delete(id);
    for (const [id, c] of fresh) { const old = checks.get(id); if (old && JSON.stringify(old) !== JSON.stringify(c)) next.set(id, Date.now()); }
    checks = fresh;
    if (cfg.runNow) for (const id of cfg.runNow) if (checks.has(id)) next.set(id, Date.now());
  } catch (e) { log('Kan ikke hente checks:', e.message); }
}
async function flush() {
  if (!queue.length) return;
  const batch = queue.slice(0, 500);
  try { await api('/api/probe/v1/results', { results: batch }); queue = queue.slice(batch.length); }
  catch (e) { log(`Kan ikke sende ${queue.length} resultater, prøver igen:`, e.message); }
}
function loop() {
  const t = Date.now();
  for (const [id, at] of next) {
    if (at > t || running >= CONCURRENCY) continue;
    const c = checks.get(id); if (!c) continue;
    next.set(id, t + c.interval_s * 1000); running++;
    C.run(c).then((r) => { queue.push({ id, ...r }); if (queue.length > MAX_QUEUE) queue = queue.slice(-MAX_QUEUE); })
      .catch((e) => log('Check fejlede:', e.message)).finally(() => { running--; });
  }
}
log(`MSP-probe ${VERSION} starter mod ${PORTAL}`);
sync().then(() => log(`${checks.size} checks hentet`));
setInterval(sync, 30000);
setInterval(flush, 10000);
setInterval(loop, 1000);
process.on('SIGTERM', async () => { await flush(); process.exit(0); });
