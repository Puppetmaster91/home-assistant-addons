// NetBox (4.0+), begge veje.
// Portal → NetBox: hver kunde bliver en tenant med ét site og én VRF. Kundens enheder (UniFi, Omada, manuelle) og IP-scopes
//   oprettes på sitet, og portalen ejer de felter, den selv skriver. Ophørte kunder sættes som retired/decommissioning/deprecated.
//   Portalen sletter aldrig noget i NetBox.
// NetBox → portal: enheder og prefixes på kundens tenant (eller site) med portal-tagget, som portalen ikke selv har oprettet,
//   hentes ind som skrivebeskyttede (source='netbox'). Fjernes tagget eller objektet i NetBox, forsvinder de fra portalen igen.
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const net = require('net');
const { db } = require('./db');
const { cfg } = require('./config');
const IPS = require('./ipscopes');
require('./lib'); // customers.active / ended_at
require('./custcode');
require('./devices');

{ const cc = db.prepare('PRAGMA table_info(customers)').all().map((c) => c.name);
  for (const [n, d] of [['netbox_tenant_id', 'INTEGER'], ['netbox_site_id', 'INTEGER'], ['netbox_vrf_id', 'INTEGER'], ['netbox_contact_id', 'INTEGER'], ['netbox_hash', 'TEXT'], ['netbox_error', 'TEXT'], ['netbox_synced_at', 'TEXT']])
    if (!cc.includes(n)) db.exec(`ALTER TABLE customers ADD COLUMN ${n} ${d}`);
  const dc = db.prepare('PRAGMA table_info(devices)').all().map((c) => c.name);
  for (const [n, d] of [['netbox_id', 'INTEGER'], ['netbox_if_id', 'INTEGER'], ['netbox_ip_id', 'INTEGER'], ['netbox_hash', 'TEXT']])
    if (!dc.includes(n)) db.exec(`ALTER TABLE devices ADD COLUMN ${n} ${d}`); }

// Alt, portalen selv har oprettet eller overtaget i NetBox. Det hentes aldrig ind igen, heller ikke når det er slettet i portalen
// og kun står som udfaset i NetBox (ellers ville en slettet enhed komme tilbage som NetBox-enhed).
db.exec('CREATE TABLE IF NOT EXISTS netbox_owned (kind TEXT NOT NULL, netbox_id INTEGER NOT NULL, PRIMARY KEY (kind, netbox_id))');
const own = (kind, id) => { if (id) db.prepare('INSERT OR IGNORE INTO netbox_owned(kind, netbox_id) VALUES (?,?)').run(kind, id); };
const owned = (kind) => new Set(db.prepare('SELECT netbox_id FROM netbox_owned WHERE kind=?').all(kind).map((r) => r.netbox_id));

const base = () => String(cfg('netbox_url') || '').trim().replace(/\/+$/, '').replace(/\/api$/, '');
const on = () => !!(base() && cfg('netbox_token'));
const enabled = () => on() && cfg('netbox_enabled') === '1';
const slugify = (s) => String(s || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/æ/g, 'ae').replace(/ø/g, 'oe').replace(/å/g, 'aa')
  .replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 100) || 'x';
const tagSlug = () => slugify(cfg('netbox_tag') || 'msp-portal');
// Tokenet kan være indsat med "Bearer " eller "Token " foran (som NetBox viser det); det fjernes
const auth = () => { const t = String(cfg('netbox_token')).trim().replace(/^(bearer|token)\s+/i, '').trim(); return t.startsWith('nbt_') ? 'Bearer ' + t : 'Token ' + t; };
const webUrl = (kind, id) => (on() && id ? `${base()}/${kind}/${id}/` : null);

// ---------- HTTP ----------
let stats = null;
function call(method, path, body) {
  return new Promise((resolve, reject) => {
    let u; try { u = new URL(base() + path); } catch { return reject(new Error('Ugyldig NetBox-adresse')); }
    const lib = u.protocol === 'https:' ? https : http;
    const data = body ? JSON.stringify(body) : null;
    const req = lib.request(u, { method, timeout: 20000, rejectUnauthorized: cfg('netbox_insecure') !== '1',
      headers: { Accept: 'application/json', Authorization: auth(), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}) } }, (res) => {
      const chunks = []; res.on('data', (d) => chunks.push(d));
      res.on('end', () => {
        const txt = Buffer.concat(chunks).toString('utf8'); let j = null; try { j = txt ? JSON.parse(txt) : {}; } catch { /* ikke JSON */ }
        if (res.statusCode < 300 && j) { if (stats && method === 'POST') stats.created++; if (stats && method === 'PATCH') stats.updated++; return resolve(j); }
        const msg = res.statusCode === 401 || res.statusCode === 403 ? `NetBox nægtede adgang (${res.statusCode}) til ${method} ${path.split('?')[0]}. Tjek tokenet og dets rettigheder.`
          : j ? `NetBox svarede ${res.statusCode} på ${method} ${path.split('?')[0]}: ${JSON.stringify(j).slice(0, 240)}` : `NetBox svarede ${res.statusCode}, og svaret er ikke JSON. Er adressen rigtig?`;
        const e = new Error(msg); e.status = res.statusCode; reject(e);
      });
    });
    req.on('timeout', () => req.destroy(new Error('Timeout mod NetBox')));
    req.on('error', (e) => reject(new Error(e.code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || e.code === 'SELF_SIGNED_CERT_IN_CHAIN' ? 'Selvsigneret certifikat. Slå "Acceptér selvsigneret certifikat" til.' : e.message)));
    if (data) req.write(data);
    req.end();
  });
}
const qs = (o) => Object.entries(o).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
async function first(path, find) { const r = await call('GET', `${path}?${qs({ ...find, limit: 1 })}`); return r.results?.[0] || null; }
async function all(path, find) {
  const out = []; let p = `${path}?${qs({ ...find, limit: 500 })}`;
  for (let i = 0; p && i < 100; i++) {
    const r = await call('GET', p); out.push(...(r.results || []));
    p = r.next ? (() => { const n = new URL(r.next); return n.pathname.replace(/^.*?\/api\//, '/api/') + n.search; })() : null;
  }
  return out;
}

// ---------- Version og opslagsdata ----------
let ver = null;
async function version() {
  const s = await call('GET', '/api/status/');
  const m = String(s['netbox-version'] || '').match(/(\d+)\.(\d+)/);
  if (!m) throw new Error('Kunne ikke læse NetBox-versionen. Er adressen rigtig?');
  ver = { major: +m[1], minor: +m[2], text: s['netbox-version'] };
  if (ver.major < 4) throw new Error(`NetBox ${ver.text} er for gammel. Integrationen kræver NetBox 4.0 eller nyere.`);
  return ver;
}
const v42 = () => ver && (ver.major > 4 || ver.minor >= 2); // prefix-scope og MAC-objekter
let cache = new Map();
async function ensure(path, find, body) {
  const key = path + qs(find);
  if (cache.has(key)) return cache.get(key);
  const ex = await first(path, find);
  const id = ex ? ex.id : (await call('POST', path, body)).id;
  cache.set(key, id); return id;
}
const ensureTag = () => ensure('/api/extras/tags/', { slug: tagSlug() }, { name: cfg('netbox_tag') || 'msp-portal', slug: tagSlug(), color: '1e88e5', description: 'Synkroniseres med MSP-portalen' });
const ROLE = { gateway: ['Gateway / router', '1e88e5'], switch: ['Switch', '43a047'], ap: ['Access point', 'fb8c00'], firewall: ['Firewall', 'e53935'], server: ['Server', '8e24aa'],
  nas: ['NAS', '6d4c41'], printer: ['Printer', '546e7a'], camera: ['Kamera', '00acc1'], ups: ['UPS', 'fdd835'], phone: ['Telefon', '7cb342'], other: ['Andet', '9e9e9e'] };
const roleSlug = (t) => 'msp-' + (ROLE[t] ? t : 'other');
const ensureRole = (t) => { const r = ROLE[t] || ROLE.other; return ensure('/api/dcim/device-roles/', { slug: roleSlug(t) }, { name: r[0], slug: roleSlug(t), color: r[1] }); };
async function ensureType(vendor, model) {
  const v = String(vendor || 'Ukendt').slice(0, 100), m = String(model || 'Ukendt model').slice(0, 100);
  const man = await ensure('/api/dcim/manufacturers/', { slug: slugify(v) }, { name: v, slug: slugify(v) });
  return ensure('/api/dcim/device-types/', { manufacturer_id: man, slug: slugify(m) }, { manufacturer: man, model: m, slug: slugify(m) });
}

// Opret eller opdatér. Gemt ID → PATCH (404: objektet er slettet i NetBox, så det findes/oprettes igen).
// Uden ID: find et eksisterende objekt (så intet oprettes dobbelt) og overtag det, ellers opret med portal-tagget.
async function upsert(path, id, body, find, onCreate = {}) {
  if (id) { try { await call('PATCH', `${path}${id}/`, body); return id; } catch (e) { if (e.status !== 404) throw e; } }
  const ex = find && await first(path, find);
  if (ex) { await call('PATCH', `${path}${ex.id}/`, body); return ex.id; }
  return (await call('POST', path, { ...body, ...onCreate, tags: [await ensureTag()] })).id;
}
// Hash af det, vi sender. Dagen er med, så ændringer foretaget i NetBox overskrives igen mindst én gang i døgnet.
const hash = (o) => crypto.createHash('sha1').update(JSON.stringify(o) + new Date().toISOString().slice(0, 10)).digest('hex');
const ownedSlug = (c) => slugify(c.code || c.name);
const omitEmpty = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

// ---------- Portal → NetBox ----------
async function pushCustomer(c, force) {
  const active = c.active !== 0, slug = ownedSlug(c);
  const desc = active ? 'MSP-portal' : `MSP-portal · ophørt ${String(c.ended_at || '').slice(0, 10)}`;
  const tBody = { name: c.name.slice(0, 100), description: desc.slice(0, 200) };
  const sBody = { name: c.name.slice(0, 100), status: active ? 'active' : 'retired', physical_address: (c.address || '').slice(0, 200), description: desc.slice(0, 200) };
  const vrfOn = cfg('netbox_vrf') !== '0';
  const h = hash([tBody, sBody, vrfOn, c.contact_name, c.email, c.phone, cfg('netbox_contacts')]);
  if (!force && h === c.netbox_hash && c.netbox_tenant_id && c.netbox_site_id) return c;
  const tid = await upsert('/api/tenancy/tenants/', c.netbox_tenant_id, tBody, c.netbox_tenant_id ? null : { slug }, { slug }); // en overtaget tenant beholder sin slug
  const sid = await upsert('/api/dcim/sites/', c.netbox_site_id, { ...sBody, tenant: tid }, c.netbox_site_id ? null : { slug }, { slug });
  let vrf = c.netbox_vrf_id || null;
  if (vrfOn) vrf = await upsert('/api/ipam/vrfs/', c.netbox_vrf_id, { name: c.name.slice(0, 100), tenant: tid, enforce_unique: true, description: desc.slice(0, 200) }, c.netbox_vrf_id ? null : { tenant_id: tid });
  let contact = c.netbox_contact_id || null;
  if (cfg('netbox_contacts') !== '0' && c.contact_name) {
    const body = { name: c.contact_name.slice(0, 100), email: c.email && /.+@.+\..+/.test(c.email) ? c.email.slice(0, 254) : '', phone: (c.phone || '').slice(0, 50) };
    contact = await upsert('/api/tenancy/contacts/', c.netbox_contact_id, body, c.netbox_contact_id ? null : (body.email ? { email: body.email } : { name: body.name }));
    const has = (await all('/api/tenancy/contact-assignments/', { contact_id: contact, object_id: tid })).some((a) => a.object_type === 'tenancy.tenant');
    if (!has) {
      const role = await ensure('/api/tenancy/contact-roles/', { slug: 'msp-kundekontakt' }, { name: 'Kundekontakt', slug: 'msp-kundekontakt' });
      await call('POST', '/api/tenancy/contact-assignments/', { object_type: 'tenancy.tenant', object_id: tid, contact, role, priority: 'primary' });
    }
  }
  db.prepare('UPDATE customers SET netbox_tenant_id=?, netbox_site_id=?, netbox_vrf_id=?, netbox_contact_id=?, netbox_hash=? WHERE id=?').run(tid, sid, vrfOn ? vrf : null, contact, h, c.id);
  return { ...c, netbox_tenant_id: tid, netbox_site_id: sid, netbox_vrf_id: vrfOn ? vrf : null };
}
// Første gang: kobl på en eksisterende tenant med samme navn, hvis slug ikke matcher
async function adoptTenant(c) {
  if (c.netbox_tenant_id) return c;
  const ex = (await first('/api/tenancy/tenants/', { slug: ownedSlug(c) })) || (await first('/api/tenancy/tenants/', { name__ie: c.name }));
  if (!ex) return c;
  const site = (await first('/api/dcim/sites/', { tenant_id: ex.id })) || null;
  db.prepare('UPDATE customers SET netbox_tenant_id=?, netbox_site_id=COALESCE(netbox_site_id,?) WHERE id=?').run(ex.id, site?.id || null, c.id);
  return { ...c, netbox_tenant_id: ex.id, netbox_site_id: c.netbox_site_id || site?.id || null };
}

async function pushScopes(c, force) {
  const active = c.active !== 0, out = [];
  for (const s of db.prepare("SELECT * FROM ip_scopes WHERE customer_id=? AND source='portal'").all(c.id)) {
    const vBody = s.vlan_id ? { vid: s.vlan_id, name: (s.name || `VLAN ${s.vlan_id}`).slice(0, 64), status: active ? 'active' : 'deprecated', site: c.netbox_site_id, tenant: c.netbox_tenant_id } : null;
    const pBody = { prefix: s.prefix, status: active ? 'active' : 'deprecated', tenant: c.netbox_tenant_id, vrf: c.netbox_vrf_id || null,
      description: [s.name, s.gateway ? 'gateway ' + s.gateway : '', s.description].filter(Boolean).join(' · ').slice(0, 200),
      ...(v42() ? { scope_type: 'dcim.site', scope_id: c.netbox_site_id } : { site: c.netbox_site_id }) };
    const h = hash([vBody, pBody]);
    if (!force && h === s.netbox_hash && s.netbox_id) { out.push(s); continue; }
    const vlan = vBody ? await upsert('/api/ipam/vlans/', s.netbox_vlan_id, vBody, s.netbox_vlan_id ? null : { vid: s.vlan_id, site_id: c.netbox_site_id }) : null;
    const pid = await upsert('/api/ipam/prefixes/', s.netbox_id, { ...pBody, vlan }, s.netbox_id ? null : { prefix: s.prefix, tenant_id: c.netbox_tenant_id, ...(c.netbox_vrf_id ? { vrf_id: c.netbox_vrf_id } : {}) });
    db.prepare('UPDATE ip_scopes SET netbox_id=?, netbox_vlan_id=?, netbox_hash=? WHERE id=?').run(pid, vlan, h, s.id); own('prefix', pid);
    out.push({ ...s, netbox_id: pid });
  }
  return out;
}

async function pushDevices(c, force) {
  const active = c.active !== 0, scopes = IPS.forCustomer(c.id), used = new Set(), usedIp = new Set();
  const devs = db.prepare("SELECT * FROM devices WHERE customer_id=? AND source!='netbox' ORDER BY id").all(c.id);
  let n = 0;
  for (const d of devs) {
    // Navne skal være unikke på sitet
    let name = String(d.name || d.model || d.mac || 'Enhed ' + d.id).slice(0, 60), i = 2;
    while (used.has(name.toLowerCase())) name = `${String(d.name).slice(0, 55)} (${i++})`;
    used.add(name.toLowerCase());
    const vendor = d.vendor || (d.source === 'omada' ? 'TP-Link' : ['unifi', 'mock'].includes(d.source) ? 'Ubiquiti' : null);
    const body = { name, device_type: await ensureType(vendor, d.model), role: await ensureRole(d.type), site: c.netbox_site_id, tenant: c.netbox_tenant_id,
      status: active ? 'active' : 'decommissioning', serial: (d.serial || '').slice(0, 50), description: (d.location || '').slice(0, 200), comments: d.notes || '',
      primary_ip4: null, primary_ip6: null }; // primær IP sættes igen herunder; ellers kan en IP, der er flyttet til en anden enhed, blokere opdateringen
    // To enheder med samme IP (fx en NVR og et kamera bag NAT): kun den første får IP'en i NetBox
    let ip = String(d.ip || '').trim(); if (usedIp.has(ip)) ip = ''; else if (ip) usedIp.add(ip);
    const fam = net.isIP(ip);
    const h = hash([body, fam ? ip : null, d.mac]);
    if (!force && h === d.netbox_hash && d.netbox_id) continue;
    try {
      const id = await upsert('/api/dcim/devices/', d.netbox_id, body, d.netbox_id ? null : (body.serial ? { serial: body.serial, tenant_id: c.netbox_tenant_id } : { name, site_id: c.netbox_site_id }));
      let ifId = d.netbox_if_id, ipId = d.netbox_ip_id;
      if (fam) {
        // mgmt-interface med enhedens IP som primær IP
        if (!ifId || !(await first('/api/dcim/interfaces/', { id: ifId, device_id: id }))) {
          const ex = await first('/api/dcim/interfaces/', { device_id: id, name: 'mgmt0' });
          ifId = ex ? ex.id : (await call('POST', '/api/dcim/interfaces/', omitEmpty({ device: id, name: 'mgmt0', type: 'virtual', mac_address: !v42() && d.mac ? d.mac : undefined }))).id;
        }
        const sc = scopes.find((s) => IPS.contains(s.prefix, ip));
        const len = sc ? sc.prefix.split('/')[1] : fam === 4 ? 32 : 128;
        const ipBody = { address: `${ip}/${len}`, status: active ? 'active' : 'deprecated', tenant: c.netbox_tenant_id, vrf: c.netbox_vrf_id || null, assigned_object_type: 'dcim.interface', assigned_object_id: ifId, description: name };
        ipId = await upsert('/api/ipam/ip-addresses/', ipId, ipBody, ipId ? null : { address: ip, tenant_id: c.netbox_tenant_id, ...(c.netbox_vrf_id ? { vrf_id: c.netbox_vrf_id } : {}) });
        await call('PATCH', `/api/dcim/devices/${id}/`, fam === 4 ? { primary_ip4: ipId } : { primary_ip6: ipId });
        if (v42() && d.mac) { // NetBox 4.2+: MAC-adresser er egne objekter
          try {
            const mx = await first('/api/dcim/mac-addresses/', { interface_id: ifId, mac_address: d.mac });
            const mid = mx ? mx.id : (await call('POST', '/api/dcim/mac-addresses/', { mac_address: d.mac, assigned_object_type: 'dcim.interface', assigned_object_id: ifId })).id;
            await call('PATCH', `/api/dcim/interfaces/${ifId}/`, { primary_mac_address: mid });
          } catch (e) { console.error('NetBox MAC:', d.name, e.message); }
        }
      } else if (ipId) { // IP fjernet i portalen
        await call('PATCH', `/api/ipam/ip-addresses/${ipId}/`, { status: 'deprecated' }).catch(() => {});
        ipId = null;
      }
      db.prepare('UPDATE devices SET netbox_id=?, netbox_if_id=?, netbox_ip_id=?, netbox_hash=? WHERE id=?').run(id, ifId || null, ipId || null, h, d.id); own('device', id);
      n++;
    } catch (e) { throw new Error(`${d.name}: ${e.message}`); }
  }
  return n;
}

// ---------- NetBox → portal ----------
const TYPE_OF = Object.fromEntries(Object.keys(ROLE).map((t) => [roleSlug(t), t]));
function guessType(role) {
  const s = String(role?.slug || role?.name || '').toLowerCase();
  if (TYPE_OF[s]) return TYPE_OF[s];
  for (const [re, t] of [[/router|gateway|gw/, 'gateway'], [/firewall|fw/, 'firewall'], [/switch/, 'switch'], [/access|wifi|wlan|ap\b/, 'ap'], [/server|host|hypervisor/, 'server'],
    [/nas|storage/, 'nas'], [/print/, 'printer'], [/cam/, 'camera'], [/ups|power/, 'ups'], [/phone|voip/, 'phone']]) if (re.test(s)) return t;
  return 'other';
}
async function pull(customers) {
  if (cfg('netbox_import') === '0') return { devices: 0, scopes: 0 };
  const byTenant = new Map(), bySite = new Map();
  for (const c of customers) { if (c.netbox_tenant_id) byTenant.set(c.netbox_tenant_id, c); if (c.netbox_site_id) bySite.set(c.netbox_site_id, c); }
  const owner = (o) => (o.tenant && byTenant.get(o.tenant.id)) || (o.site && bySite.get(o.site.id)) || (o.scope_type === 'dcim.site' && o.scope_id && bySite.get(o.scope_id)) || null;
  const ownDev = owned('device'), ownPfx = owned('prefix');
  for (const r of db.prepare("SELECT netbox_id FROM devices WHERE netbox_id IS NOT NULL AND source!='netbox'").all()) ownDev.add(r.netbox_id);
  for (const r of db.prepare("SELECT netbox_id FROM ip_scopes WHERE netbox_id IS NOT NULL AND source='portal'").all()) ownPfx.add(r.netbox_id);
  const tag = tagSlug();
  // Hent alt først. Fejler en hentning, røres portalen ikke (ellers ville importerede enheder forsvinde).
  const devs = (await all('/api/dcim/devices/', { tag })).filter((d) => !ownDev.has(d.id));
  const pfx = (await all('/api/ipam/prefixes/', { tag })).filter((p) => !ownPfx.has(p.id));
  let nd = 0, np = 0;
  db.transaction(() => {
    const seen = new Set();
    for (const d of devs) {
      const c = owner(d); if (!c) continue;
      const row = { name: (d.name || d.display || 'Enhed ' + d.id).slice(0, 80), vendor: d.device_type?.manufacturer?.name || null, model: d.device_type?.model || null, type: guessType(d.role || d.device_role),
        serial: (d.serial || '').toUpperCase() || null, ip: (d.primary_ip?.address || '').split('/')[0] || null, location: d.location?.name || d.rack?.name || d.description || null, notes: d.comments || null };
      const ex = db.prepare("SELECT id FROM devices WHERE source='netbox' AND netbox_id=?").get(d.id);
      if (ex) db.prepare("UPDATE devices SET customer_id=?, name=?, vendor=?, model=?, type=?, serial=?, ip=?, location=?, notes=? WHERE id=?").run(c.id, row.name, row.vendor, row.model, row.type, row.serial, row.ip, row.location, row.notes, ex.id);
      else db.prepare("INSERT INTO devices(customer_id, external_id, name, vendor, model, type, serial, ip, location, notes, status, source, product_line, netbox_id) VALUES (?,?,?,?,?,?,?,?,?,?,'manual','netbox','network',?)")
        .run(c.id, 'netbox:' + d.id, row.name, row.vendor, row.model, row.type, row.serial, row.ip, row.location, row.notes, d.id);
      seen.add(d.id); nd++;
    }
    const gone = db.prepare("SELECT id, netbox_id FROM devices WHERE source='netbox'").all().filter((r) => !seen.has(r.netbox_id));
    for (const r of gone) db.prepare('DELETE FROM devices WHERE id=?').run(r.id);
    const seenP = new Set();
    for (const p of pfx) {
      const c = owner(p); if (!c) continue;
      const pre = IPS.normPrefix(p.prefix) || p.prefix;
      const ex = db.prepare("SELECT id FROM ip_scopes WHERE source='netbox' AND netbox_id=?").get(p.id);
      const vals = [c.id, (p.vlan?.name || '').slice(0, 80) || null, pre, p.vlan?.vid || null, (p.description || '').slice(0, 200) || null];
      if (ex) db.prepare('UPDATE ip_scopes SET customer_id=?, name=?, prefix=?, vlan_id=?, description=? WHERE id=?').run(...vals, ex.id);
      else db.prepare("INSERT INTO ip_scopes(customer_id, name, prefix, vlan_id, description, source, netbox_id) VALUES (?,?,?,?,?,'netbox',?)").run(...vals, p.id);
      seenP.add(p.id); np++;
    }
    for (const r of db.prepare("SELECT id, netbox_id FROM ip_scopes WHERE source='netbox'").all()) if (!seenP.has(r.netbox_id)) db.prepare('DELETE FROM ip_scopes WHERE id=?').run(r.id);
  })();
  return { devices: nd, scopes: np };
}

// Kabler på kundens site → "forbundet via" og porte i topologien (kun enheder, portalen kender)
async function pullCables(c) {
  if (cfg('netbox_import') === '0' || !c.netbox_site_id) return 0;
  const end = (t) => (t || []).find((x) => x.object_type === 'dcim.interface' && x.object?.device?.id);
  const cables = [];
  for (const k of await all('/api/dcim/cables/', { site_id: c.netbox_site_id })) {
    const a = end(k.a_terminations), b = end(k.b_terminations);
    if (a && b) cables.push({ a: a.object.device.id, ai: a.object.name || null, b: b.object.device.id, bi: b.object.name || null });
  }
  return require('./topology').fromNetboxCables(c.id, cables);
}

// ---------- Kørsel ----------
let last = null, running = null;
async function syncOne(c, force) {
  try {
    c = await adoptTenant(c);
    c = await pushCustomer(c, force);
    await pushScopes(c, force);
    const n = await pushDevices(c, force);
    db.prepare("UPDATE customers SET netbox_error=NULL, netbox_synced_at=datetime('now') WHERE id=?").run(c.id);
    return n;
  } catch (e) {
    db.prepare("UPDATE customers SET netbox_error=?, netbox_synced_at=datetime('now') WHERE id=?").run(String(e.message).slice(0, 500), c.id);
    throw e;
  }
}
async function sync({ force = false, only = null } = {}) {
  if (!on()) throw new Error('Udfyld adresse og API-token.');
  if (running) return running;
  running = (async () => {
    stats = { created: 0, updated: 0 }; cache = new Map();
    const res = { at: new Date().toISOString(), ok: true, customers: 0, devices: 0, imported: { devices: 0, scopes: 0 }, errors: [] };
    try {
      await version(); await ensureTag();
      const list = db.prepare(`SELECT * FROM customers${only ? ' WHERE id=?' : ''} ORDER BY id`).all(...(only ? [only] : []));
      for (const c of list) {
        try { res.devices += await syncOne(c, force); res.customers++; } catch (e) { res.errors.push(`${c.name}: ${e.message}`); console.error('NetBox:', c.name, e.message); }
      }
      if (!only) res.imported = await pull(db.prepare('SELECT * FROM customers').all());
      // Kablerne efter importen, så NetBox-enhederne findes
      for (const c of db.prepare(`SELECT * FROM customers WHERE netbox_site_id IS NOT NULL${only ? ' AND id=?' : ''}`).all(...(only ? [only] : []))) {
        try { await pullCables(c); } catch (e) { res.errors.push(`${c.name} (kabler): ${e.message}`); console.error('NetBox-kabler:', c.name, e.message); }
      }
    } catch (e) { res.ok = false; res.errors.unshift(e.message); console.error('NetBox:', e.message); }
    res.created = stats.created; res.updated = stats.updated; res.version = ver?.text || null;
    if (!only) last = res;
    return res;
  })().finally(() => { running = null; stats = null; });
  return running;
}
// Lige efter en ændring på en kunde (oprettet, rettet, ophørt): synk kun den kunde i baggrunden
function soon(customerId) {
  if (!enabled()) return;
  setTimeout(() => { (running || Promise.resolve()).then(() => sync({ only: Number(customerId) })).catch((e) => console.error('NetBox:', e.message)); }, 500);
}
// Bruges før portalen sletter noget: sæt det som udfaset i NetBox i stedet (portalen sletter aldrig i NetBox)
async function retire(kind, id) {
  if (!enabled() || !id) return;
  const [path, status] = { device: ['/api/dcim/devices/', 'decommissioning'], prefix: ['/api/ipam/prefixes/', 'deprecated'], vlan: ['/api/ipam/vlans/', 'deprecated'], site: ['/api/dcim/sites/', 'retired'], ip: ['/api/ipam/ip-addresses/', 'deprecated'] }[kind];
  try { await call('PATCH', `${path}${id}/`, { status }); } catch (e) { if (e.status !== 404) console.error('NetBox:', kind, id, e.message); }
}
// Læser kundens NetBox-ID'er med det samme (før kunden slettes i portalen), og sætter dem som udfaset bagefter
function retireCustomer(c) {
  if (!enabled() || !c) return Promise.resolve();
  const devs = db.prepare("SELECT netbox_id, netbox_ip_id FROM devices WHERE customer_id=? AND source!='netbox' AND netbox_id IS NOT NULL").all(c.id);
  const scopes = db.prepare("SELECT netbox_id, netbox_vlan_id FROM ip_scopes WHERE customer_id=? AND source='portal' AND netbox_id IS NOT NULL").all(c.id);
  return (async () => {
    for (const d of devs) { await retire('device', d.netbox_id); await retire('ip', d.netbox_ip_id); }
    for (const s of scopes) { await retire('prefix', s.netbox_id); await retire('vlan', s.netbox_vlan_id); }
    await retire('site', c.netbox_site_id);
    if (c.netbox_tenant_id) await call('PATCH', `/api/tenancy/tenants/${c.netbox_tenant_id}/`, { description: `MSP-portal · slettet i portalen ${new Date().toISOString().slice(0, 10)}` }).catch(() => {});
  })().catch((e) => console.error('NetBox:', e.message));
}
let lastTick = 0;
function tick() {
  if (!enabled()) return;
  const every = Math.max(5, Number(cfg('netbox_minutes')) || 15) * 60e3;
  if (Date.now() - lastTick < every) return;
  lastTick = Date.now();
  sync().catch((e) => console.error('NetBox:', e.message));
}

module.exports = { on, enabled, sync, soon, retire, retireCustomer, tick, state: () => last, webUrl, slugify, guessType };
