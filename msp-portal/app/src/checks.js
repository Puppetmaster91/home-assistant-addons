// Overvågnings-checks: ping, TCP, HTTP(S) med statuskode, nøgleord, regex og JSON-sti, DNS og SNMP (v1, v2c og v3).
// Filen bruges både af portalen og af proben ude hos kunden, så den må kun bruge Node selv og net-snmp.
'use strict';
const net = require('net');
const dns = require('dns').promises;
const http = require('http');
const https = require('https');
const { execFile } = require('child_process');

const VERSION = '1';
const num = (v) => (v === '' || v == null || isNaN(Number(v)) ? null : Number(v));
const now = () => Date.now();

// ---------- Tærskler ----------
// cmp '>' (standard): værdi over warn/crit er dårlig. cmp '<': værdi under warn/crit er dårlig.
// map: { "1": "ok", "2": "crit" } for tilstandsværdier. expect: regex, som en tekstværdi skal matche.
function judge(value, cfg = {}, base = 'ok') {
  if (cfg.map && value != null && Object.prototype.hasOwnProperty.call(cfg.map, String(value))) return cfg.map[String(value)];
  if (cfg.expect && value != null && typeof value === 'string') { try { if (!new RegExp(cfg.expect, 'i').test(value)) return 'crit'; } catch { return 'unknown'; } }
  const v = num(value), w = num(cfg.warn), c = num(cfg.crit), lt = cfg.cmp === '<';
  if (v == null) return base;
  const bad = (t) => t != null && (lt ? v < t : v > t);
  if (bad(c)) return 'crit';
  if (bad(w)) return 'warn';
  return base;
}
const worst = (...s) => ['crit', 'warn', 'unknown', 'ok'].find((x) => s.includes(x)) || 'ok';

// ---------- Ping ----------
let noInterval = false; // BusyBox-ping (Alpine) kender ikke altid -i
function pingRaw(m, t, count) {
  const args = ['-c', String(count), '-W', String(t), ...(noInterval ? [] : ['-i', '0.3']), m.target];
  return new Promise((resolve) => execFile('ping', args, { timeout: (t + 1) * count * 1000 + 2000 }, (err, out = '', errOut = '') => resolve({ err, txt: String(out) + String(errOut) })));
}
async function ping(m) {
  const t = Math.max(1, Math.round((m.timeout_ms || 3000) / 1000)), count = Math.min(10, Math.max(1, num(m.config?.count) || 3));
  let { err, txt } = await pingRaw(m, t, count);
  if (!noInterval && /(invalid|unrecognized|illegal) option|usage:/i.test(txt)) { noInterval = true; ({ err, txt } = await pingRaw(m, t, count)); }
  return new Promise((resolve) => {
    {
      const loss = num((/([\d.]+)% packet loss/.exec(txt) || [])[1]);
      const avg = num((/= [\d.]+\/([\d.]+)\//.exec(txt) || [])[1]);
      if (loss == null) return resolve({ state: 'unknown', value: null, msg: (txt.trim().split('\n').pop() || err?.message || 'ping fejlede').slice(0, 200) });
      if (loss >= 100) return resolve({ state: 'crit', value: null, msg: 'Intet svar (100 % tab)' });
      const st = worst(judge(avg, m.config), loss >= (num(m.config?.loss_crit) ?? 100) ? 'crit' : loss >= (num(m.config?.loss_warn) ?? 34) ? 'warn' : 'ok');
      resolve({ state: st, value: avg, msg: `${avg} ms, ${loss} % tab` });
    }
  });
}

// ---------- TCP ----------
function tcp(m) {
  return new Promise((resolve) => {
    const t0 = now(), s = net.connect({ host: m.target, port: Number(m.port) });
    const done = (r) => { s.destroy(); resolve(r); };
    s.setTimeout(m.timeout_ms || 5000, () => done({ state: 'crit', value: null, msg: `Timeout på port ${m.port}` }));
    s.on('connect', () => { const ms = now() - t0; done({ state: judge(ms, m.config), value: ms, msg: `Port ${m.port} svarer på ${ms} ms` }); });
    s.on('error', (e) => done({ state: 'crit', value: null, msg: `Port ${m.port}: ${e.code || e.message}` }));
  });
}

// ---------- DNS ----------
async function dnsCheck(m) {
  const t0 = now();
  try {
    const r = await Promise.race([dns.lookup(m.target, { all: true }), new Promise((_, rej) => setTimeout(() => rej(new Error('Timeout')), m.timeout_ms || 5000))]);
    const ips = r.map((x) => x.address), ms = now() - t0;
    if (m.config?.expect && !ips.some((ip) => ip === m.config.expect)) return { state: 'crit', value: ips.join(', '), msg: `Peger på ${ips.join(', ')}, forventet ${m.config.expect}` };
    return { state: 'ok', value: ms, msg: `${ips.join(', ')} (${ms} ms)` };
  } catch (e) { return { state: 'crit', value: null, msg: `Kan ikke slå op: ${e.code || e.message}` }; }
}

// ---------- HTTP(S) ----------
// JSON-sti: data.items[0].status eller $.data.items.0.status
function jsonPath(obj, p) {
  const parts = String(p || '').replace(/^\$\.?/, '').replace(/\[(\w+)\]/g, '.$1').split('.').filter(Boolean);
  let v = obj; for (const k of parts) { if (v == null) return undefined; v = v[k]; } return v;
}
function request(url, m, redirects = 0) {
  const c = m.config || {};
  return new Promise((resolve, reject) => {
    let u; try { u = new URL(url); } catch { return reject(new Error('Ugyldig adresse')); }
    const lib = u.protocol === 'https:' ? https : u.protocol === 'http:' ? http : null;
    if (!lib) return reject(new Error('Kun http og https'));
    const headers = { 'User-Agent': 'msp-monitor/' + VERSION, Accept: '*/*' };
    for (const line of String(c.headers || '').split('\n')) { const i = line.indexOf(':'); if (i > 0) headers[line.slice(0, i).trim()] = line.slice(i + 1).trim(); }
    if (c.body) headers['Content-Type'] ||= 'application/json';
    const req = lib.request(u, { method: c.method || 'GET', headers, timeout: m.timeout_ms || 10000, rejectUnauthorized: !c.insecure, servername: u.hostname }, (res) => {
      const cert = u.protocol === 'https:' && res.socket.getPeerCertificate ? res.socket.getPeerCertificate() : null;
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && c.follow !== false && redirects < 5) {
        res.resume(); return resolve(request(new URL(res.headers.location, u).toString(), m, redirects + 1));
      }
      const chunks = []; let size = 0;
      res.on('data', (d) => { size += d.length; if (size <= 2 * 1024 * 1024) chunks.push(d); });
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8'), cert, headers: res.headers }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('Timeout')));
    req.on('error', reject);
    if (c.body) req.write(c.body);
    req.end();
  });
}
function statusOk(code, spec) {
  return String(spec || '200-399').split(',').some((p) => { const [a, b] = p.trim().split('-').map(Number); return b ? code >= a && code <= b : code === a; });
}
async function httpCheck(m) {
  const c = m.config || {}, t0 = now();
  let r; try { r = await request(m.target, m); } catch (e) { return { state: 'crit', value: null, msg: e.code ? `${e.code}: ${e.message}`.slice(0, 200) : e.message }; }
  const ms = now() - t0, notes = [`HTTP ${r.status}`, `${ms} ms`];
  let st = statusOk(r.status, c.expect_status) ? 'ok' : 'crit', value = ms;
  if (st === 'crit') notes.push(`forventet ${c.expect_status || '200-399'}`);
  if (c.keyword && !r.body.includes(c.keyword)) { st = 'crit'; notes.push(`"${c.keyword}" mangler`); }
  if (c.not_keyword && r.body.includes(c.not_keyword)) { st = 'crit'; notes.push(`"${c.not_keyword}" fundet`); }
  if (c.regex) {
    let mt; try { mt = new RegExp(c.regex, 'm').exec(r.body); } catch { return { state: 'unknown', value: null, msg: 'Ugyldigt regex' }; }
    if (!mt) { st = 'crit'; notes.push('regex matchede ikke'); } else if (mt[1] !== undefined) { value = num(mt[1]) ?? mt[1]; notes.push(`værdi ${value}`); st = worst(st, judge(value, c)); }
  } else if (c.json_path) {
    let j; try { j = JSON.parse(r.body); } catch { return { state: 'crit', value: null, msg: `HTTP ${r.status}, svaret er ikke JSON` }; }
    const v = jsonPath(j, c.json_path);
    if (v === undefined) { st = 'crit'; notes.push(`${c.json_path} findes ikke`); } else { value = typeof v === 'object' ? JSON.stringify(v).slice(0, 200) : num(v) ?? String(v); notes.push(`${c.json_path} = ${value}`); st = worst(st, judge(value, c)); }
  } else st = worst(st, judge(ms, { warn: c.warn, crit: c.crit }));
  if (r.cert && r.cert.valid_to) {
    const days = Math.floor((Date.parse(r.cert.valid_to) - now()) / 864e5);
    notes.push(`certifikat ${days} dage`);
    if (days < 0) st = 'crit'; else if (days < (num(c.cert_crit) ?? 7)) st = worst(st, 'crit'); else if (days < (num(c.cert_warn) ?? 21)) st = worst(st, 'warn');
  }
  return { state: st, value, msg: notes.join(', ') };
}

// ---------- SNMP ----------
let SNMP = null;
const snmpLib = () => (SNMP ||= require('net-snmp'));
function session(m) {
  const S = snmpLib(), c = m.config || {};
  const opts = { port: Number(m.port) || 161, timeout: m.timeout_ms || 3000, retries: 1, version: c.version === '1' ? S.Version1 : S.Version2c };
  if (c.version === '3') {
    const lvl = { noAuthNoPriv: S.SecurityLevel.noAuthNoPriv, authNoPriv: S.SecurityLevel.authNoPriv, authPriv: S.SecurityLevel.authPriv }[c.v3_level] || S.SecurityLevel.authPriv;
    const user = { name: c.v3_user || '', level: lvl,
      authProtocol: { md5: S.AuthProtocols.md5, sha: S.AuthProtocols.sha, sha256: S.AuthProtocols.sha256, sha512: S.AuthProtocols.sha512 }[c.v3_auth || 'sha'], authKey: c.v3_auth_key || '',
      privProtocol: { des: S.PrivProtocols.des, aes: S.PrivProtocols.aes, aes256: S.PrivProtocols.aes256b }[c.v3_priv || 'aes'], privKey: c.v3_priv_key || '' };
    return S.createV3Session(m.target, user, { ...opts, version: S.Version3 });
  }
  return S.createSession(m.target, c.community || 'public', opts);
}
const vb = (v) => { const S = snmpLib(); if (S.isVarbindError(v)) throw new Error(S.varbindError(v)); return Buffer.isBuffer(v.value) ? v.value.toString('utf8').replace(/\0+$/, '') : typeof v.value === 'bigint' ? Number(v.value) : v.value; };
function snmpGet(s, oids) { return new Promise((res, rej) => s.get(oids, (e, vbs) => (e ? rej(e) : res(vbs.map(vb))))); }
function snmpWalk(s, oid) {
  return new Promise((res, rej) => { const out = []; s.subtree(oid, 20, (vbs) => { for (const v of vbs) out.push(vb(v)); }, (e) => (e ? rej(e) : res(out))); });
}
function agg(vals, how, c) {
  const n = vals.map(num).filter((x) => x != null);
  switch (how) {
    case 'sum': return n.reduce((a, b) => a + b, 0);
    case 'avg': return n.length ? Math.round((n.reduce((a, b) => a + b, 0) / n.length) * 100) / 100 : null;
    case 'min': return n.length ? Math.min(...n) : null;
    case 'max': return n.length ? Math.max(...n) : null;
    case 'count': return vals.length;
    case 'count_eq': return vals.filter((v) => String(v) === String(c.agg_value)).length;
    case 'count_ne': return vals.filter((v) => String(v) !== String(c.agg_value)).length;
    default: return vals[0] ?? null;
  }
}
async function snmpCheck(m) {
  const c = m.config || {}, t0 = now();
  if (!c.oid) return { state: 'unknown', value: null, msg: 'Angiv en OID' };
  let s; try { s = session(m); } catch (e) { return { state: 'unknown', value: null, msg: e.message }; }
  try {
    let value;
    if (c.op === 'walk') { const vals = await snmpWalk(s, c.oid); if (!vals.length) throw new Error('OID-træet er tomt'); value = agg(vals, c.agg || 'first', c); }
    else if (c.op === 'ratio') { const [a, b] = await snmpGet(s, [c.oid, c.oid2]); value = num(b) > 0 && num(a) >= 0 ? Math.round((num(a) / num(b)) * 1000) / 10 : null; if (value == null) throw new Error(`Kan ikke beregne procent (${a}/${b})`); }
    else [value] = await snmpGet(s, [c.oid]);
    if (c.extract && typeof value === 'string') { const mt = new RegExp(c.extract).exec(value); if (mt) value = num(mt[1] ?? mt[0]) ?? (mt[1] ?? mt[0]); }
    if (num(c.scale) && num(value) != null) value = Math.round(num(value) * num(c.scale) * 100) / 100;
    const st = judge(value, c);
    return { state: st, value, msg: `${c.label || 'Værdi'}: ${value}${c.unit ? ' ' + c.unit : ''} (${now() - t0} ms)` };
  } catch (e) {
    return { state: 'crit', value: null, msg: `SNMP: ${e.name === 'RequestTimedOutError' ? 'intet svar (forkert community/bruger, firewall eller SNMP slået fra)' : e.message}`.slice(0, 200) };
  } finally { try { s.close(); } catch { /* lukket */ } }
}

const TYPES = { ping: 'Ping', tcp: 'TCP-port', http: 'HTTP(S) og API', dns: 'DNS', snmp: 'SNMP' };
async function run(m) {
  const t0 = now();
  const fn = { ping, tcp, http: httpCheck, dns: dnsCheck, snmp: snmpCheck }[m.type];
  let r;
  try { r = fn ? await fn(m) : { state: 'unknown', value: null, msg: 'Ukendt type' }; } catch (e) { r = { state: 'unknown', value: null, msg: e.message }; }
  return { ...r, ms: now() - t0, ts: new Date().toISOString() };
}

module.exports = { VERSION, TYPES, run, judge, jsonPath, statusOk };
