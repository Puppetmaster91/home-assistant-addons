// Overvågningsmotor: checks pr. kunde, som køres af portalen eller af en probe hos kunden.
// IP-overlap: et check hører altid til én kunde og (valgfrit) én probe. Proben henter kun sine egne checks og
// rapporterer på checkets id, så 10.1.0.10 hos to kunder aldrig blandes sammen. Intet slås op på IP alene.
const crypto = require('crypto');
const { db, audit } = require('./db');
const C = require('./checks');

db.exec(`
CREATE TABLE IF NOT EXISTS probes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, enabled INTEGER NOT NULL DEFAULT 1,
  last_seen TEXT, last_ip TEXT, hostname TEXT, version TEXT, created_by INTEGER, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS monitors (
  id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  device_id INTEGER REFERENCES devices(id) ON DELETE SET NULL, probe_id INTEGER REFERENCES probes(id) ON DELETE SET NULL,
  name TEXT NOT NULL, type TEXT NOT NULL, target TEXT NOT NULL, port INTEGER, config TEXT NOT NULL DEFAULT '{}', template TEXT,
  interval_s INTEGER NOT NULL DEFAULT 60, timeout_ms INTEGER NOT NULL DEFAULT 5000, retries INTEGER NOT NULL DEFAULT 2, enabled INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL DEFAULT 'pending', raw_state TEXT, fails INTEGER NOT NULL DEFAULT 0, last_value TEXT, last_msg TEXT, last_checked TEXT, last_change TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_mon_cust ON monitors(customer_id);
CREATE INDEX IF NOT EXISTS idx_mon_probe ON monitors(probe_id);
CREATE TABLE IF NOT EXISTS monitor_results (monitor_id INTEGER NOT NULL REFERENCES monitors(id) ON DELETE CASCADE, ts TEXT NOT NULL, state TEXT NOT NULL, value TEXT, ms INTEGER, msg TEXT);
CREATE INDEX IF NOT EXISTS idx_monres ON monitor_results(monitor_id, ts);
`);
{ const ac = db.prepare('PRAGMA table_info(alerts)').all().map((c) => c.name);
  if (!ac.includes('monitor_id')) db.exec('ALTER TABLE alerts ADD COLUMN monitor_id INTEGER');
  if (!ac.includes('probe_id')) db.exec('ALTER TABLE alerts ADD COLUMN probe_id INTEGER'); }

const STATE = { ok: ['ok', 'OK'], warn: ['warn', 'Advarsel'], crit: ['bad', 'Kritisk'], unknown: ['', 'Ukendt'], pending: ['', 'Venter'], paused: ['', 'Pause'] };

// ---------- Skabeloner (virker ud af boksen) ----------
const T = (group, label, type, o) => ({ group, label, type, ...o });
const TEMPLATES = {
  ping: T('Generelt', 'Ping (svartid og tab)', 'ping', { interval_s: 60, config: { warn: 100, crit: 500 } }),
  tcp: T('Generelt', 'TCP-port åben', 'tcp', { port: 443, interval_s: 60, config: {} }),
  web: T('Web', 'Hjemmeside svarer (og SSL-certifikat)', 'http', { interval_s: 120, config: { expect_status: '200-399', warn: 2000, crit: 8000, cert_warn: 21, cert_crit: 7 } }),
  keyword: T('Web', 'Hjemmeside indeholder tekst', 'http', { interval_s: 300, config: { expect_status: '200-399', keyword: '' } }),
  api: T('Web', 'API: værdi i JSON-svar', 'http', { interval_s: 300, config: { expect_status: '200-299', json_path: 'status', expect: '^(ok|healthy|up)$' } }),
  scrape: T('Web', 'Webscrape: tal fra side med regex', 'http', { interval_s: 300, config: { regex: 'Temperatur:\\s*([\\d.]+)', warn: 30, crit: 40 } }),
  dns: T('Generelt', 'DNS-opslag', 'dns', { interval_s: 300, config: {} }),
  snmp_uptime: T('SNMP: alle enheder', 'Oppetid (sysUpTime)', 'snmp', { interval_s: 300, config: { oid: '1.3.6.1.2.1.1.3.0', scale: 1 / 8640000, unit: 'dage', label: 'Oppetid', cmp: '<', warn: 0.01 } }),
  snmp_cpu: T('SNMP: alle enheder', 'CPU-belastning (HOST-RESOURCES)', 'snmp', { interval_s: 120, config: { op: 'walk', oid: '1.3.6.1.2.1.25.3.3.1.2', agg: 'avg', unit: '%', label: 'CPU', warn: 80, crit: 95 } }),
  snmp_if: T('SNMP: switche og routere', 'Port oppe (ifOperStatus, angiv portnummer)', 'snmp', { interval_s: 60, config: { oid: '1.3.6.1.2.1.2.2.1.8.1', label: 'Port', map: { 1: 'ok', 2: 'crit', 7: 'warn' } } }),
  snmp_ifcount: T('SNMP: switche og routere', 'Antal porte oppe', 'snmp', { interval_s: 300, config: { op: 'walk', oid: '1.3.6.1.2.1.2.2.1.8', agg: 'count_eq', agg_value: 1, label: 'Porte oppe', cmp: '<' } }),
  printer_toner: T('SNMP: printere', 'Toner/blæk niveau (første patron)', 'snmp', { interval_s: 900, config: { op: 'ratio', oid: '1.3.6.1.2.1.43.11.1.1.9.1.1', oid2: '1.3.6.1.2.1.43.11.1.1.8.1.1', unit: '%', label: 'Toner', cmp: '<', warn: 20, crit: 5 } }),
  printer_pages: T('SNMP: printere', 'Sidetæller', 'snmp', { interval_s: 3600, config: { oid: '1.3.6.1.2.1.43.10.2.1.4.1.1', label: 'Sider' } }),
  ups_charge: T('SNMP: UPS (UPS-MIB)', 'Batteriniveau', 'snmp', { interval_s: 120, config: { oid: '1.3.6.1.2.1.33.1.2.4.0', unit: '%', label: 'Batteri', cmp: '<', warn: 50, crit: 20 } }),
  ups_runtime: T('SNMP: UPS (UPS-MIB)', 'Resterende driftstid', 'snmp', { interval_s: 120, config: { oid: '1.3.6.1.2.1.33.1.2.3.0', unit: 'min', label: 'Driftstid', cmp: '<', warn: 15, crit: 5 } }),
  ups_source: T('SNMP: UPS (UPS-MIB)', 'Kører på batteri', 'snmp', { interval_s: 60, config: { oid: '1.3.6.1.2.1.33.1.4.1.0', label: 'Strømkilde', map: { 3: 'ok', 4: 'warn', 5: 'crit', 6: 'warn', 7: 'warn' } } }),
  apc_charge: T('SNMP: UPS (APC)', 'APC batteriniveau', 'snmp', { interval_s: 120, config: { oid: '1.3.6.1.4.1.318.1.1.1.2.2.1.0', unit: '%', label: 'Batteri', cmp: '<', warn: 50, crit: 20 } }),
  syno_status: T('SNMP: Synology', 'Systemstatus', 'snmp', { interval_s: 300, config: { oid: '1.3.6.1.4.1.6574.1.1.0', label: 'System', map: { 1: 'ok', 2: 'crit' } } }),
  syno_temp: T('SNMP: Synology', 'Temperatur', 'snmp', { interval_s: 300, config: { oid: '1.3.6.1.4.1.6574.1.2.0', unit: '°C', label: 'Temperatur', warn: 60, crit: 70 } }),
  syno_disks: T('SNMP: Synology', 'Diske (værste status)', 'snmp', { interval_s: 300, config: { op: 'walk', oid: '1.3.6.1.4.1.6574.2.1.1.5', agg: 'max', label: 'Diskstatus', map: { 1: 'ok', 2: 'ok', 3: 'warn', 4: 'crit', 5: 'crit' } } }),
  syno_raid: T('SNMP: Synology', 'RAID (værste status)', 'snmp', { interval_s: 300, config: { op: 'walk', oid: '1.3.6.1.4.1.6574.3.1.1.3', agg: 'max', label: 'RAID', warn: 1, crit: 10 } }),
  qnap_temp: T('SNMP: QNAP', 'Systemtemperatur', 'snmp', { interval_s: 300, config: { oid: '1.3.6.1.4.1.24681.1.2.6.0', extract: '(\\d+)', unit: '°C', label: 'Temperatur', warn: 60, crit: 70 } }),
  qnap_disks: T('SNMP: QNAP', 'Diske, der ikke er GOOD', 'snmp', { interval_s: 300, config: { op: 'walk', oid: '1.3.6.1.4.1.24681.1.2.11.1.7', agg: 'count_ne', agg_value: 'GOOD', label: 'Diske med fejl', crit: 0 } }),
  snmp_custom: T('SNMP: egen OID', 'Egen OID (get, walk eller procent)', 'snmp', { interval_s: 300, config: { oid: '' } }),
};

// ---------- Validering ----------
const clean = (v, n = 200) => String(v ?? '').trim().slice(0, n);
const numOr = (v, d) => (v === '' || v == null || isNaN(Number(v)) ? d : Number(v));
function fields(b) {
  const tpl = TEMPLATES[b.template] || null;
  const type = C.TYPES[b.type] ? b.type : tpl?.type || 'ping';
  const cfg = {};
  const keep = { http: ['method', 'expect_status', 'keyword', 'not_keyword', 'regex', 'json_path', 'expect', 'headers', 'body', 'cert_warn', 'cert_crit', 'insecure', 'follow'],
    snmp: ['version', 'community', 'v3_user', 'v3_level', 'v3_auth', 'v3_auth_key', 'v3_priv', 'v3_priv_key', 'op', 'oid', 'oid2', 'agg', 'agg_value', 'extract', 'scale', 'unit', 'label', 'expect'],
    ping: ['count', 'loss_warn', 'loss_crit'], dns: ['expect'], tcp: [] }[type];
  for (const k of [...keep, 'warn', 'crit', 'cmp']) { const v = b['c_' + k]; if (v !== undefined && String(v).trim() !== '') cfg[k] = String(v).slice(0, 4000); }
  if (cfg.insecure) cfg.insecure = true; if (b.c_follow === '0') cfg.follow = false;
  if (b.c_map) { try { const mp = JSON.parse(b.c_map); if (mp && typeof mp === 'object') cfg.map = mp; } catch { /* ignoreres */ } }
  if (cfg.scale) cfg.scale = Number(cfg.scale) || undefined;
  const target = clean(b.target, 500);
  return { type, target, name: clean(b.name, 120) || `${C.TYPES[type]} ${target}`.slice(0, 120), port: numOr(b.port, null), template: tpl ? b.template : null,
    interval_s: Math.min(86400, Math.max(30, Math.round(numOr(b.interval_s, 60)))), timeout_ms: Math.min(60000, Math.max(500, Math.round(numOr(b.timeout_ms, 5000)))),
    retries: Math.min(10, Math.max(1, Math.round(numOr(b.retries, 2)))), config: cfg };
}
function validate(f) {
  if (!f.target) return 'Angiv et mål (IP, værtsnavn eller adresse).';
  if (f.type === 'http' && !/^https?:\/\//i.test(f.target)) return 'HTTP-checks skal have en adresse, der starter med http:// eller https://.';
  if (f.type !== 'http' && !/^[A-Za-z0-9.:\-_[\]%]+$/.test(f.target)) return 'Målet må kun være en IP-adresse eller et værtsnavn.';
  if (f.type === 'tcp' && !(f.port > 0 && f.port < 65536)) return 'Angiv en port mellem 1 og 65535.';
  if (f.type === 'snmp' && !f.config.oid) return 'Angiv en OID.';
  if (f.config.regex) { try { new RegExp(f.config.regex); } catch { return 'Regex er ugyldigt.'; } }
  if (f.config.expect && f.type !== 'dns') { try { new RegExp(f.config.expect); } catch { return 'Forventet værdi (regex) er ugyldig.'; } }
  return null;
}
const parse = (m) => ({ ...m, config: (() => { try { return JSON.parse(m.config || '{}'); } catch { return {}; } })() });

// ---------- Resultater og alarmer ----------
const inPme = (m) => { try { const K = require('./cases'); return m.device_id ? !!K.activeMaintenance(m.customer_id, m.device_id) : !!db.prepare('SELECT 1 FROM maintenance WHERE customer_id=? AND device_ids IS NULL AND starts_at<=? AND ends_at>=?').get(m.customer_id, new Date().toISOString(), new Date().toISOString()); } catch { return false; } };
function record(m, r) {
  const ts = r.ts && !isNaN(Date.parse(r.ts)) ? new Date(r.ts).toISOString() : new Date().toISOString();
  const state = STATE[r.state] && !['pending', 'paused'].includes(r.state) ? r.state : 'unknown';
  const value = r.value == null ? null : String(r.value).slice(0, 200), msg = String(r.msg || '').slice(0, 300);
  db.prepare('INSERT INTO monitor_results(monitor_id,ts,state,value,ms,msg) VALUES (?,?,?,?,?,?)').run(m.id, ts, state, value, Number(r.ms) || null, msg);
  // Bekræftet tilstand: ok/advarsel slår igennem med det samme, kritisk først efter "retries" fejl i træk
  const fails = state === 'crit' ? m.fails + 1 : 0;
  let eff = m.state;
  if (state === 'crit') { if (fails >= m.retries) eff = 'crit'; } else eff = state;
  const changed = eff !== m.state;
  db.prepare(`UPDATE monitors SET raw_state=?, fails=?, state=?, last_value=?, last_msg=?, last_checked=?${changed ? ', last_change=?' : ''} WHERE id=?`)
    .run(...[state, fails, eff, value, msg, ts, ...(changed ? [ts] : []), m.id]);
  if (changed) transition({ ...m, state: eff, last_msg: msg }, m.state, eff);
  return eff;
}
function transition(m, from, to) {
  const open = db.prepare('SELECT * FROM alerts WHERE monitor_id=? AND resolved_at IS NULL').get(m.id);
  if (to === 'crit' && !open && !inPme(m)) {
    const c = db.prepare('SELECT name FROM customers WHERE id=?').get(m.customer_id);
    db.prepare("INSERT INTO alerts(customer_id,device_id,type,message,monitor_id) VALUES (?,?,'monitor',?,?)").run(m.customer_id, m.device_id, `${m.name}: ${m.last_msg || 'kritisk'}`.slice(0, 300), m.id);
    audit(null, 'monitor.crit', m.customer_id, `${c?.name || ''}: ${m.name}`);
  } else if (to !== 'crit' && to !== 'unknown' && open) {
    db.prepare("UPDATE alerts SET resolved_at=datetime('now') WHERE id=?").run(open.id);
    if (open.ticket_id) db.prepare('INSERT INTO ticket_messages(ticket_id,user_id,body,internal) VALUES (?,?,?,1)').run(open.ticket_id, null, `Checket "${m.name}" er ${STATE[to][1].toLowerCase()} igen (${m.last_msg}). Alarmen er løst. Luk sagen, når årsagen er fundet.`);
  }
}

// ---------- Portalens egen afvikling ----------
let running = 0; const busy = new Set();
async function runOne(m) {
  if (busy.has(m.id)) return null;
  busy.add(m.id); running++;
  try { const r = await C.run(parse(m)); const fresh = db.prepare('SELECT * FROM monitors WHERE id=?').get(m.id); if (fresh) record(fresh, r); return r; }
  finally { busy.delete(m.id); running--; }
}
function due() {
  const nowIso = new Date().toISOString();
  return db.prepare('SELECT * FROM monitors WHERE enabled=1 AND probe_id IS NULL').all()
    .filter((m) => !m.last_checked || Date.parse(m.last_checked) + m.interval_s * 1000 <= Date.parse(nowIso) + 2000);
}
function tick() {
  for (const m of due()) { if (running >= 20) break; runOne(m).catch((e) => console.error('Check-fejl:', e.message)); }
  probeWatch();
}
let lastClean = 0;
function cleanup() {
  if (Date.now() - lastClean < 6 * 3600e3) return; lastClean = Date.now();
  db.prepare('DELETE FROM monitor_results WHERE ts < ?').run(new Date(Date.now() - 31 * 864e5).toISOString());
}

// ---------- Prober ----------
const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
function createProbe(customerId, name, userId) {
  const token = 'mp_' + crypto.randomBytes(24).toString('hex');
  const id = db.prepare('INSERT INTO probes(customer_id,name,token_hash,created_by) VALUES (?,?,?,?)').run(customerId, name, hash(token), userId).lastInsertRowid;
  return { id, token };
}
function rotateProbe(id) { const token = 'mp_' + crypto.randomBytes(24).toString('hex'); db.prepare('UPDATE probes SET token_hash=? WHERE id=?').run(hash(token), id); return token; }
const probeByToken = (t) => (/^mp_[0-9a-f]{48}$/.test(String(t || '')) ? db.prepare('SELECT * FROM probes WHERE token_hash=? AND enabled=1').get(hash(t)) : null);
const OFFLINE_S = 300;
const probeOnline = (p) => !!p.last_seen && Date.now() - Date.parse(p.last_seen) < OFFLINE_S * 1000;
function probeWatch() {
  for (const p of db.prepare('SELECT * FROM probes WHERE enabled=1 AND last_seen IS NOT NULL').all()) {
    const open = db.prepare("SELECT * FROM alerts WHERE probe_id=? AND type='probe' AND resolved_at IS NULL").get(p.id);
    if (!probeOnline(p)) {
      if (!open) db.prepare("INSERT INTO alerts(customer_id,type,message,probe_id) VALUES (?,'probe',?,?)").run(p.customer_id, `Proben ${p.name} har ikke meldt sig i over 5 minutter`, p.id);
      db.prepare("UPDATE monitors SET state='unknown', last_msg='Proben er offline' WHERE probe_id=? AND enabled=1 AND state!='unknown'").run(p.id);
    } else if (open) db.prepare("UPDATE alerts SET resolved_at=datetime('now') WHERE id=?").run(open.id);
  }
  cleanup();
}
// Hvad proben skal køre: kun dens egne checks, uden kundens øvrige data
function probeConfig(p) {
  return db.prepare('SELECT id, type, target, port, config, interval_s, timeout_ms FROM monitors WHERE probe_id=? AND enabled=1').all(p.id).map(parse);
}
function probeResults(p, list) {
  const own = new Map(db.prepare('SELECT * FROM monitors WHERE probe_id=?').all(p.id).map((m) => [m.id, m]));
  let n = 0;
  for (const r of [].concat(list || []).slice(0, 2000).sort((a, b) => String(a.ts).localeCompare(String(b.ts)))) {
    const m = own.get(Number(r.id)); if (!m || !m.enabled) continue; // kun probens egne checks
    const eff = record(m, r); own.set(m.id, { ...m, state: eff, fails: r.state === 'crit' ? m.fails + 1 : 0 }); n++;
  }
  return n;
}

const forCustomer = (cid) => db.prepare('SELECT m.*, d.name dname, p.name pname FROM monitors m LEFT JOIN devices d ON d.id=m.device_id LEFT JOIN probes p ON p.id=m.probe_id WHERE m.customer_id=? ORDER BY CASE m.state WHEN \'crit\' THEN 0 WHEN \'warn\' THEN 1 WHEN \'unknown\' THEN 2 ELSE 3 END, m.name').all(cid).map(parse);
const probesFor = (cid) => db.prepare('SELECT p.*, (SELECT COUNT(*) FROM monitors m WHERE m.probe_id=p.id) n FROM probes p WHERE customer_id=? ORDER BY name').all(cid).map((p) => ({ ...p, online: probeOnline(p) }));

module.exports = { STATE, TEMPLATES, fields, validate, parse, record, runOne, tick, createProbe, rotateProbe, probeByToken, probeOnline, probeConfig, probeResults, forCustomer, probesFor, hash };
