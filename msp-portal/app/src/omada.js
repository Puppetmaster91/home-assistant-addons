// TP-Link Omada Open API (controller 5.9+ / Omada Cloud). Henter sites og enheder og
// synkroniserer kundernes udstyr på samme måde som UniFi: status, oppetid og alarmer.
// Login: Client ID + secret (client credentials) eller en API-nøgle (controller 6.4+).
const { db } = require('./db');
const { cfg } = require('./config');

{ const cc = db.prepare('PRAGMA table_info(customers)').all().map((c) => c.name);
  if (!cc.includes('omada_site_id')) db.exec('ALTER TABLE customers ADD COLUMN omada_site_id TEXT');
  if (!cc.includes('omada_cid')) db.exec('ALTER TABLE customers ADD COLUMN omada_cid TEXT'); } // egen Omada ID (fx kunde under MSP)

const base = () => String(cfg('omada_url') || '').replace(/\/+$/, '');
const on = () => !!(base() && cfg('omada_id') && (cfg('omada_api_key') || (cfg('omada_client_id') && cfg('omada_client_secret'))));
const toks = new Map();

async function token(cid) {
  if (cfg('omada_api_key')) return 'Bearer ' + cfg('omada_api_key');
  const t = toks.get(cid);
  if (t && t.until > Date.now()) return 'AccessToken=' + t.value;
  const r = await fetch(`${base()}/openapi/authorize/token?grant_type=client_credentials`, { method: 'POST', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ omadacId: cid, client_id: cfg('omada_client_id'), client_secret: cfg('omada_client_secret') }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.errorCode !== 0 || !j.result?.accessToken) throw new Error(`Omada afviste login: ${j.msg || r.status}. Tjek adresse, Omada ID, Client ID og secret.`);
  toks.set(cid, { value: j.result.accessToken, until: Date.now() + ((j.result.expiresIn || 7200) - 120) * 1000 });
  return 'AccessToken=' + j.result.accessToken;
}
async function api(cid, p) {
  const r = await fetch(`${base()}/openapi/v1/${encodeURIComponent(cid)}${p}`, { signal: AbortSignal.timeout(20000), headers: { Authorization: await token(cid), Accept: 'application/json' } });
  const j = await r.json().catch(() => ({}));
  if (j.errorCode === -44112 || r.status === 401) toks.delete(cid); // udløbet token: prøv igen næste gang
  if (!r.ok || j.errorCode !== 0) throw new Error(`Omada svarede ${j.errorCode ?? r.status}: ${j.msg || ''}`.trim());
  return j.result;
}
// Alle sider af en liste
async function all(cid, p) {
  const out = [];
  for (let page = 1; page <= 50; page++) {
    const r = await api(cid, `${p}${p.includes('?') ? '&' : '?'}page=${page}&pageSize=1000`);
    out.push(...(r?.data || []));
    if (!r?.totalRows || out.length >= r.totalRows || !(r.data || []).length) break;
  }
  return out;
}
const cidOf = (c) => (c && c.omada_cid) || cfg('omada_id');
const listSites = (c) => all(cidOf(c), '/sites');

const TYPE = { ap: 'ap', switch: 'switch', gateway: 'gateway', olt: 'switch' };
const online = (d) => d.status === 1 || d.status === 'connected' || d.connected === true || (d.detailStatus >= 14 && d.detailStatus < 20);

async function syncCustomer(c) {
  const list = await all(cidOf(c), `/sites/${encodeURIComponent(c.omada_site_id)}/devices`);
  const { recordState } = require('./unifi');
  // Forbundet via: Omada giver nogle steder uplink-enhedens MAC med i enhedslisten
  const up = new Map(list.filter((d) => d.mac && (d.uplinkDeviceMac || d.uplinkMac)).map((d) => [d.mac, d.uplinkDeviceMac || d.uplinkMac]));
  if (up.size) try { require('./topology').applyByMac(c.id, up); } catch (e) { console.error('Omada-topologi:', e.message); }
  require('./unifi').batch(() => { for (const d of list) {
    const ext = 'omada:' + d.mac;
    const existing = db.prepare('SELECT * FROM devices WHERE customer_id=? AND external_id=?').get(c.id, ext);
    const status = online(d) ? 'online' : 'offline';
    const row = { name: d.name || d.model || d.mac, model: d.model || d.showModel || null, type: TYPE[String(d.type || '').toLowerCase()] || 'other', mac: d.mac, ip: d.ip || null,
      fw: d.firmwareVersion || d.version || null, upd: d.needUpgrade || d.upgradeAvailable ? 1 : 0, serial: d.sn || d.serialNumber || null };
    if (existing) {
      db.prepare(`UPDATE devices SET name=?,model=?,type=?,mac=?,ip=?,firmware=?,update_available=?,status=?,source='omada',vendor='TP-Link',serial=COALESCE(?,serial),last_seen=CASE WHEN ?='online' THEN datetime('now') ELSE last_seen END WHERE id=?`)
        .run(row.name, row.model, row.type, row.mac, row.ip, row.fw, row.upd, status, row.serial, status, existing.id);
      recordState(c, { ...existing, name: row.name, model: row.model }, existing.status, status);
    } else {
      db.prepare(`INSERT INTO devices(customer_id,external_id,name,model,type,mac,ip,firmware,update_available,status,last_seen,source,vendor,serial) VALUES (?,?,?,?,?,?,?,?,?,?,datetime('now'),'omada','TP-Link',?)`)
        .run(c.id, ext, row.name, row.model, row.type, row.mac, row.ip, row.fw, row.upd, status, row.serial);
    }
  } });
  return list.length;
}
let last = null;
async function sync() {
  if (!on()) return null;
  const res = { customers: 0, devices: 0, errors: [] };
  for (const c of db.prepare("SELECT * FROM customers WHERE vendor='omada' AND omada_site_id IS NOT NULL AND omada_site_id<>''").all()) {
    try { res.devices += await syncCustomer(c); res.customers++; } catch (e) { res.errors.push(`${c.name}: ${e.message}`); console.error('Omada-synk:', c.name, e.message); }
  }
  last = { at: new Date().toISOString(), ...res };
  return res;
}

module.exports = { on, listSites, sync, syncCustomer, state: () => last, cidOf };
