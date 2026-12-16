// Zabbix og SolarWinds Orion: aktive problemer bliver til alarmer (og dermed incidents) på den rigtige kunde
// og løses, når de forsvinder i kilden.
const http = require('http');
const https = require('https');
const { db, getSettings, setSetting } = require('./db');
const { cfg } = require('./config');

{ const ac = db.prepare('PRAGMA table_info(alerts)').all().map((c) => c.name);
  if (!ac.includes('ext_source')) db.exec('ALTER TABLE alerts ADD COLUMN ext_source TEXT');
  if (!ac.includes('ext_id')) db.exec('ALTER TABLE alerts ADD COLUMN ext_id TEXT'); }
db.exec('CREATE INDEX IF NOT EXISTS idx_alerts_ext ON alerts(ext_source, ext_id)');

function request(url, { method = 'GET', headers = {}, body, insecure = false, timeout = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    let u; try { u = new URL(url); } catch { return reject(new Error('Ugyldig adresse')); }
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, { method, headers: { Accept: 'application/json', ...headers }, timeout, rejectUnauthorized: !insecure }, (res) => {
      const chunks = []; res.on('data', (d) => chunks.push(d));
      res.on('end', () => { const txt = Buffer.concat(chunks).toString('utf8'); if (res.statusCode === 401 || res.statusCode === 403) return reject(new Error(`Adgang nægtet (${res.statusCode}). Tjek bruger, token eller rettigheder.`)); if (res.statusCode >= 400) return reject(new Error(`HTTP ${res.statusCode}: ${txt.slice(0, 160)}`)); try { resolve(JSON.parse(txt)); } catch { reject(new Error('Svaret er ikke JSON. Er adressen rigtig?')); } });
    });
    req.on('timeout', () => req.destroy(new Error('Timeout')));
    req.on('error', (e) => reject(new Error(e.code === 'DEPTH_ZERO_SELF_SIGNED_CERT' || e.code === 'SELF_SIGNED_CERT_IN_CHAIN' ? 'Selvsigneret certifikat. Slå "Acceptér selvsigneret certifikat" til.' : e.message)));
    if (body) req.write(typeof body === 'string' ? body : JSON.stringify(body));
    req.end();
  });
}

// ---------- Kunde-opslag ----------
function customerIndex() {
  const all = db.prepare('SELECT id, name, code FROM customers').all(), m = new Map();
  for (const c of all) { m.set(c.name.toLowerCase(), c.id); if (c.code) m.set(c.code.toLowerCase(), c.id); }
  return m;
}
function mapLines(txt, idx) {
  const out = new Map();
  for (const line of String(txt || '').split('\n')) { const i = line.lastIndexOf('='); if (i < 1) continue; const k = line.slice(0, i).trim().toLowerCase(), v = line.slice(i + 1).trim().toLowerCase(); if (idx.has(v)) out.set(k, idx.get(v)); }
  return out;
}

// ---------- Zabbix ----------
async function zabbixCall(method, params) {
  const url = cfg('zabbix_url').replace(/\/$/, '').replace(/\/api_jsonrpc\.php$/, '') + '/api_jsonrpc.php';
  const r = await request(url, { method: 'POST', headers: { 'Content-Type': 'application/json-rpc', Authorization: 'Bearer ' + cfg('zabbix_token') }, body: { jsonrpc: '2.0', method, params, id: 1 }, insecure: cfg('zabbix_insecure') === '1' });
  if (r.error) throw new Error(`Zabbix: ${r.error.message} ${r.error.data || ''}`.trim());
  return r.result;
}
async function zabbixProblems() {
  if (!cfg('zabbix_url') || !cfg('zabbix_token')) throw new Error('Angiv adresse og API-token.');
  const min = Math.min(5, Math.max(0, Number(cfg('zabbix_min_severity')) || 0));
  const probs = await zabbixCall('problem.get', { output: ['eventid', 'objectid', 'name', 'severity', 'clock'], selectTags: 'extend', recent: false, severities: [0, 1, 2, 3, 4, 5].filter((s) => s >= min), sortfield: ['eventid'], sortorder: 'DESC', limit: 2000 });
  if (!probs.length) return [];
  const ev = await zabbixCall('event.get', { eventids: probs.map((p) => p.eventid), selectHosts: ['hostid', 'host', 'name'], output: ['eventid'] });
  const hostOf = new Map(ev.map((e) => [e.eventid, e.hosts?.[0]]));
  const hostids = [...new Set(ev.flatMap((e) => (e.hosts || []).map((h) => h.hostid)))];
  let hosts = [];
  if (hostids.length) {
    try { hosts = await zabbixCall('host.get', { hostids, output: ['hostid'], selectHostGroups: ['name'], selectTags: 'extend' }); }
    catch { hosts = await zabbixCall('host.get', { hostids, output: ['hostid'], selectGroups: ['name'], selectTags: 'extend' }); } // Zabbix før 6.2
  }
  const hInfo = new Map(hosts.map((h) => [h.hostid, { groups: (h.hostgroups || h.groups || []).map((g) => g.name), tags: h.tags || [] }]));
  const SEV = ['Ikke klassificeret', 'Information', 'Advarsel', 'Gennemsnitlig', 'Høj', 'Katastrofe'];
  return probs.map((p) => { const h = hostOf.get(p.eventid), hi = h ? hInfo.get(h.hostid) || { groups: [], tags: [] } : { groups: [], tags: [] };
    return { id: p.eventid, title: `${h ? (h.name || h.host) + ': ' : ''}${p.name}`, severity: `${SEV[p.severity] || p.severity}`, keys: [...[...p.tags, ...hi.tags].filter((t) => /^(customer|kunde)$/i.test(t.tag)).map((t) => t.value), ...hi.groups, h?.name, h?.host].filter(Boolean), label: hi.groups[0] || h?.name || '?' }; });
}

// ---------- SolarWinds Orion (SWIS) ----------
async function orionProblems() {
  if (!cfg('orion_url') || !cfg('orion_user')) throw new Error('Angiv server og bruger.');
  const prop = cfg('orion_property') || 'Customer';
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(prop)) throw new Error('Navnet på custom property må kun indeholde bogstaver, tal og _.');
  const sev = String(cfg('orion_severities') || '1,2,3').split(',').map(Number).filter((x) => Number.isInteger(x) && x >= 0 && x <= 4);
  const query = `SELECT aa.AlertActiveID AS Id, aa.TriggeredDateTime AS Ts, aa.TriggeredMessage AS Msg, ao.EntityCaption AS Entity, ao.RelatedNodeCaption AS Node, ac.Name AS AlertName, ac.Severity AS Sev, ncp.${prop} AS Cust
    FROM Orion.AlertActive aa INNER JOIN Orion.AlertObjects ao ON aa.AlertObjectID = ao.AlertObjectID INNER JOIN Orion.AlertConfigurations ac ON ao.AlertID = ac.AlertID
    LEFT JOIN Orion.NodesCustomProperties ncp ON ncp.NodeID = ao.RelatedNodeID`;
  const url = cfg('orion_url').replace(/\/$/, '').replace(/\/SolarWinds.*$/i, '') + '/SolarWinds/InformationService/v3/Json/Query';
  const r = await request(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from(`${cfg('orion_user')}:${cfg('orion_pass')}`).toString('base64') }, body: { query }, insecure: cfg('orion_insecure') !== '0' });
  const SEV = ['Information', 'Advarsel', 'Kritisk', 'Alvorlig', 'Notits'];
  return (r.results || []).filter((x) => sev.includes(Number(x.Sev))).map((x) => ({ id: String(x.Id), title: `${x.Node || x.Entity || ''}${x.Node || x.Entity ? ': ' : ''}${x.AlertName}${x.Entity && x.Entity !== x.Node ? ' (' + x.Entity + ')' : ''}`, severity: SEV[x.Sev] || String(x.Sev), keys: [x.Cust, x.Node, x.Entity].filter(Boolean), label: x.Cust || x.Node || '?' }));
}

// ---------- Synkronisering ----------
const SRC = { zabbix: { name: 'Zabbix', fetch: zabbixProblems, map: 'zabbix_map' }, orion: { name: 'Orion', fetch: orionProblems, map: 'orion_map' } };
async function sync(k) {
  const S = SRC[k], at = new Date().toISOString();
  try {
    const items = await S.fetch(), idx = customerIndex(), extra = mapLines(cfg(S.map), idx);
    const find = (it) => { for (const key of it.keys) { const l = String(key).toLowerCase(); if (extra.has(l)) return extra.get(l); if (idx.has(l)) return idx.get(l); } return null; };
    let created = 0, resolved = 0, mapped = 0; const unmapped = new Set(), seen = new Set();
    for (const it of items) {
      const cid = find(it); if (!cid) { unmapped.add(it.label); continue; }
      mapped++; seen.add(it.id);
      if (!db.prepare('SELECT 1 FROM alerts WHERE ext_source=? AND ext_id=? AND resolved_at IS NULL').get(k, it.id)) {
        db.prepare('INSERT INTO alerts(customer_id,type,message,ext_source,ext_id) VALUES (?,?,?,?,?)').run(cid, k, `${S.name} (${it.severity}): ${it.title}`.slice(0, 300), k, it.id); created++;
      }
    }
    for (const a of db.prepare('SELECT * FROM alerts WHERE ext_source=? AND resolved_at IS NULL').all(k)) {
      if (seen.has(a.ext_id)) continue;
      db.prepare("UPDATE alerts SET resolved_at=datetime('now') WHERE id=?").run(a.id); resolved++;
      if (a.ticket_id) db.prepare('INSERT INTO ticket_messages(ticket_id,user_id,body,internal) VALUES (?,?,?,1)').run(a.ticket_id, null, `${S.name} har løst problemet. Alarmen er løst. Luk sagen, når årsagen er fundet.`);
    }
    if (created) try { require('./alarms').sweep(); } catch { /* sagerne laves ved næste sweep */ }
    const st = { ok: true, at, active: items.length, mapped, created, resolved, unmapped: [...unmapped] };
    setSetting('ext_state_' + k, JSON.stringify(st)); return st;
  } catch (e) {
    const st = { ok: false, at, error: e.message }; setSetting('ext_state_' + k, JSON.stringify(st)); return st;
  }
}
const last = {};
function tick() {
  for (const k of Object.keys(SRC)) {
    if (cfg(k + '_enabled') !== '1') continue;
    const every = Math.max(1, Number(cfg(k + '_poll_minutes')) || 2) * 60e3;
    if (Date.now() - (last[k] || 0) < every) continue;
    last[k] = Date.now();
    sync(k).catch((e) => console.error(`${SRC[k].name}-fejl:`, e.message));
  }
}
function state() { const s = getSettings(), o = {}; for (const k of Object.keys(SRC)) { try { o[k] = JSON.parse(s['ext_state_' + k] || 'null'); } catch { o[k] = null; } } return o; }

module.exports = { sync, tick, state, zabbixProblems, orionProblems, request };
