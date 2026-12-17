// Overvågning: checks, prober, probe-API og installation af proben
const router = require('express').Router();
const path = require('path');
const { execFile } = require('child_process');
const { db, audit, getSettings } = require('../db');
const M = require('../monitors');
const C = require('../checks');
const { requireRole, flash } = require('../auth');

const STAFF = requireRole('director', 'support');
const back = (cid, anchor = '') => `/customers/${cid}?tab=checks${anchor}`;
const baseUrl = (req) => (getSettings().public_url || process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
const runNow = new Map(); // probe-id → checks, der skal køres ved næste kontakt
const api = require('express').Router(); // monteres før session og CSRF

// ---------- Oversigt på tværs af kunder ----------
router.get('/monitors', STAFF, (req, res) => {
  const all = db.prepare(`SELECT m.*, c.name cname, c.code ccode, p.name pname FROM monitors m JOIN customers c ON c.id=m.customer_id LEFT JOIN probes p ON p.id=m.probe_id
    ORDER BY CASE m.state WHEN 'crit' THEN 0 WHEN 'warn' THEN 1 WHEN 'unknown' THEN 2 WHEN 'pending' THEN 3 ELSE 4 END, c.name, m.name`).all();
  const probes = db.prepare('SELECT p.*, c.name cname, (SELECT COUNT(*) FROM monitors m WHERE m.probe_id=p.id) n FROM probes p JOIN customers c ON c.id=p.customer_id ORDER BY c.name, p.name').all().map((p) => ({ ...p, online: M.probeOnline(p) }));
  const count = (s) => all.filter((m) => m.enabled && m.state === s).length;
  res.render('monitors', { title: 'Overvågning', all, probes, counts: { ok: count('ok'), warn: count('warn'), crit: count('crit'), unknown: count('unknown') + count('pending'), off: all.filter((m) => !m.enabled).length }, M, onlyBad: req.query.alle !== '1' });
});

// ---------- Checks ----------
router.post('/customers/:id/monitors', STAFF, async (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
  if (!c) return res.redirect('/customers');
  const f = M.fields(req.body), err = M.validate(f);
  const probe = Number(req.body.probe_id) ? db.prepare('SELECT * FROM probes WHERE id=? AND customer_id=?').get(req.body.probe_id, c.id) : null;
  const dev = Number(req.body.device_id) ? db.prepare('SELECT * FROM devices WHERE id=? AND customer_id=?').get(req.body.device_id, c.id) : null;
  if (err) { flash(req, 'error', err); return res.redirect(back(c.id)); }
  const row = { ...f, config: JSON.stringify(f.config), customer_id: c.id, probe_id: probe?.id || null, device_id: dev?.id || null };
  let id = Number(req.body.monitor_id) || null;
  if (id) {
    const m = db.prepare('SELECT * FROM monitors WHERE id=? AND customer_id=?').get(id, c.id); if (!m) return res.redirect(back(c.id));
    db.prepare(`UPDATE monitors SET name=@name,type=@type,target=@target,port=@port,config=@config,template=@template,interval_s=@interval_s,timeout_ms=@timeout_ms,retries=@retries,probe_id=@probe_id,device_id=@device_id WHERE id=@id`).run({ ...row, id });
    audit(req.user.id, 'monitor.updated', c.id, f.name, req.ip);
  } else {
    id = db.prepare(`INSERT INTO monitors(customer_id,device_id,probe_id,name,type,target,port,config,template,interval_s,timeout_ms,retries)
      VALUES (@customer_id,@device_id,@probe_id,@name,@type,@target,@port,@config,@template,@interval_s,@timeout_ms,@retries)`).run(row).lastInsertRowid;
    audit(req.user.id, 'monitor.created', c.id, f.name, req.ip);
  }
  const m = db.prepare('SELECT * FROM monitors WHERE id=?').get(id);
  if (!m.probe_id) { const r = await M.runOne(m); flash(req, r?.state === 'ok' ? 'ok' : 'error', `${f.name} er gemt. Første kørsel: ${M.STATE[r?.state || 'unknown'][1]}${r?.msg ? ' – ' + r.msg : ''}.`); }
  else { (runNow.get(m.probe_id) || runNow.set(m.probe_id, new Set()).get(m.probe_id)).add(m.id); flash(req, 'ok', `${f.name} er gemt og køres af proben ${probe.name} inden for et halvt minut.`); }
  res.redirect(back(c.id, '#mon-' + id));
});
// Test et check uden at gemme det (kun fra portalen)
router.post('/customers/:id/monitors/test', STAFF, async (req, res) => {
  const f = M.fields(req.body), err = M.validate(f);
  if (err) return res.json({ ok: false, msg: err });
  if (Number(req.body.probe_id)) return res.json({ ok: false, msg: 'Checks på en probe kan ikke testes herfra, fordi proben står på kundens net. Gem checket, så kører proben det inden for et halvt minut.' });
  const r = await C.run({ ...f });
  res.json({ ok: true, ...r, label: M.STATE[r.state][1] });
});
const own = (req) => db.prepare('SELECT * FROM monitors WHERE id=?').get(req.params.id);
router.post('/monitors/:id/run', STAFF, async (req, res) => {
  const m = own(req); if (!m) return res.redirect('/monitors');
  if (m.probe_id) { (runNow.get(m.probe_id) || runNow.set(m.probe_id, new Set()).get(m.probe_id)).add(m.id); flash(req, 'ok', 'Proben kører checket ved næste kontakt (inden for et halvt minut).'); }
  else { const r = await M.runOne(m); flash(req, r?.state === 'ok' ? 'ok' : 'error', `${m.name}: ${M.STATE[r?.state || 'unknown'][1]}${r?.msg ? ' – ' + r.msg : ''}`); }
  res.redirect(req.body.back === 'detail' ? `/monitors/${m.id}` : back(m.customer_id, '#mon-' + m.id));
});
router.post('/monitors/:id/toggle', STAFF, (req, res) => {
  const m = own(req); if (!m) return res.redirect('/monitors');
  db.prepare(`UPDATE monitors SET enabled=?, state=?, fails=0 WHERE id=?`).run(m.enabled ? 0 : 1, m.enabled ? 'paused' : 'pending', m.id);
  if (m.enabled) db.prepare("UPDATE alerts SET resolved_at=datetime('now') WHERE monitor_id=? AND resolved_at IS NULL").run(m.id);
  audit(req.user.id, m.enabled ? 'monitor.paused' : 'monitor.resumed', m.customer_id, m.name, req.ip);
  res.redirect(back(m.customer_id, '#mon-' + m.id));
});
router.post('/monitors/:id/delete', STAFF, (req, res) => {
  const m = own(req); if (!m) return res.redirect('/monitors');
  db.prepare("UPDATE alerts SET resolved_at=COALESCE(resolved_at, datetime('now')) WHERE monitor_id=?").run(m.id);
  db.prepare('DELETE FROM monitors WHERE id=?').run(m.id);
  audit(req.user.id, 'monitor.deleted', m.customer_id, m.name, req.ip);
  flash(req, 'ok', `${m.name} er slettet.`);
  res.redirect(back(m.customer_id));
});
router.get('/monitors/:id', STAFF, (req, res) => {
  const m = db.prepare('SELECT m.*, c.name cname, d.name dname, p.name pname FROM monitors m JOIN customers c ON c.id=m.customer_id LEFT JOIN devices d ON d.id=m.device_id LEFT JOIN probes p ON p.id=m.probe_id WHERE m.id=?').get(req.params.id);
  if (!m) return res.status(404).render('error', { title: 'Ikke fundet', message: 'Checket findes ikke.' });
  const hours = RANGES.includes(Number(req.query.h)) ? Number(req.query.h) : 24;
  const recent = db.prepare('SELECT * FROM monitor_results WHERE monitor_id=? ORDER BY ts DESC LIMIT 50').all(m.id);
  const data = series(m.id, Date.now() - hours * 3600e3, Date.now());
  res.render('monitor', { title: m.name, m: M.parse(m), recent, hours, data, M, RANGES });
});

// Data til grafen: rå målinger, eller samlet i spande, når der er mange. Plus nøgletal for perioden.
const RANGES = [1, 6, 24, 168, 720];
const MAXRAW = 1500, BUCKETS = 900;
const lossOf = (msg) => { const x = /([\d.]+) % tab/.exec(msg || ''); return x ? Number(x[1]) : null; };
const numv = (v) => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const RANK = { ok: 0, unknown: 1, warn: 2, crit: 3 };
function series(id, from, to) {
  const rows = db.prepare('SELECT ts, state, value, ms, msg FROM monitor_results WHERE monitor_id=? AND ts>=? AND ts<=? ORDER BY ts').all(id, new Date(from).toISOString(), new Date(to).toISOString());
  const pts = rows.map((r) => ({ t: Date.parse(r.ts), s: r.state, v: numv(r.value), raw: r.value, ms: r.ms, loss: lossOf(r.msg), msg: r.msg }));
  // Nøgletal
  const vs = pts.map((p) => p.v).filter((v) => v != null).sort((a, b) => a - b);
  const pct = (q) => (vs.length ? vs[Math.min(vs.length - 1, Math.floor(q * (vs.length - 1) + 0.5))] : null);
  let downs = 0; for (let i = 0; i < pts.length; i++) if (pts[i].s === 'crit' && (i === 0 || pts[i - 1].s !== 'crit')) downs++;
  const stats = { n: pts.length, ok: pts.length ? Math.round(pts.filter((p) => p.s === 'ok').length / pts.length * 10000) / 100 : null,
    warn: pts.filter((p) => p.s === 'warn').length, crit: pts.filter((p) => p.s === 'crit').length, downs,
    min: vs.length ? vs[0] : null, max: vs.length ? vs[vs.length - 1] : null, avg: vs.length ? Math.round(vs.reduce((a, b) => a + b, 0) / vs.length * 100) / 100 : null,
    median: pct(0.5), p95: pct(0.95), last: pts.length ? pts[pts.length - 1].raw : null,
    lossAvg: (() => { const l = pts.map((p) => p.loss).filter((x) => x != null); return l.length ? Math.round(l.reduce((a, b) => a + b, 0) / l.length * 100) / 100 : null; })() };
  if (pts.length <= MAXRAW) return { from, to, raw: true, pts, stats };
  const size = (to - from) / BUCKETS, B = [];
  for (const p of pts) {
    const i = Math.min(BUCKETS - 1, Math.floor((p.t - from) / size));
    const b = B[i] || (B[i] = { t: from + (i + 0.5) * size, t0: from + i * size, t1: from + (i + 1) * size, n: 0, s: 'ok', vs: 0, vn: 0, vmin: null, vmax: null, mss: 0, msn: 0, loss: null });
    b.n++; if (RANK[p.s] > RANK[b.s]) b.s = p.s;
    if (p.v != null) { b.vs += p.v; b.vn++; b.vmin = b.vmin == null ? p.v : Math.min(b.vmin, p.v); b.vmax = b.vmax == null ? p.v : Math.max(b.vmax, p.v); }
    if (p.ms != null) { b.mss += p.ms; b.msn++; }
    if (p.loss != null) b.loss = Math.max(b.loss ?? 0, p.loss);
  }
  const out = B.filter(Boolean).map((b) => ({ t: Math.round(b.t), t0: Math.round(b.t0), t1: Math.round(b.t1), n: b.n, s: b.s, v: b.vn ? Math.round(b.vs / b.vn * 100) / 100 : null, vmin: b.vmin, vmax: b.vmax, ms: b.msn ? Math.round(b.mss / b.msn) : null, loss: b.loss }));
  return { from, to, raw: false, pts: out, stats };
}
router.get('/monitors/:id/data', STAFF, (req, res) => {
  const m = db.prepare('SELECT id FROM monitors WHERE id=?').get(req.params.id); if (!m) return res.status(404).json({ error: 'not found' });
  let to = Number(req.query.to) || Date.now(), from = Number(req.query.from) || to - 24 * 3600e3;
  if (to - from < 60e3) from = to - 60e3;
  from = Math.max(from, Date.now() - 32 * 864e5);
  res.json(series(m.id, from, to));
});

// ---------- Prober ----------
router.post('/customers/:id/probes', STAFF, (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id); if (!c) return res.redirect('/customers');
  const name = String(req.body.name || '').trim().slice(0, 60) || 'Probe ' + (c.code || c.name);
  const p = M.createProbe(c.id, name, req.user.id);
  audit(req.user.id, 'probe.created', c.id, name, req.ip);
  req.session.newProbe = { id: p.id, token: p.token };
  res.redirect(back(c.id, '#probes'));
});
router.post('/probes/:id/rotate', STAFF, (req, res) => {
  const p = db.prepare('SELECT * FROM probes WHERE id=?').get(req.params.id); if (!p) return res.redirect('/monitors');
  req.session.newProbe = { id: p.id, token: M.rotateProbe(p.id) };
  audit(req.user.id, 'probe.rotated', p.customer_id, p.name, req.ip);
  res.redirect(back(p.customer_id, '#probes'));
});
router.post('/probes/:id/delete', STAFF, (req, res) => {
  const p = db.prepare('SELECT * FROM probes WHERE id=?').get(req.params.id); if (!p) return res.redirect('/monitors');
  const n = db.prepare('SELECT COUNT(*) n FROM monitors WHERE probe_id=?').get(p.id).n;
  db.prepare('UPDATE monitors SET enabled=0, state=\'paused\' WHERE probe_id=?').run(p.id);
  db.prepare("UPDATE alerts SET resolved_at=COALESCE(resolved_at, datetime('now')) WHERE probe_id=?").run(p.id);
  db.prepare('DELETE FROM probes WHERE id=?').run(p.id);
  audit(req.user.id, 'probe.deleted', p.customer_id, p.name, req.ip);
  flash(req, 'ok', `Proben ${p.name} er slettet.${n ? ` Dens ${n} checks er sat på pause. Flyt dem til portalen eller en anden probe, hvis de skal køre.` : ''}`);
  res.redirect(back(p.customer_id, '#probes'));
});

// ---------- Probe-API (ingen session og ingen CSRF, men en hemmelig nøgle pr. probe) ----------
function probeAuth(req, res, next) {
  const p = M.probeByToken((req.get('authorization') || '').replace(/^Bearer\s+/i, ''));
  if (!p) return res.status(401).json({ error: 'Ugyldig nøgle' });
  db.prepare("UPDATE probes SET last_seen=?, last_ip=?, hostname=?, version=? WHERE id=?").run(new Date().toISOString(), req.ip, String(req.get('x-probe-host') || '').slice(0, 80) || null, String(req.get('x-probe-version') || '').slice(0, 20) || null, p.id);
  req.probe = p; next();
}
api.get('/api/probe/v1/config', probeAuth, (req, res) => {
  const now = runNow.get(req.probe.id); runNow.delete(req.probe.id);
  res.json({ probe: { id: req.probe.id, name: req.probe.name }, checks: M.probeConfig(req.probe), runNow: now ? [...now] : [] });
});
api.post('/api/probe/v1/results', probeAuth, (req, res) => {
  res.json({ ok: true, accepted: M.probeResults(req.probe, req.body?.results) });
});
// Installation: scriptet er offentligt (ingen hemmeligheder), selve proben kræver nøglen
api.get('/probe/install.sh', (req, res) => {
  res.type('text/plain').send(`#!/bin/sh
# MSP-probe: henter den nyeste probe fra portalen og starter den. Kræver Node 22 (fx Docker-imaget node:22-alpine).
set -e
: "\${PORTAL:?Sæt PORTAL}" "\${TOKEN:?Sæt TOKEN}"
DIR="\${PROBE_DIR:-/opt/msp-probe}"
mkdir -p "$DIR" && cd "$DIR"
if command -v curl >/dev/null 2>&1; then GET="curl -fsSL -H"; else GET="wget -qO- --header"; fi
if $GET "Authorization: Bearer $TOKEN" "$PORTAL/probe/bundle.tgz" > bundle.tgz.new && [ -s bundle.tgz.new ]; then
  mv bundle.tgz.new bundle.tgz && tar xzf bundle.tgz && echo "Proben er opdateret"
else
  rm -f bundle.tgz.new; [ -f probe.js ] || { echo "Kan ikke hente proben fra $PORTAL"; exit 1; }; echo "Bruger den eksisterende probe"
fi
if command -v apk >/dev/null 2>&1 && ! ping -c 1 -i 0.3 127.0.0.1 >/dev/null 2>&1; then apk add --no-cache iputils-ping >/dev/null 2>&1 || true; fi
exec node probe.js
`);
});
api.get('/probe/bundle.tgz', (req, res) => {
  const p = M.probeByToken((req.get('authorization') || '').replace(/^Bearer\s+/i, ''));
  if (!p) return res.status(401).type('text/plain').send('Ugyldig nøgle');
  const app = path.join(__dirname, '..', '..');
  execFile('tar', ['-czf', '-', '-C', path.join(app, 'probe'), 'probe.js', '-C', path.join(app, 'src'), 'checks.js',
    '-C', app, 'node_modules/net-snmp', 'node_modules/asn1-ber', 'node_modules/smart-buffer'], { encoding: 'buffer', maxBuffer: 50 * 1024 * 1024 }, (err, out) => {
    if (err) return res.status(500).type('text/plain').send('Kunne ikke pakke proben');
    res.type('application/gzip').send(out);
  });
});

module.exports = { router, api, baseUrl };
