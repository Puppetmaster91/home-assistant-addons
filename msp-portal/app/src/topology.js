// Topologi: hvilken enhed en enhed får forbindelse igennem (dens "forælder", fx switchen et kamera sidder i).
// Hentes automatisk fra UniFi Network (enhedens uplink og kablede klienters uplink) og fra Omada, og kan sættes manuelt.
// Bruges af alarmerne: går en switch ned, samles alarmerne for enhederne bag den i switchens incident.
// Tegningen under kunden (fanen Topologi) bygges af graph(): forældrene, en Internet-knude over gateways/firewalls og
// forbindelsens tekst (port). Kabler i NetBox giver også forældre (fromNetboxCables). Manuel placering gemmes i settings.
const { db } = require('./db');

const cols = db.prepare('PRAGMA table_info(devices)').all().map((c) => c.name);
// parent_auto: fra UniFi/Omada · parent_id: valgt manuelt · parent_mode: auto | manual | none
// parent_src: 'netbox', når parent_auto kommer fra et kabel i NetBox · link_label: port/forbindelse (manuel) · link_auto: fra NetBox
for (const [n, d] of [['parent_auto', 'INTEGER'], ['parent_id', 'INTEGER'], ['parent_mode', "TEXT NOT NULL DEFAULT 'auto'"], ['parent_src', 'TEXT'], ['link_label', 'TEXT'], ['link_auto', 'TEXT']]) if (!cols.includes(n)) db.exec(`ALTER TABLE devices ADD COLUMN ${n} ${d}`);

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
  const upd = db.prepare('UPDATE devices SET parent_auto=?, parent_src=NULL, link_auto=NULL WHERE id=?');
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

// ---------- NetBox-kabler ----------
// cables: [{ a: netbox-device-id, ai: interfacenavn, b: …, bi: … }]. Fra gateways/firewalls (ellers den "højeste" type) og nedad
// får hver enhed den enhed, den først nås fra, som forælder. Enheder med forælder fra UniFi/Omada beholder den; de får kun porten.
const RANK = { gateway: 0, firewall: 0, switch: 1, ap: 2, server: 3, nas: 3, ups: 3 };
const rank = (d) => RANK[d.type] ?? 4;
function fromNetboxCables(customerId, cables) {
  const devs = db.prepare('SELECT * FROM devices WHERE customer_id=? AND netbox_id IS NOT NULL').all(customerId);
  const byNb = new Map(devs.map((d) => [d.netbox_id, d]));
  const adj = new Map();
  const add = (x, y, xi, yi) => { if (!adj.has(x.id)) adj.set(x.id, []); adj.get(x.id).push({ d: y, mine: xi, theirs: yi }); };
  for (const k of cables) {
    const a = byNb.get(k.a), b = byNb.get(k.b);
    if (!a || !b || a.id === b.id) continue;
    add(a, b, k.ai, k.bi); add(b, a, k.bi, k.ai);
  }
  const linked = devs.filter((d) => adj.has(d.id));
  const top = Math.min(...linked.map(rank));
  const seen = new Set(), res = new Map(); // barn -> { parent, label }
  // Bredde først fra de øverste enheder
  for (const r of linked.filter((d) => rank(d) === top).sort((x, y) => x.id - y.id)) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    const q = [r];
    while (q.length) {
      const cur = q.shift();
      for (const e of (adj.get(cur.id) || []).sort((x, y) => rank(x.d) - rank(y.d))) {
        if (seen.has(e.d.id)) continue;
        seen.add(e.d.id); q.push(e.d);
        res.set(e.d.id, { parent: cur.id, label: [e.mine, e.theirs].filter(Boolean).join(' ↔ ') || null }); // forælderens port ↔ barnets port
      }
    }
  }
  let n = 0;
  db.transaction(() => {
    for (const d of devs) {
      const r = res.get(d.id);
      const fromVendor = d.parent_auto && d.parent_src !== 'netbox';
      if (r && !fromVendor) { db.prepare("UPDATE devices SET parent_auto=?, parent_src='netbox', link_auto=? WHERE id=?").run(r.parent, r.label, d.id); n++; }
      else if (r && fromVendor) db.prepare('UPDATE devices SET link_auto=? WHERE id=?').run(d.parent_auto === r.parent ? r.label : null, d.id);
      else if (d.parent_src === 'netbox') db.prepare('UPDATE devices SET parent_auto=NULL, parent_src=NULL, link_auto=NULL WHERE id=?').run(d.id);
      else if (d.link_auto) db.prepare('UPDATE devices SET link_auto=NULL WHERE id=?').run(d.id);
    }
  })();
  return n;
}

// ---------- Tegningen ----------
const LAYOUT_KEY = (cid) => `topolayout.${cid}`;
function layout(cid) {
  try { const v = JSON.parse(db.prepare('SELECT value FROM settings WHERE key=?').get(LAYOUT_KEY(cid))?.value || '{}'); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}
// pos: { "<enheds-id>" | "inet": [x, y] } · null nulstiller
function saveLayout(cid, pos) {
  if (!pos) return db.prepare('DELETE FROM settings WHERE key=?').run(LAYOUT_KEY(cid));
  const ids = new Set(db.prepare('SELECT id FROM devices WHERE customer_id=?').all(cid).map((d) => String(d.id)));
  const out = {};
  for (const [k, v] of Object.entries(pos || {})) {
    if ((k === 'inet' || ids.has(k)) && Array.isArray(v) && v.length === 2 && v.every((x) => Number.isFinite(Number(x)) && Math.abs(Number(x)) < 1e6)) out[k] = [Math.round(Number(v[0])), Math.round(Number(v[1]))];
  }
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(LAYOUT_KEY(cid), JSON.stringify(out));
  return out;
}
const TOP_TYPES = ['gateway', 'firewall'];
// Alt, tegningen skal bruge. Enheder uden forælder, der er gateway/firewall, hænger under Internet; andre uden forælder er "ikke forbundet".
function graph(c) {
  const K = require('./cases');
  const devs = db.prepare('SELECT * FROM devices WHERE customer_id=? ORDER BY name').all(c.id);
  const ids = new Set(devs.map((d) => d.id));
  const wan = String(c.wan_ip || c.wan_ip_auto || '').trim() || null;
  const nodes = devs.map((d) => {
    let p = parentOf(d); if (!ids.has(p)) p = null;
    return { id: d.id, name: d.name || d.model || d.mac || 'Enhed ' + d.id, type: d.type || 'other', line: d.product_line || 'network', model: d.model || null, vendor: d.vendor || null,
      ip: d.ip || null, mac: d.mac || null, serial: d.serial || null, fw: d.firmware || null, location: d.location || null, source: d.source,
      status: ['manual', 'netbox'].includes(d.source) || d.status === 'manual' ? 'unknown' : d.status || 'unknown', last_seen: d.last_seen || null,
      pme: !!K.activeMaintenance(c.id, d.id), parent: p ?? (TOP_TYPES.includes(d.type) ? 'inet' : null), mode: d.parent_mode, psrc: d.parent_src || null,
      link: d.link_label || d.link_auto || null, link_label: d.link_label || null };
  });
  return { inet: { id: 'inet', name: 'Internet', ip: wan }, nodes, pos: layout(c.id) };
}

module.exports = { fromNetboxCables, layout, saveLayout, graph, RANK, parentOf, ancestors, rootCause, descendants, setManual, applyByMac, syncUnifi, state, MODES };
