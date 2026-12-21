// UniFi Site Manager API (https://api.ui.com) + mock-tilstand.
// Docs: https://developer.ui.com/site-manager-api/gettingstarted
// Sæt UNIFI_API_KEY for at hente rigtige data. Uden nøgle simuleres data.
const { db } = require('./db');

const { cfg } = require('./config');
const API = process.env.UNIFI_API_BASE || 'https://api.ui.com';
const isLive = () => !!cfg('unifi_api_key');

// Kunden kan kobles til et bestemt site på consolen (en console kan have flere sites)
{
  const cc = db.prepare('PRAGMA table_info(customers)').all().map((c) => c.name);
  const dc = db.prepare('PRAGMA table_info(devices)').all().map((c) => c.name);
  if (!dc.includes('product_line')) db.exec("ALTER TABLE devices ADD COLUMN product_line TEXT DEFAULT 'network'");
  for (const [n, d] of [['wan_ip', 'TEXT'], ['wan_ip_auto', 'TEXT'], ['mtr_enabled', 'INTEGER DEFAULT 1'], ['group_id', 'INTEGER'], ['unifi_site_id', 'TEXT'], ['ukey_mode', "TEXT DEFAULT 'global'"], ['fabric_name', 'TEXT'], ['unifi_api_key', 'TEXT']]) if (!cc.includes(n)) db.exec(`ALTER TABLE customers ADD COLUMN ${n} ${d}`);
}

async function api(path, key = cfg('unifi_api_key')) {
  const res = await fetch(API + path, { headers: { 'X-API-Key': key, Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`UniFi API ${res.status} ${path}`);
  return res.json();
}
async function paged(path, key) {
  const out = []; let token = null;
  do {
    const sep = path.includes('?') ? '&' : '?';
    const j = await api(path + (token ? `${sep}nextToken=${encodeURIComponent(token)}` : ''), key);
    out.push(...(j.data || []));
    token = j.nextToken || null;
  } while (token);
  return out;
}

// Kundens nøgle: egen fabric-nøgle, ellers den fælles nøgle
const keyFor = (c) => (c && c.ukey_mode === 'fabric' ? c.unifi_api_key || '' : cfg('unifi_api_key'));
function accessState(c) {
  if (c.vendor !== 'unifi') return null;
  if (c.ukey_mode === 'fabric') return c.unifi_api_key ? ['ok', 'egen fabric-nøgle'] : ['bad', 'fabric-nøgle mangler'];
  return cfg('unifi_api_key') ? ['ok', 'fælles nøgle'] : ['warn', 'demo-data'];
}

// Liste over consoles (hosts) til at koble kunder på. Med en kunde i en fabric bruges dens egen nøgle.
async function listHosts(c) {
  const key = keyFor(c);
  if (c && c.ukey_mode === 'fabric' && key) {
    const hosts = await paged('/v1/hosts?pageSize=100', key);
    return hosts.map((h) => ({ id: h.id, name: h.reportedState?.name || h.reportedState?.hostname || h.id, ip: h.ipAddress }));
  }
  if (!isLive()) {
    return db.prepare('SELECT unifi_host_id id, name FROM customers WHERE unifi_host_id IS NOT NULL').all()
      .map((h) => ({ id: h.id, name: h.name + ' (demo)' }));
  }
  const hosts = await paged('/v1/hosts?pageSize=100');
  return hosts.map((h) => ({ id: h.id, name: h.reportedState?.name || h.reportedState?.hostname || h.id, ip: h.ipAddress }));
}

// URL til at åbne kundens console i unifi.ui.com (ny fane)
function consoleUrl(c, app = 'network') {
  if (app === 'protect' && c.vendor === 'unifi' && c.unifi_host_id) return `https://unifi.ui.com/consoles/${encodeURIComponent(c.unifi_host_id)}/protect/dashboard`;
  if (c.console_url) return c.console_url;
  if (c.vendor === 'omada') return cfg('omada_url') || 'https://omada.tplinkcloud.com/';
  if (!c.unifi_host_id) return 'https://unifi.ui.com/';
  return `https://unifi.ui.com/consoles/${encodeURIComponent(c.unifi_host_id)}/network/default/dashboard`;
}

// Hvilket UniFi-system enheden hører til: network, protect, access, talk …
function lineOf(d) {
  const pl = String(d.productLine || '').toLowerCase();
  if (pl) return pl;
  const m = String(d.model || d.shortname || '').toUpperCase();
  if (/^(UVC|UNVR|ENVR|UP-|UP |G[3-6][ -]|AI )/.test(m) || /DOORBELL|VIEWPORT|CHIME|SENSE/.test(m)) return 'protect';
  return 'network';
}
const LINES = { network: 'Netværk', protect: 'Overvågning (Protect)', access: 'Adgangskontrol (Access)', talk: 'Telefoni (Talk)' };
const PROTECT_TYPES = { camera: 'Kamera', nvr: 'Optager (NVR)', doorbell: 'Dørklokke', sensor: 'Sensor', chime: 'Chime', viewer: 'Viewport', light: 'Lys', protect: 'Protect-enhed' };

// Demo: Protect-kameraer hos tandlægen, så fanen Overvågning kan ses uden rigtig nøgle (kun én gang)
function seedDemoProtect() {
  if (db.prepare("SELECT value FROM settings WHERE key='demo_protect_seeded'").get()) return;
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('demo_protect_seeded','1')").run();
  const c = db.prepare("SELECT id FROM customers WHERE unifi_host_id='demo-host-tand'").get();
  if (!c) return;
  const ins = db.prepare("INSERT INTO devices(customer_id,external_id,name,model,type,product_line,mac,ip,firmware,status,last_seen,source) VALUES (?,?,?,?,?,'protect',?,?,?,?,datetime('now'),'mock')");
  ins.run(c.id, 'demo-nvr', 'Optager', 'UNVR', 'nvr', '74:ac:b9:00:00:10', '192.168.1.5', '4.1.7', 'online');
  ins.run(c.id, 'demo-cam1', 'Indgang', 'G5 Bullet', 'camera', '74:ac:b9:00:00:11', '192.168.1.51', '5.1.80', 'online');
  ins.run(c.id, 'demo-cam2', 'Venteværelse', 'G5 Dome', 'camera', '74:ac:b9:00:00:12', '192.168.1.52', '5.1.80', 'online');
  ins.run(c.id, 'demo-cam3', 'Parkering', 'G4 Pro', 'camera', '74:ac:b9:00:00:13', '192.168.1.53', '4.73.98', 'offline');
}

function typeFromProductLine(d) {
  if (lineOf(d) === 'protect') {
    const m = String(d.model || d.shortname || d.name || '').toUpperCase();
    if (/NVR|CLOUD ?KEY|UCK/.test(m) || (d.isConsole && !/UDM|UCG|UDR|UX/.test(m))) return 'nvr';
    if (/DOORBELL/.test(m)) return 'doorbell';
    if (/SENSE|SENSOR/.test(m)) return 'sensor';
    if (/CHIME/.test(m)) return 'chime';
    if (/VIEWPORT|VIEWER/.test(m)) return 'viewer';
    if (/FLOODLIGHT|LIGHT/.test(m)) return 'light';
    return 'camera';
  }
  if (d.isConsole) return 'gateway';
  const m = (d.model || d.shortname || '').toUpperCase();
  if (m.startsWith('U') && /^(U6|U7|UAP|UAL|E7)/.test(m)) return 'ap';
  if (m.startsWith('USW') || m.startsWith('US-')) return 'switch';
  return d.productLine || 'device';
}

// Synkroniser enheder + gem måling til oppetid + lav alarmer
async function sync() {
  const customers = db.prepare("SELECT * FROM customers WHERE vendor='unifi' AND unifi_host_id IS NOT NULL").all();
  // Én forespørgsel pr. nøgle: den fælles nøgle og hver fabric-nøgle for sig
  const byKey = new Map();
  for (const c of customers) { const k = keyFor(c); if (k) { if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(c); } }
  // Én hentning pr. nøgle til både synk, site-listen og WAN-IP
  const snap = keySources().length ? await refreshSites() : null;
  const srcByKey = new Map(keySources().map((k) => [k.key, k.src]));
  for (const [key, list] of byKey) {
    const sx = snap?.sources.find((x) => x.src === srcByKey.get(key));
    let groups = sx?.groups;
    if (!groups) { // fx en fabric-nøgle, der deles af flere kunder, eller fejl ved hentning
      try { groups = await paged('/v1/devices?pageSize=100', key); }
      catch (e) { console.error(`UniFi-synk fejlede for ${list.map((c) => c.name).join(', ')}:`, e.message); continue; }
    }
    batch(() => { for (const c of list) {
      const h = (sx?.hosts || []).find((x) => x.id === c.unifi_host_id);
      if (h && hostIp(h) && hostIp(h) !== c.wan_ip_auto) db.prepare('UPDATE customers SET wan_ip_auto=? WHERE id=?').run(hostIp(h), c.id);
      const g = groups.find((x) => x.hostId === c.unifi_host_id);
      if (!g) continue;
      for (const d of g.devices || []) {
        const ext = d.id || d.mac;
        const existing = db.prepare('SELECT * FROM devices WHERE customer_id=? AND external_id=?').get(c.id, ext);
        const status = d.status === 'online' ? 'online' : 'offline';
        const row = { name: d.name || d.model, model: d.model || d.shortname, type: typeFromProductLine(d), line: lineOf(d), mac: d.mac, ip: d.ip, firmware: d.version, upd: d.updateAvailable ? 1 : 0, status };
        if (existing) {
          db.prepare(`UPDATE devices SET name=?,model=?,type=?,product_line=?,mac=?,ip=?,firmware=?,update_available=?,status=?,source='unifi',last_seen=CASE WHEN ?='online' THEN datetime('now') ELSE last_seen END WHERE id=?`)
            .run(row.name, row.model, row.type, row.line, row.mac, row.ip, row.firmware, row.upd, status, status, existing.id);
          recordState(c, { ...existing, ...row }, existing.status, status);
        } else {
          db.prepare(`INSERT INTO devices(customer_id,external_id,name,model,type,product_line,mac,ip,firmware,update_available,status,last_seen,source) VALUES (?,?,?,?,?,?,?,?,?,?,?,datetime('now'),'unifi')`)
            .run(c.id, ext, row.name, row.model, row.type, row.line, row.mac, row.ip, row.firmware, row.upd, status);
        }
      }
    } });
  }
  // Demo-enheder: simuler tilfældige udfald (ikke for Omada-kunder, der er koblet til et rigtigt site)
  const mockDevices = db.prepare(`SELECT d.*, c.name cname FROM devices d JOIN customers c ON c.id=d.customer_id WHERE d.source='mock' AND NOT (c.vendor='omada' AND c.omada_site_id IS NOT NULL AND c.omada_site_id<>'')`).all();
  batch(() => { for (const d of mockDevices) {
    let status = d.status;
    if (status === 'online' && Math.random() < 0.003) status = 'offline';
    else if (status === 'offline' && Math.random() < 0.15) status = 'online';
    if (status !== d.status) {
      db.prepare(`UPDATE devices SET status=?, last_seen=CASE WHEN ?='online' THEN datetime('now') ELSE last_seen END WHERE id=?`).run(status, status, d.id);
    } else if (status === 'online') db.prepare("UPDATE devices SET last_seen=datetime('now') WHERE id=?").run(d.id);
    recordState({ id: d.customer_id }, d, d.status, status);
  } });
}

// Alle statusændringer fra én synkronisering behandles samlet, så en switch og enhederne bag den,
// der går ned samtidig, ender i én sag (rækkefølgen i listen fra UniFi er tilfældig)
let hold = 0, pending = false, back = [];
function batch(fn) {
  hold++;
  try { return fn(); } finally {
    if (--hold === 0) {
      const ids = back; back = [];
      for (const id of ids) try { require('./alarms').recovered(id); } catch (e) { console.error('Alarm-sag:', e.message); }
      if (pending) { pending = false; try { require('./alarms').sweep(); } catch (e) { console.error('Alarm-sag:', e.message); } }
    }
  }
}
const sweepSoon = () => { if (hold) pending = true; else try { require('./alarms').sweep(); } catch (e) { console.error('Alarm-sag:', e.message); } };

function recordState(c, d, before, after) {
  // Under planlagt vedligehold (PME) tæller målingen ikke i oppetiden, og der laves ingen alarm
  const maint = require('./cases').activeMaintenance(c.id, d.id);
  db.prepare('INSERT INTO device_samples(device_id,ts,online,maint) VALUES (?,?,?,?)').run(d.id, new Date().toISOString(), after === 'online' ? 1 : 0, maint ? 1 : 0);
  if (after === 'offline' && maint) return;
  // Stadig nede, efter et vedligeholdsvindue er slut, og der er ingen åben alarm: lav en nu
  const lateAlarm = before === 'offline' && after === 'offline' && !db.prepare('SELECT 1 FROM alerts WHERE device_id=? AND resolved_at IS NULL').get(d.id)
    && db.prepare('SELECT 1 FROM maintenance WHERE customer_id=? AND ends_at<=? AND ends_at>=?').get(c.id, new Date().toISOString(), new Date(Date.now() - 30 * 60e3).toISOString());
  if ((before === 'online' && after === 'offline') || lateAlarm) {
    db.prepare('INSERT INTO alerts(customer_id,device_id,type,message) VALUES (?,?,?,?)').run(c.id, d.id, 'offline', `${d.name} (${d.model || ''}) er gået offline`);
    notify(`Enhed offline: ${d.name}`, c.id);
    sweepSoon();
  } else if (before === 'offline' && after === 'online') {
    db.prepare("UPDATE alerts SET resolved_at=datetime('now') WHERE device_id=? AND resolved_at IS NULL").run(d.id);
    if (hold) back.push(d.id);
    else try { require('./alarms').recovered(d.id); } catch (e) { console.error('Alarm-sag:', e.message); }
  }
}

// Notifikation ved alarm (webhook, fx Discord/Teams/ntfy). Valgfri.
function notify(text, customerId) {
  const url = cfg('alert_webhook_url');
  if (!url) return;
  const c = db.prepare('SELECT name FROM customers WHERE id=?').get(customerId);
  fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: `[${c?.name}] ${text}`, content: `[${c?.name}] ${text}` }) }).catch(() => {});
}

// --- Midlertidig adgang ---
// Site Manager API har ingen officiel "giv midlertidig adgang"-funktion.
// Portalen styrer derfor et adgangsvindue (tid, log, automatisk udløb).
// Krog til senere automatisering: via /v1/connector/consoles/{id}/... kan man nå
// consolens lokale API og fx oprette/slette en lokal admin. Implementeres når vi har
// testet det mod en rigtig console.
async function provisionTempAccess(grant) { return { automated: false }; }
async function revokeTempAccess(grant) { return { automated: false }; }

// ---------- Site-oversigt ----------
// Alle nøgler portalen kender: den fælles nøgle ('g') og hver kundes fabric-nøgle ('c<id>').
// Nøglen selv forlader aldrig serveren; siderne refererer kun til kilden.
function keySources() {
  const out = [];
  if (cfg('unifi_api_key')) out.push({ src: 'g', label: 'Fælles nøgle', key: cfg('unifi_api_key') });
  const seen = new Set(out.map((o) => o.key));
  for (const c of db.prepare("SELECT id, name, fabric_name, unifi_api_key FROM customers WHERE ukey_mode='fabric' AND unifi_api_key IS NOT NULL AND unifi_api_key!=''").all()) {
    if (seen.has(c.unifi_api_key)) continue; seen.add(c.unifi_api_key);
    out.push({ src: 'c' + c.id, label: 'Fabric: ' + (c.fabric_name || c.name), key: c.unifi_api_key, customerId: c.id });
  }
  return out;
}
function sourceBySrc(src) {
  const hit = keySources().find((k) => k.src === src);
  if (hit) return hit;
  // En fabric-kunde, hvis nøgle deles med en anden kunde, peger stadig på sin egen nøgle
  const m = /^c(\d+)$/.exec(String(src || ''));
  const c = m && db.prepare("SELECT id, name, fabric_name, unifi_api_key FROM customers WHERE id=? AND ukey_mode='fabric'").get(Number(m[1]));
  return c && c.unifi_api_key ? { src, label: 'Fabric: ' + (c.fabric_name || c.name), key: c.unifi_api_key, customerId: c.id } : null;
}

const hostName = (h) => h?.reportedState?.name || h?.reportedState?.hostname || h?.hostname || h?.id;
const hostIp = (h) => h?.ipAddress || h?.reportedState?.ip || '';
const hostModel = (h) => h?.reportedState?.hardware?.shortname || h?.reportedState?.hardware?.name || h?.hardware?.shortname || h?.type || '';

// Rådata fra UniFi gemmes i databasen og hentes i baggrunden (ved hver synkronisering),
// så siderne kan vises med det samme uden at vente på api.ui.com.
const SNAP_KEY = 'cache.unifi_snapshot';
let snapMem = null, refreshing = null;
function readSnap() {
  if (snapMem) return snapMem;
  try { snapMem = JSON.parse(db.prepare('SELECT value FROM settings WHERE key=?').get(SNAP_KEY)?.value || 'null'); } catch { snapMem = null; }
  return snapMem;
}
async function doRefresh() {
  const out = { at: new Date().toISOString(), sources: [] };
  for (const k of keySources()) {
    const src = { src: k.src, label: k.label, hosts: [], sites: null, groups: [], errors: [] };
    try { src.hosts = await paged('/v1/hosts?pageSize=100', k.key); } catch (e) { src.errors.push(e.message); out.sources.push(src); continue; }
    try { src.sites = await paged('/v1/sites?pageSize=100', k.key); } catch { src.sites = null; }
    try { src.groups = await paged('/v1/devices?pageSize=100', k.key); } catch (e) { src.errors.push('enheder: ' + e.message); src.groups = null; }
    out.sources.push(src);
  }
  snapMem = out;
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(SNAP_KEY, JSON.stringify(out));
  try { await require('./fabricwatch').analyze(out, keySources()); } catch (e) { console.error('Fabric-overvågning:', e.message); }
  return out;
}
// Kun én hentning ad gangen; samtidige kald venter på den samme
function refreshSites() {
  if (!refreshing) refreshing = doRefresh().finally(() => { refreshing = null; });
  return refreshing;
}
const isRefreshing = () => !!refreshing;

function buildRows(snap) {
  const rows = [], errors = [];
  for (const sx of snap?.sources || []) {
    for (const e of sx.errors || []) errors.push(`${sx.label}: ${e}`);
    const hosts = sx.hosts || [], sites = sx.sites, groups = sx.groups || [];
    const hostById = new Map(hosts.map((h) => [h.id, h]));
    const devByHost = new Map(groups.map((g) => [g.hostId, g.devices || []]));
    const add = (hostId, siteId, name, counts) => {
      const h = hostById.get(hostId) || {};
      const devs = devByHost.get(hostId) || [];
      const isCam = (d) => lineOf(d) === 'protect' && ['camera', 'doorbell'].includes(typeFromProductLine(d));
      rows.push({
        src: sx.src, srcLabel: sx.label, hostId, siteId: siteId || null, name: name || hostName(h) || hostId,
        hostName: hostName(h) || hostId, ip: hostIp(h), model: hostModel(h),
        total: counts?.total ?? devs.length,
        offline: counts?.offline ?? devs.filter((d) => d.status !== 'online').length,
        clients: counts?.clients ?? null,
        cams: devs.filter(isCam).length, camsOff: devs.filter((d) => isCam(d) && d.status !== 'online').length,
        lines: [...new Set(devs.map(lineOf))],
      });
    };
    if (Array.isArray(sites) && sites.length) {
      for (const st of sites) {
        const hostId = st.hostId || st.host_id;
        const c = st.statistics?.counts || {};
        const clients = (c.wifiClient ?? 0) + (c.wiredClient ?? 0) + (c.guestClient ?? 0);
        const name = st.meta?.desc || st.meta?.name || st.name || st.desc;
        add(hostId, st.siteId || st.id, name === 'Default' && hosts.length > 1 ? hostName(hostById.get(hostId)) : name,
          { total: c.totalDevice ?? undefined, offline: c.offlineDevice ?? undefined, clients: (c.wifiClient != null || c.wiredClient != null) ? clients : null });
      }
      // Consoles uden sites (fx UniFi Protect-only) med enheder vises også
      const withSite = new Set(sites.map((x) => x.hostId || x.host_id));
      for (const h of hosts) if (!withSite.has(h.id) && devByHost.has(h.id)) add(h.id, null, hostName(h));
    } else {
      for (const h of hosts) add(h.id, null, hostName(h));
    }
  }
  // Hvilken kunde er knyttet til hvert site? (læses frisk hver gang)
  const customers = db.prepare('SELECT id, name, unifi_host_id, unifi_site_id FROM customers WHERE unifi_host_id IS NOT NULL').all();
  for (const r of rows) {
    r.customer = customers.find((c) => c.unifi_host_id === r.hostId && (!c.unifi_site_id || !r.siteId || c.unifi_site_id === r.siteId)) || null;
    r.sitesOnHost = rows.filter((x) => x.hostId === r.hostId && x.src === r.src).length;
  }
  rows.sort((a, b) => (!!a.customer - !!b.customer) || a.name.localeCompare(b.name, 'da'));
  return { rows, errors };
}

// Viser de gemte data med det samme. Er de ældre end 10 minutter, hentes nye i baggrunden.
// Kun første gang (ingen data endnu) ventes der på UniFi.
async function listSites({ fresh = false } = {}) {
  let snap = readSnap();
  if (fresh || !snap) snap = await refreshSites();
  else if (Date.now() - Date.parse(snap.at) > 10 * 60e3) refreshSites().catch((e) => console.error('UniFi-hentning:', e.message));
  return { ...buildRows(snap), at: snap.at, refreshing: isRefreshing(), sources: keySources().map(({ src, label }) => ({ src, label })) };
}
const clearSiteCache = () => {};

// Live enheder på én console (alle sites på consolen deler enhedslisten i Site Manager API)
async function hostDevices(src, hostId, { live = false } = {}) {
  const snap = readSnap();
  if (!live && snap) {
    for (const sx of snap.sources) {
      const g = (sx.groups || []).find((x) => x.hostId === hostId);
      if (g && (sx.src === src || !snap.sources.some((y) => y.src === src))) return { cached: snap.at, hostName: g.hostName, updatedAt: g.updatedAt, devices: (g.devices || []).map((d) => ({ ...d, type: typeFromProductLine(d), line: lineOf(d) })) };
    }
  }
  const k = sourceBySrc(src); if (!k) throw new Error('Ukendt nøgle.');
  const groups = await paged(`/v1/devices?pageSize=100&hostIds[]=${encodeURIComponent(hostId)}`, k.key);
  const g = groups.find((x) => x.hostId === hostId) || { devices: [] };
  return { hostName: g.hostName, updatedAt: g.updatedAt, devices: (g.devices || []).map((d) => ({ ...d, type: typeFromProductLine(d), line: lineOf(d) })) };
}

// ---------- UniFi Protect via Site Managers connector ----------
// /v1/connector/consoles/{hostId}/<sti> sendes videre til consolens lokale /proxy/<sti>.
// Protect-integrations-API'et: /protect/integration/v1/cameras, /cameras/{id}/snapshot, /meta/info, /nvrs
async function connector(c, path, { raw = false, whole = false } = {}) {
  const key = keyFor(c);
  if (!key || !c.unifi_host_id) throw new Error('Kunden har ingen UniFi-nøgle eller console.');
  const res = await fetch(`${API}/v1/connector/consoles/${encodeURIComponent(c.unifi_host_id)}${path}`, {
    headers: { 'X-API-Key': key, Accept: raw ? 'image/jpeg' : 'application/json' }, signal: AbortSignal.timeout(20000),
  });
  if (res.status === 503 && raw) throw Object.assign(new Error('Kameraet er offline.'), { status: 503 });
  if (!res.ok) throw Object.assign(new Error(`Consolen svarede ${res.status}`), { status: res.status });
  if (raw) return { type: res.headers.get('content-type') || 'image/jpeg', body: Buffer.from(await res.arrayBuffer()) };
  const j = await res.json();
  if (whole) return j;
  return j && j.data !== undefined && !Array.isArray(j) ? j.data : j;
}
// Hele svaret (med totalCount osv.) til sider af lister
const connectorPage = (c, path) => connector(c, path, { whole: true });

// Kameraer live fra Protect. Uden nøgle (demo) bygges listen af kundens Protect-enheder i databasen.
async function protectCameras(c) {
  if (!keyFor(c) || String(c.unifi_host_id || '').startsWith('demo-')) {
    return { demo: true, info: null, cameras: db.prepare("SELECT * FROM devices WHERE customer_id=? AND product_line='protect' AND type IN ('camera','doorbell') ORDER BY name").all(c.id)
      .map((d) => ({ id: 'dev' + d.id, name: d.name, model: d.model, state: d.status === 'online' ? 'CONNECTED' : 'DISCONNECTED', mac: d.mac })) };
  }
  const [cams, info] = await Promise.all([connector(c, '/protect/integration/v1/cameras'), connector(c, '/protect/integration/v1/meta/info').catch(() => null)]);
  return {
    demo: false, info,
    cameras: (Array.isArray(cams) ? cams : []).map((x) => ({
      id: x.id, name: x.name || x.displayName || x.id, model: x.modelKey === 'camera' ? (x.marketName || x.type || '') : (x.marketName || x.modelKey || ''),
      state: String(x.state || '').toUpperCase() || 'UKENDT', mac: x.mac, mic: x.isMicEnabled, hdr: x.hdrType, videoMode: x.videoMode,
      smart: x.featureFlags?.smartDetectTypes || [], hasPackage: !!x.featureFlags?.hasPackageCamera,
    })),
  };
}
async function protectSnapshot(c, camId, hq) {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(camId)) throw new Error('Ugyldigt kamera.');
  return connector(c, `/protect/integration/v1/cameras/${camId}/snapshot${hq ? '?highQuality=true' : ''}`, { raw: true });
}


try { seedDemoProtect(); } catch (e) { console.error('Demo-Protect:', e.message); }

module.exports = { batch, connectorPage, recordState, refreshSites, isRefreshing, lineOf, LINES, PROTECT_TYPES, protectCameras, protectSnapshot, listSites, clearSiteCache, hostDevices, sourceBySrc, typeFromProductLine, isLive, listHosts, accessState, keyFor, consoleUrl, sync, provisionTempAccess, revokeTempAccess };
