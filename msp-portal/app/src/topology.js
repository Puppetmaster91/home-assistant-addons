// Topologi: hvilken enhed en enhed får forbindelse igennem (dens "forælder", fx switchen et kamera sidder i).
// Hentes automatisk fra UniFi Network (enhedens uplink og kablede klienters uplink) og fra Omada, og kan sættes manuelt.
// Bruges af alarmerne: går en switch ned, samles alarmerne for enhederne bag den i switchens incident.
const { db } = require('./db');

const cols = db.prepare('PRAGMA table_info(devices)').all().map((c) => c.name);
// parent_auto: fra UniFi/Omada · parent_id: valgt manuelt · parent_mode: auto | manual | none
for (const [n, d] of [['parent_auto', 'INTEGER'], ['parent_id', 'INTEGER'], ['parent_mode', "TEXT NOT NULL DEFAULT 'auto'"]]) if (!cols.includes(n)) db.exec(`ALTER TABLE devices ADD COLUMN ${n} ${d}`);

const MODES = ['auto', 'manual', 'none'];
const parentOf = (d) => (!d ? null : d.parent_mode === 'none' ? null : d.parent_mode === 'manual' ? d.parent_id || null : d.parent_auto || null);
const getDev = (id) => db.prepare('SELECT * FROM devices WHERE id=?').get(id);

// Forældrekæden opad (nærmeste først), med værn mod løkker
function ancestors(d) {
  const out = [], seen = new Set([d.id]);
  let p = parentOf(d);
  while (p && !seen.has(p) && out.length < 20) {
    const x = getDev(p);
    if (!x || x.customer_id !== d.customer_id) break;
    out.push(x); seen.add(x.id); p = parentOf(x);
  }
  return out;
}
// Den øverste enhed i kæden, der selv er offline: den, der "tager" de andre med sig ned
function rootCause(d) {
  let root = null;
  for (const a of ancestors(d)) if (a.status === 'offline') root = a;
  return root;
}
// Alle enheder bag en enhed (børn, børnebørn …)
function descendants(id, customerId) {
  const all = db.prepare('SELECT * FROM devices WHERE customer_id=?').all(customerId);
  const kids = new Map();
  for (const d of all) { const p = parentOf(d); if (p) { if (!kids.has(p)) kids.set(p, []); kids.get(p).push(d); } }
  const out = [], seen = new Set([id]), q = [id];
  while (q.length) for (const k of kids.get(q.shift()) || []) if (!seen.has(k.id)) { seen.add(k.id); out.push(k); q.push(k.id); }
  return out;
}
// Ville valget give en løkke (enheden under sig selv eller under en af sine egne underliggende enheder)?
const wouldLoop = (id, parentId, customerId) => parentId === id || descendants(id, customerId).some((x) => x.id === parentId);

function setManual(d, mode, parentId) {
  mode = MODES.includes(mode) ? mode : 'auto';
  let pid = null;
  if (mode === 'manual') {
    const p = getDev(Number(parentId));
    if (!p || p.customer_id !== d.customer_id) return 'Vælg en enhed hos samme kunde.';
    if (wouldLoop(d.id, p.id, d.customer_id)) return 'Enheden kan ikke sidde bag sig selv eller bag en af sine egne underliggende enheder.';
    pid = p.id;
  }
  db.prepare('UPDATE devices SET parent_mode=?, parent_id=? WHERE id=?').run(mode, pid, d.id);
  return null;
}

// Sæt de automatiske forældre ud fra MAC-adresser: Map(barnets MAC -> forælderens MAC)
const normMac = (m) => String(m || '').toLowerCase().replace(/[^0-9a-f]/g, '');
function applyByMac(customerId, pairs) {
  const devs = db.prepare('SELECT id, mac FROM devices WHERE customer_id=? AND mac IS NOT NULL').all(customerId);
  const byMac = new Map(devs.map((d) => [normMac(d.mac), d.id]));
  const upd = db.prepare('UPDATE devices SET parent_auto=? WHERE id=?');
  let n = 0;
  db.transaction(() => {
    for (const [child, parent] of pairs) {
      const cid = byMac.get(normMac(child)); if (!cid) continue;
      const pid = parent ? byMac.get(normMac(parent)) || null : null;
      if (pid === cid) continue;
      upd.run(pid, cid); if (pid) n++;
    }
  })();
  return n;
}

// ---------- UniFi Network (via Site Managers connector til consolens lokale Network-API) ----------
// /network/integration/v1/sites/{site}/devices/{id} har uplink.deviceId, og klienter har uplinkDeviceId.
// Protect-kameraer er kablede klienter i Network, så de findes via deres MAC.
async function pagedConnector(c, path) {
  const { connectorPage } = require('./unifi');
  const out = [];
  for (let offset = 0; offset < 5000; offset += 200) {
    const j = await connectorPage(c, `${path}${path.includes('?') ? '&' : '?'}offset=${offset}&limit=200`);
    const data = Array.isArray(j) ? j : j?.data || [];
    out.push(...data);
    const total = Array.isArray(j) ? null : j?.totalCount;
    if (data.length < 200 || (total != null && out.length >= total)) break;
  }
  return out;
}
async function fromUnifi(c) {
  const { connectorPage } = require('./unifi');
  const pairs = new Map();
  const sites = await pagedConnector(c, '/network/integration/v1/sites');
  for (const s of sites) {
    const base = `/network/integration/v1/sites/${encodeURIComponent(s.id)}`;
    const devs = await pagedConnector(c, `${base}/devices`);
    const macById = new Map(devs.map((d) => [d.id, d.macAddress]));
    for (const d of devs) {
      try {
        const det = await connectorPage(c, `${base}/devices/${encodeURIComponent(d.id)}`);
        const up = (det?.data || det)?.uplink?.deviceId;
        pairs.set(d.macAddress, up ? macById.get(up) || null : null);
      } catch { /* enheden springes over */ }
    }
    let clients = [];
    try { clients = await pagedConnector(c, `${base}/clients`); } catch { clients = []; }
    for (const k of clients) if (k.macAddress && k.uplinkDeviceId && macById.has(k.uplinkDeviceId) && !pairs.has(k.macAddress)) pairs.set(k.macAddress, macById.get(k.uplinkDeviceId));
  }
  return applyByMac(c.id, pairs);
}

const STATE_KEY = (cid) => `topology.${cid}`;
function state(cid) {
  try { return JSON.parse(db.prepare('SELECT value FROM settings WHERE key=?').get(STATE_KEY(cid))?.value || 'null'); } catch { return null; }
}
const saveState = (cid, v) => db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(STATE_KEY(cid), JSON.stringify(v));

// Hentes højst én gang i timen pr. kunde (kaldes efter UniFi-synkroniseringen)
async function syncUnifi({ force = false, customerId = null } = {}) {
  const { keyFor } = require('./unifi');
  const list = db.prepare("SELECT * FROM customers WHERE vendor='unifi' AND unifi_host_id IS NOT NULL AND unifi_host_id NOT LIKE 'demo-%'" + (customerId ? ' AND id=?' : '')).all(...(customerId ? [customerId] : []));
  for (const c of list) {
    if (!keyFor(c)) continue;
    const st = state(c.id);
    if (!force && st && Date.now() - Date.parse(st.at) < 60 * 60e3) continue;
    try { saveState(c.id, { at: new Date().toISOString(), linked: await fromUnifi(c) }); }
    catch (e) { saveState(c.id, { at: new Date().toISOString(), error: e.message }); console.error('Topologi:', c.name, e.message); }
  }
}

// Demo: switchen hos tandlægen har en switch og kameraerne bag sig, så samlingen af alarmer kan prøves (kun én gang)
function seedDemo() {
  require('./unifi'); // Protect-demoenhederne skal findes først
  if (db.prepare("SELECT value FROM settings WHERE key='demo_topology_seeded'").get()) return;
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('demo_topology_seeded','1')").run();
  const tree = {
    'demo-host-tand': { 'Core switch': 'Gateway', 'Switch klinik': 'Core switch', 'AP Reception': 'Core switch', 'AP Personalestue': 'Core switch', 'AP Klinik 1': 'Switch klinik', 'AP Klinik 2': 'Switch klinik', Optager: 'Core switch', Indgang: 'Switch klinik', 'Venteværelse': 'Switch klinik', Parkering: 'Switch klinik' },
    'demo-host-bager': { 'Switch butik': 'Gateway', 'AP Butik': 'Switch butik', 'AP Bageri': 'Switch butik' },
    'demo-host-familie': { 'AP Stue': 'Gateway' },
  };
  for (const [host, rel] of Object.entries(tree)) {
    const c = db.prepare('SELECT id FROM customers WHERE unifi_host_id=?').get(host); if (!c) continue;
    const id = (n) => db.prepare("SELECT id FROM devices WHERE customer_id=? AND name=? AND source='mock'").get(c.id, n)?.id;
    for (const [child, parent] of Object.entries(rel)) if (id(child) && id(parent)) db.prepare('UPDATE devices SET parent_auto=? WHERE id=?').run(id(parent), id(child));
  }
}
try { seedDemo(); } catch (e) { console.error('Demo-topologi:', e.message); }

module.exports = { parentOf, ancestors, rootCause, descendants, setManual, applyByMac, syncUnifi, state, MODES };
