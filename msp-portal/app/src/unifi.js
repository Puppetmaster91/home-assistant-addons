// UniFi Site Manager API (https://api.ui.com) + mock-tilstand.
// Docs: https://developer.ui.com/site-manager-api/gettingstarted
// Sæt UNIFI_API_KEY for at hente rigtige data. Uden nøgle simuleres data.
const { db } = require('./db');

const { cfg } = require('./config');
const API = process.env.UNIFI_API_BASE || 'https://api.ui.com';
const isLive = () => !!cfg('unifi_api_key');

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
function consoleUrl(c) {
  if (c.console_url) return c.console_url;
  if (c.vendor === 'omada') return cfg('omada_url') || 'https://omada.tplinkcloud.com/';
  if (!c.unifi_host_id) return 'https://unifi.ui.com/';
  return `https://unifi.ui.com/consoles/${encodeURIComponent(c.unifi_host_id)}/network/default/dashboard`;
}

function typeFromProductLine(d) {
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
  for (const [key, list] of byKey) {
    let groups;
    try { groups = await paged('/v1/devices?pageSize=100', key); }
    catch (e) { console.error(`UniFi-synk fejlede for ${list.map((c) => c.name).join(', ')}:`, e.message); continue; }
    for (const c of list) {
      const g = groups.find((x) => x.hostId === c.unifi_host_id);
      if (!g) continue;
      for (const d of g.devices || []) {
        const ext = d.id || d.mac;
        const existing = db.prepare('SELECT * FROM devices WHERE customer_id=? AND external_id=?').get(c.id, ext);
        const status = d.status === 'online' ? 'online' : 'offline';
        const row = { name: d.name || d.model, model: d.model || d.shortname, type: typeFromProductLine(d), mac: d.mac, ip: d.ip, firmware: d.version, upd: d.updateAvailable ? 1 : 0, status };
        if (existing) {
          db.prepare(`UPDATE devices SET name=?,model=?,type=?,mac=?,ip=?,firmware=?,update_available=?,status=?,source='unifi',last_seen=CASE WHEN ?='online' THEN datetime('now') ELSE last_seen END WHERE id=?`)
            .run(row.name, row.model, row.type, row.mac, row.ip, row.firmware, row.upd, status, status, existing.id);
          recordState(c, { ...existing, ...row }, existing.status, status);
        } else {
          db.prepare(`INSERT INTO devices(customer_id,external_id,name,model,type,mac,ip,firmware,update_available,status,last_seen,source) VALUES (?,?,?,?,?,?,?,?,?,?,datetime('now'),'unifi')`)
            .run(c.id, ext, row.name, row.model, row.type, row.mac, row.ip, row.firmware, row.upd, status);
        }
      }
    }
  }
  // Mock (og Omada indtil den integration er bygget): simuler tilfældige udfald
  const mockDevices = db.prepare(`SELECT d.*, c.name cname FROM devices d JOIN customers c ON c.id=d.customer_id WHERE d.source='mock'`).all();
  for (const d of mockDevices) {
    let status = d.status;
    if (status === 'online' && Math.random() < 0.003) status = 'offline';
    else if (status === 'offline' && Math.random() < 0.15) status = 'online';
    if (status !== d.status) {
      db.prepare(`UPDATE devices SET status=?, last_seen=CASE WHEN ?='online' THEN datetime('now') ELSE last_seen END WHERE id=?`).run(status, status, d.id);
    } else if (status === 'online') db.prepare("UPDATE devices SET last_seen=datetime('now') WHERE id=?").run(d.id);
    recordState({ id: d.customer_id }, d, d.status, status);
  }
}

function recordState(c, d, before, after) {
  db.prepare('INSERT INTO device_samples(device_id,ts,online) VALUES (?,?,?)').run(d.id, new Date().toISOString(), after === 'online' ? 1 : 0);
  if (before === 'online' && after === 'offline') {
    db.prepare('INSERT INTO alerts(customer_id,device_id,type,message) VALUES (?,?,?,?)').run(c.id, d.id, 'offline', `${d.name} (${d.model || ''}) er gået offline`);
    notify(`Enhed offline: ${d.name}`, c.id);
  } else if (before === 'offline' && after === 'online') {
    db.prepare("UPDATE alerts SET resolved_at=datetime('now') WHERE device_id=? AND resolved_at IS NULL").run(d.id);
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

module.exports = { isLive, listHosts, accessState, keyFor, consoleUrl, sync, provisionTempAccess, revokeTempAccess };
