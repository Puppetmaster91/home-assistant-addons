const router = require('express').Router();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const { db, audit, getSettings, setSetting, DATA_DIR } = require('../db');
const lib = require('../lib');
const unifi = require('../unifi');
const preview = require('../preview');
const { requireRole, requirePerm, is, may, STAFF, flash } = require('../auth');

const UPLOADS = path.join(DATA_DIR, 'uploads');
const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOADS,
    filename: (req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex') + path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '')),
  }),
  limits: { fileSize: Number(process.env.MAX_UPLOAD_MB || 50) * 1024 * 1024 },
});

// Til aktivitetsloggen: hvilke felter er ændret (labels: nøgle → navn). Værdier kun med values, og aldrig for nøgler og adgangskoder
function diff(labels, before, after, values) {
  const show = (v) => (v == null || v === '' ? 'tom' : String(v).slice(0, 60));
  return Object.keys(labels).filter((k) => k in after && String(before[k] ?? '') !== String(after[k] ?? ''))
    .map((k) => labels[k] + (values ? `: ${show(before[k])} → ${show(after[k])}` : '')).join(', ') || null;
}
const CUST_LABELS = { name: 'navn', code: 'kundekode', person: 'privatperson', cvr: 'CVR', contact_name: 'kontaktperson', email: 'e-mail', phone: 'telefon', street: 'adresse', zip: 'postnr.', city: 'by', region: 'region', country: 'land', package: 'pakke', network_size: 'netværksstørrelse', distance_km: 'afstand',
  monthly_price_override: 'månedspris', hourly_rate: 'timepris', vendor: 'producent', unifi_host_id: 'UniFi-console', unifi_site_id: 'UniFi-site', console_url: 'console-adresse', notes: 'noter', group_id: 'gruppe', wan_ip: 'WAN-IP',
  mtr_enabled: 'internetmåling', ukey_mode: 'UniFi-nøgle, type', fabric_name: 'fabric', unifi_api_key: 'UniFi-nøgle', no_sla: 'SLA', sla_response: 'svartid', sla_resolve: 'løsningstid', omada_site_id: 'Omada-site', omada_cid: 'Omada ID', report_mail: 'månedsrapport' };
const getCustomer = (id) => db.prepare('SELECT * FROM customers WHERE id=?').get(id);
require('../unifi'); // sikrer kolonnen customers.group_id
db.exec('CREATE TABLE IF NOT EXISTS customer_groups (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, sort INTEGER NOT NULL DEFAULT 0)');
const groupsAll = () => db.prepare('SELECT * FROM customer_groups ORDER BY sort, name').all();

// ---------- Dashboard ----------
router.get('/dashboard', requireRole(...STAFF), (req, res) => {
  const customers = db.prepare('SELECT * FROM customers ORDER BY name').all().map((c) => ({ ...c, st: lib.customerStatus(c.id), up: lib.uptime(c.id) }));
  const alerts = db.prepare(`SELECT a.*, c.name cname FROM alerts a JOIN customers c ON c.id=a.customer_id WHERE a.resolved_at IS NULL ORDER BY a.created_at DESC LIMIT 20`).all();
  const tickets = db.prepare(`SELECT t.*, c.name cname, c.package FROM tickets t JOIN customers c ON c.id=t.customer_id WHERE t.status NOT IN ('resolved','completed','failed','rejected','cancelled','done') ORDER BY t.created_at`).all().map((t) => ({ ...t, sla: lib.slaState(t) }));
  const s = getSettings();
  const mrr = customers.reduce((a, c) => a + lib.driftPrice(c), 0);
  const expiring = require('../renewals').upcoming(90).filter((x) => x.state !== 'ok');
  const grants = db.prepare(`SELECT g.*, c.name cname, u.name uname FROM access_grants g JOIN customers c ON c.id=g.customer_id JOIN users u ON u.id=g.support_user_id WHERE g.status='active' AND g.expires_at > ?`).all(lib.sqlNow());
  res.render('dashboard', { title: 'Overblik', customers, alerts, tickets, mrr, expiring, grants, noAccess: require('../fabricwatch').list().length });
});

// ---------- Dagen i dag ----------
router.get('/today', requireRole(...STAFF), (req, res) => {
  const E = require('../economy'), mine = req.query.mine === '1';
  const eco = may(req.user, 'billing') ? { unbilled: E.unbilled(), overdue: E.overdue(), waiting: require('../billing').waiting() } : null;
  res.render('today', { title: 'Dagen i dag', mine, day: is(req.user, 'director', 'support') ? E.day(req.user, mine) : null, eco, expiring: require('../renewals').upcoming(30) });
});

router.post('/alerts/:id/ack', requireRole('director', 'support'), (req, res) => {
  db.prepare('UPDATE alerts SET acknowledged_by=? WHERE id=?').run(req.user.id, req.params.id);
  res.redirect(req.get('referer') || '/dashboard');
});

const NB = require('../netbox');
// ---------- Kunder ----------
router.get('/customers', requireRole(...STAFF), (req, res) => {
  const q = `%${req.query.q || ''}%`;
  const customers = db.prepare('SELECT * FROM customers WHERE name LIKE ? OR contact_name LIKE ? OR code LIKE ? ORDER BY name').all(q, q, q)
    .map((c) => ({ ...c, st: lib.customerStatus(c.id), up: lib.uptime(c.id), price: lib.driftPrice(c) }));
  const groups = groupsAll();
  const ids = new Set(groups.map((g) => g.id));
  const own = customers.filter((c) => c.active !== 0 && lib.PKG.isOwn(c.package)), act = customers.filter((c) => c.active !== 0 && !lib.PKG.isOwn(c.package)), ended = customers.filter((c) => c.active === 0);
  const sections = [...groups.map((g) => ({ ...g, customers: act.filter((c) => c.group_id === g.id) })),
    { id: 0, name: 'Uden gruppe', customers: act.filter((c) => !ids.has(c.group_id)) }]
    .filter((g) => g.id || g.customers.length || !groups.length);
  if (own.length) sections.unshift({ id: -2, name: 'Egen virksomhed', customers: own });
  if (ended.length) sections.push({ id: -1, name: 'Ophørte kunder', customers: ended });
  res.render('customers', { title: 'Kunder', customers, groups, sections });
});

// ---------- Kundegrupper ----------
router.post('/groups', requireRole('director', 'sales'), (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 80);
  if (name) {
    const max = db.prepare('SELECT COALESCE(MAX(sort),0) m FROM customer_groups').get().m;
    db.prepare('INSERT INTO customer_groups(name, sort) VALUES (?,?)').run(name, max + 1);
    flash(req, 'ok', `Gruppen "${name}" er oprettet.`);
  }
  res.redirect('/customers');
});
router.post('/groups/:id', requireRole('director', 'sales'), (req, res) => {
  const name = String(req.body.name || '').trim().slice(0, 80);
  if (name) db.prepare('UPDATE customer_groups SET name=? WHERE id=?').run(name, req.params.id);
  if (req.body.move) { // flyt op/ned
    const gs = groupsAll(); const i = gs.findIndex((g) => g.id === Number(req.params.id)); const j = i + (req.body.move === 'up' ? -1 : 1);
    if (i >= 0 && gs[j]) { [gs[i], gs[j]] = [gs[j], gs[i]]; gs.forEach((g, k) => db.prepare('UPDATE customer_groups SET sort=? WHERE id=?').run(k + 1, g.id)); }
  }
  res.redirect('/customers');
});
router.post('/groups/:id/delete', requireRole('director', 'sales'), (req, res) => {
  db.prepare('UPDATE customers SET group_id=NULL WHERE group_id=?').run(req.params.id);
  db.prepare('DELETE FROM customer_groups WHERE id=?').run(req.params.id);
  flash(req, 'ok', 'Gruppen er slettet. Kunderne ligger nu under "Uden gruppe".');
  res.redirect('/customers');
});
router.post('/customers/:id/group', requireRole('director', 'sales'), (req, res) => {
  const g = lib.PKG.ownCustomer(req.params.id) ? null : Number(req.body.group_id) || null;
  db.prepare('UPDATE customers SET group_id=? WHERE id=?').run(g && db.prepare('SELECT 1 FROM customer_groups WHERE id=?').get(g) ? g : null, req.params.id);
  res.redirect('/customers' + (req.body.q ? '?q=' + encodeURIComponent(req.body.q) : ''));
});

router.get('/customers/new', requireRole('director', 'sales'), async (req, res) => {
  const hosts = await unifi.listHosts().catch(() => []);
  res.render('customer_form', { ADR, title: 'Ny kunde', c: { package: lib.PKG.defaultKey(), network_size: 'small', vendor: 'unifi', distance_km: 0, group_id: Number(req.query.group) || null }, hosts, groups: groupsAll(), ...(await omadaSites(null)) });
});
router.get('/customers/:id/edit', requireRole('director', 'sales'), async (req, res) => {
  const c = getCustomer(req.params.id);
  if (!c) return res.status(404).render('error', { title: 'Ikke fundet', message: 'Kunden findes ikke.' });
  const hosts = await unifi.listHosts(c).catch(() => []);
  res.render('customer_form', { ADR, title: 'Rediger ' + c.name, c, hosts, groups: groupsAll(), ...(await omadaSites(c)) });
});

// Omada-sites til kundeformularen (tom liste, hvis Omada ikke er sat op)
async function omadaSites(c) {
  const OM = require('../omada');
  if (!OM.on()) return { omadaOn: false, omadaSites: [] };
  try { return { omadaOn: true, omadaSites: (await OM.listSites(c)).map((s) => ({ id: s.siteId || s.id, name: s.name })) }; }
  catch (e) { return { omadaOn: true, omadaSites: [], omadaErr: e.message }; }
}
const ADR = require('../address');
function customerFields(b, user) {
  const f = {
    name: b.name, person: b.person === '1' ? 1 : 0, cvr: b.person === '1' ? null : b.cvr || null, contact_name: b.contact_name || null, email: b.email || null, phone: b.phone || null, ...ADR.fromForm(b),
    package: lib.PACKAGES[b.package] ? b.package : lib.PKG.defaultKey(), network_size: lib.SIZES[b.network_size] ? b.network_size : 'small',
    distance_km: Number(b.distance_km || 0), monthly_price_override: b.monthly_price_override === '' ? null : Number(b.monthly_price_override),
    hourly_rate: b.hourly_rate === '' ? null : Number(b.hourly_rate), vendor: b.vendor === 'omada' ? 'omada' : 'unifi',
    unifi_host_id: b.unifi_host_id || null, console_url: b.console_url || null, notes: b.notes || null,
  };
  // Sitet følger med, så længe consolen ikke skiftes
  f.unifi_site_id = b.unifi_host_id && b.unifi_host_id === b.orig_host ? b.unifi_site_id || null : null;
  f.group_id = Number(b.group_id) || null;
  f.wan_ip = String(b.wan_ip || '').trim() || null;
  if (f.wan_ip && !require('../mtr').validTarget(f.wan_ip)) f.wan_ip = null; // kun IP/værtsnavn
  f.mtr_enabled = b.mtr_enabled ? 1 : 0;
  f.ukey_mode = b.ukey_mode === 'fabric' ? 'fabric' : 'global';
  f.fabric_name = b.fabric_name || null;
  f.no_sla = b.no_sla ? 1 : 0;
  f.omada_site_id = String(b.omada_site_id || '').trim().slice(0, 64) || null;
  f.omada_cid = String(b.omada_cid || '').trim().slice(0, 64) || null;
  f.report_mail = [1, 2].includes(Number(b.report_mail)) ? Number(b.report_mail) : 0; // 1 = den 1. i måneden, 2 = sammen med fakturaen
  const hrs = (v) => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) && n > 0 ? n : null; };
  f.sla_response = hrs(b.sla_response); f.sla_resolve = hrs(b.sla_resolve);
  if (b.unifi_api_key_clear) f.unifi_api_key = null; else if (b.unifi_api_key) f.unifi_api_key = b.unifi_api_key.trim();
  // Kun direktøren må ændre integrations- og prisfelter
  if (!is(user, 'director')) { for (const k of ['no_sla', 'sla_response', 'sla_resolve', 'monthly_price_override', 'hourly_rate', 'unifi_host_id', 'unifi_site_id', 'console_url', 'wan_ip', 'mtr_enabled', 'ukey_mode', 'fabric_name', 'unifi_api_key', 'omada_site_id', 'omada_cid']) delete f[k]; }
  if (lib.PKG.isOwn(f.package)) Object.assign(f, { person: 0, no_sla: 1, monthly_price_override: null, group_id: null }); // egen virksomhed: ingen frister, pris eller gruppe
  return f;
}
const CC = require('../custcode');
const SLA = require('../sla');
router.get('/api/custcode', requireRole('director', 'sales'), (req, res) => {
  const id = Number(req.query.id) || null;
  res.json({ suggestion: CC.suggest(req.query.name || '', id), ...(req.query.code ? CC.check(req.query.code, id) : { ok: true, text: '' }) });
});
router.post('/customers', requireRole('director', 'sales'), (req, res) => {
  const f = customerFields(req.body, req.user);
  const cc = f.person ? { ok: true, ...CC.forPrivate(f.name) } : req.body.code ? CC.check(req.body.code) : { ok: true, code: CC.suggest(f.name) };
  if (!cc.ok) { flash(req, 'error', cc.text); return res.redirect('/customers/new'); }
  f.code = cc.code; if (f.person) f.private_no = cc.private_no;
  const cols = Object.keys(f);
  const id = db.prepare(`INSERT INTO customers(${cols.join(',')}) VALUES (${cols.map((k) => '@' + k).join(',')})`).run(f).lastInsertRowid;
  require('../numina').touch(id);
  audit(req.user.id, 'customer.created', id, f.name, req.ip);
  NB.soon(id);
  flash(req, 'ok', 'Kunden er oprettet.');
  res.redirect('/customers/' + id);
});
router.post('/customers/:id', requireRole('director', 'sales'), (req, res) => {
  const f = customerFields(req.body, req.user);
  const before = getCustomer(req.params.id);
  if (f.person) Object.assign(f, CC.forPrivate(f.name, before));
  else if (req.body.code !== undefined || before?.person) {
    const cc = req.body.code && !CC.isPrivateNo(req.body.code) ? CC.check(req.body.code, Number(req.params.id)) : { ok: true, code: CC.suggest(f.name, Number(req.params.id)) };
    if (!cc.ok) { flash(req, 'error', cc.text); return res.redirect(`/customers/${req.params.id}/edit`); }
    f.code = cc.code;
  }
  db.prepare(`UPDATE customers SET ${Object.keys(f).map((k) => `${k}=@${k}`).join(',')} WHERE id=@id`).run({ ...f, id: req.params.id });
  require('../numina').touch(req.params.id);
  audit(req.user.id, 'customer.updated', req.params.id, before && diff(CUST_LABELS, { ...before, ...ADR.of(before) }, f), req.ip);
  NB.soon(req.params.id);
  if (f.no_sla !== undefined && before && f.no_sla !== before.no_sla) {
    // Åbne incidents følger kunden: uden SLA fjernes fristerne, med SLA beregnes de fra nu
    const open = db.prepare("SELECT * FROM tickets WHERE customer_id=? AND kind='incident' AND status NOT IN ('resolved','completed','failed','rejected','cancelled','done')").all(req.params.id);
    const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
    for (const t of open) {
      if (f.no_sla) db.prepare('UPDATE tickets SET sla_excluded=1, response_due=NULL, resolve_due=NULL WHERE id=?').run(t.id);
      else { const d = SLA.dues(c, t.priority); db.prepare('UPDATE tickets SET sla_excluded=0, response_due=?, resolve_due=? WHERE id=?').run(t.first_response_at ? t.response_due : d.response_due, d.resolve_due, t.id); SLA.resetNotified(t.id); }
    }
    audit(req.user.id, f.no_sla ? 'customer.sla_off' : 'customer.sla_on', req.params.id, `${open.length} åbne sager`, req.ip);
  } else if (f.sla_response !== undefined && before && !f.no_sla && (f.sla_response !== before.sla_response || f.sla_resolve !== before.sla_resolve)) {
    // Ny aftale på kunden: åbne incidents får frister regnet fra oprettelsen
    const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
    const open = db.prepare("SELECT * FROM tickets WHERE customer_id=? AND kind='incident' AND sla_excluded=0 AND status!='resolved'").all(req.params.id);
    for (const t of open) { const d = SLA.dues(c, t.priority, SLA.ms(t.created_at)); db.prepare('UPDATE tickets SET response_due=?, resolve_due=? WHERE id=?').run(d.response_due, d.resolve_due, t.id); SLA.resetNotified(t.id); }
    const tg = SLA.targets(c);
    audit(req.user.id, 'customer.sla_changed', req.params.id, `svar ${tg.response} t, løst ${tg.resolve} t${tg.own ? ' (egen aftale)' : ' (pakke)'}; ${open.length} åbne sager`, req.ip);
  }
  flash(req, 'ok', 'Gemt.');
  res.redirect('/customers/' + req.params.id);
});
router.post('/customers/:id/delete', requireRole('director'), (req, res) => {
  const c = getCustomer(req.params.id);
  NB.retireCustomer(c); // NetBox-ID'erne læses før sletningen; i NetBox udfases kunden kun
  db.prepare('DELETE FROM customers WHERE id=?').run(req.params.id);
  db.prepare('DELETE FROM settings WHERE key IN (?,?)').run(`topolayout.${req.params.id}`, `topology.${req.params.id}`);
  audit(req.user.id, 'customer.deleted', null, c?.name, req.ip);
  flash(req, 'ok', 'Kunden er slettet.');
  res.redirect('/customers');
});

// Ophørt kunde: beholdes med historik, men står for sig i kundelisten og udfases i NetBox
router.post('/customers/:id/active', requireRole('director', 'sales'), (req, res) => {
  const c = getCustomer(req.params.id); if (!c) return res.status(404).end();
  const on = req.body.active === '1';
  db.prepare('UPDATE customers SET active=?, ended_at=? WHERE id=?').run(on ? 1 : 0, on ? null : lib.sqlNow(), c.id);
  audit(req.user.id, on ? 'customer.reactivated' : 'customer.ended', c.id, c.name, req.ip);
  NB.soon(c.id);
  flash(req, 'ok', on ? `${c.name} er aktiv igen.` : `${c.name} er markeret som ophørt.${NB.enabled() ? ' I NetBox sættes kunden som retired, men intet slettes.' : ''}`);
  res.redirect('/customers/' + c.id);
});
// Synkronisér én kunde med NetBox nu (alle felter skrives igen)
router.post('/customers/:id/netbox', requireRole('director', 'support'), async (req, res) => {
  const c = getCustomer(req.params.id); if (!c) return res.status(404).end();
  const st = await NB.sync({ force: true, only: c.id }).catch((e) => ({ ok: false, errors: [e.message] }));
  flash(req, st.ok && !st.errors.length ? 'ok' : 'error', st.ok && !st.errors.length ? `${c.name} er synkroniseret med NetBox: ${st.created} oprettet og ${st.updated} opdateret.` : 'NetBox-synkroniseringen fejlede: ' + st.errors.join(' · '));
  res.redirect(`/customers/${c.id}?tab=${req.body.tab === 'scopes' ? 'scopes' : 'overview'}`);
});

// ---------- IP-scopes ----------
const IPS = require('../ipscopes');
router.post('/customers/:id/scopes', requireRole('director', 'support'), (req, res) => {
  const c = getCustomer(req.params.id); if (!c) return res.status(404).end();
  const f = IPS.fields(req.body);
  if (!f.prefix) { flash(req, 'error', 'Skriv nettet som adresse/længde, fx 192.168.10.0/24.'); return res.redirect(`/customers/${c.id}?tab=scopes`); }
  if (db.prepare('SELECT 1 FROM ip_scopes WHERE customer_id=? AND prefix=?').get(c.id, f.prefix)) { flash(req, 'error', `${f.prefix} findes allerede hos kunden.`); return res.redirect(`/customers/${c.id}?tab=scopes`); }
  db.prepare("INSERT INTO ip_scopes(customer_id,name,prefix,vlan_id,gateway,description,source) VALUES (@cid,@name,@prefix,@vlan_id,@gateway,@description,'portal')").run({ ...f, cid: c.id });
  audit(req.user.id, 'scope.created', c.id, f.prefix, req.ip);
  NB.soon(c.id);
  flash(req, 'ok', `${f.prefix} er tilføjet.`);
  res.redirect(`/customers/${c.id}?tab=scopes`);
});
router.post('/scopes/:id', requireRole('director', 'support'), (req, res) => {
  const s = db.prepare("SELECT * FROM ip_scopes WHERE id=? AND source='portal'").get(req.params.id); if (!s) return res.status(404).end();
  const f = IPS.fields(req.body);
  if (!f.prefix) { flash(req, 'error', 'Skriv nettet som adresse/længde, fx 192.168.10.0/24.'); return res.redirect(`/customers/${s.customer_id}?tab=scopes`); }
  db.prepare('UPDATE ip_scopes SET name=@name,prefix=@prefix,vlan_id=@vlan_id,gateway=@gateway,description=@description WHERE id=@id').run({ ...f, id: s.id });
  if (s.netbox_vlan_id && s.vlan_id !== f.vlan_id) { NB.retire('vlan', s.netbox_vlan_id); db.prepare('UPDATE ip_scopes SET netbox_vlan_id=NULL WHERE id=?').run(s.id); }
  audit(req.user.id, 'scope.updated', s.customer_id, f.prefix, req.ip);
  NB.soon(s.customer_id);
  flash(req, 'ok', 'Gemt.');
  res.redirect(`/customers/${s.customer_id}?tab=scopes`);
});
router.post('/scopes/:id/delete', requireRole('director', 'support'), (req, res) => {
  const s = db.prepare("SELECT * FROM ip_scopes WHERE id=? AND source='portal'").get(req.params.id); if (!s) return res.status(404).end();
  NB.retire('prefix', s.netbox_id); NB.retire('vlan', s.netbox_vlan_id);
  db.prepare('DELETE FROM ip_scopes WHERE id=?').run(s.id);
  audit(req.user.id, 'scope.deleted', s.customer_id, s.prefix, req.ip);
  flash(req, 'ok', `${s.prefix} er slettet${NB.enabled() && s.netbox_id ? ' i portalen og sat som deprecated i NetBox' : ''}.`);
  res.redirect(`/customers/${s.customer_id}?tab=scopes`);
});

router.get('/customers/:id', requireRole(...STAFF), async (req, res) => {
  const c = getCustomer(req.params.id);
  if (!c) return res.status(404).render('error', { title: 'Ikke fundet', message: 'Kunden findes ikke.' });
  const tab = req.query.tab === 'subs' ? 'billing' : req.query.tab || 'overview'; // subs: gamle links
  const newProbe = req.session.newProbe || null; delete req.session.newProbe;
  const data = {
    c, tab, newProbe, MON: require('../monitors'), CHK: require('../checks'),
    monitors: require('../monitors').forCustomer(c.id), probes: require('../monitors').probesFor(c.id),
    portalUrl: require('./monitors').baseUrl(req),
    st: lib.customerStatus(c.id), up: lib.uptime(c.id), up7: lib.uptime(c.id, 7), daily: lib.dailyUptime(c.id),
    devices: db.prepare('SELECT * FROM devices WHERE customer_id=? ORDER BY type, name').all(c.id).map((d) => ({ ...d, up: lib.deviceUptime(d.id) })),
    alerts: db.prepare('SELECT * FROM alerts WHERE customer_id=? ORDER BY created_at DESC LIMIT 20').all(c.id),
    products: db.prepare('SELECT * FROM products WHERE customer_id=? ORDER BY purchase_date DESC').all(c.id).map((p) => ({ ...p, w: lib.warranty(p) })),
    renewals: require('../renewals').forCustomer(c.id),
    docs: db.prepare('SELECT d.*, u.name uname FROM documents d LEFT JOIN users u ON u.id=d.uploaded_by WHERE d.customer_id=? ORDER BY d.created_at DESC').all(c.id),
    tickets: db.prepare('SELECT * FROM tickets WHERE customer_id=? ORDER BY created_at DESC').all(c.id).map((t) => ({ ...t, sla: lib.slaState(t) })),
    grants: db.prepare('SELECT g.*, u.name uname FROM access_grants g JOIN users u ON u.id=g.support_user_id WHERE g.customer_id=? ORDER BY g.starts_at DESC LIMIT 20').all(c.id),
    myGrant: lib.activeGrant(req.user, c.id),
    canNet: lib.canAccessNetwork(req.user, c.id),
    users: db.prepare("SELECT id,name,email,totp_enabled,active,locked,deleted_at FROM users WHERE customer_id=?").all(c.id),
    supporters: require('../rbac').usersWith({ area: 'support' }).filter((u) => require('../users').canLogin(u)),
    times: db.prepare('SELECT t.*, u.name uname FROM time_entries t LEFT JOIN users u ON u.id=t.user_id WHERE t.customer_id=? ORDER BY t.date DESC LIMIT 50').all(c.id),
    materials: db.prepare('SELECT * FROM materials WHERE customer_id=? ORDER BY date DESC LIMIT 50').all(c.id),
    trips: db.prepare("SELECT m.*, u.name uname FROM mileage m JOIN users u ON u.id=m.user_id WHERE m.customer_id=? AND m.status IN ('pending','approved','paid') ORDER BY m.date DESC LIMIT 50").all(c.id),
    audit: db.prepare('SELECT a.*, u.name uname FROM audit_log a LEFT JOIN users u ON u.id=a.user_id WHERE a.customer_id=? ORDER BY a.ts DESC LIMIT 50').all(c.id).map((a) => ({ ...a, label: require('../auditlog').label(a.action) })),
    price: lib.driftPrice(c), rate: lib.hourlyRate(c),
    scopes: IPS.forCustomer(c.id), NB,
  };
  const K = require('../cases');
  data.maint = db.prepare("SELECT m.*, t.kind tkind, u.name uname FROM maintenance m LEFT JOIN tickets t ON t.id=m.ticket_id LEFT JOIN users u ON u.id=m.created_by WHERE m.customer_id=? ORDER BY CASE WHEN m.ends_at >= ? THEN 0 ELSE 1 END, m.starts_at DESC LIMIT 30").all(c.id, new Date().toISOString());
  const TOPO = require('../topology'), devById = new Map(data.devices.map((d) => [d.id, d]));
  for (const d of data.devices) { d.pme = K.activeMaintenance(c.id, d.id); d.via = devById.get(TOPO.parentOf(d)) || null; }
  data.topo = c.vendor === 'unifi' && c.unifi_host_id && !String(c.unifi_host_id).startsWith('demo-') ? TOPO.state(c.id) || {} : null;
  data.netDevices = data.devices.filter((d) => (d.product_line || 'network') !== 'protect');
  data.protDevices = data.devices.filter((d) => d.product_line === 'protect');
  data.protect = null; data.protectError = null;
  if (tab === 'net') {
    const mtr = require('../mtr');
    const hours = { '6': 6, '24': 24, '168': 168 }[req.query.h] || 24;
    data.net = { target: mtr.target(c), hours, hist: mtr.history(c.id, hours), run: mtr.get(c.id, Number(req.query.run) || null), every: Number(require('../config').cfg('mtr_interval_minutes')) || 0 };
  }
  if (tab === 'topo') data.graph = TOPO.graph(c);
  if (require('../auth').may(req.user, 'vault') && require('../vault').enabled()) {
    const V = require('../vault');
    data.vaultCount = db.prepare('SELECT COUNT(*) n FROM vault_entries WHERE customer_id=?').get(c.id).n;
    if (tab === 'vault' && !V.ipAllowed(req.ip)) {
      data.vault = { blocked: true, ip: V.normIp(req.ip) };
      audit(req.user.id, 'vault.ip_denied', c.id, `fanen Adgangskoder fra ${data.vault.ip}`, req.ip);
    } else if (tab === 'vault') {
      data.vault = { nets: V.netsText(), PRIVATE: V.PRIVATE, ip: V.normIp(req.ip), V, entries: V.list(c.id), setup: V.isSetup(), open: V.isOpen(), confirmed: V.confirmed(req), until: req.session.vaultUntil || 0,
        log: db.prepare("SELECT a.*, u.name uname FROM audit_log a LEFT JOIN users u ON u.id=a.user_id WHERE a.customer_id=? AND a.action LIKE 'vault.%' ORDER BY a.id DESC LIMIT 100").all(c.id) };
      res.set('Cache-Control', 'no-store, private');
    }
  }
  if (tab === 'billing' || tab === 'time') data.cards = require('../hourcards').forCustomer(c.id);
  if (may(req.user, 'billing') && (tab === 'billing' || tab === 'overview')) data.eco = require('../economy').customer(c, { brief: tab === 'overview' });
  if (tab === 'billing' && may(req.user, 'billing')) { const S = require('../subscriptions'); data.subs = S.forCustomer(c.id); data.SUBS = S; data.DTYPES = require('../devices').TYPES; }
  if (tab === 'cctv') {
    try { data.protect = await unifi.protectCameras(c); } catch (e) { data.protectError = e.message; }
  }
  res.render('customer', { title: c.name, ...data, PROTECT_TYPES: unifi.PROTECT_TYPES });
});

// Åbn kundens netværk i unifi.ui.com (logges)
router.get('/customers/:id/open', requireRole('director', 'support'), (req, res) => {
  const c = getCustomer(req.params.id);
  if (!c) return res.status(404).end();
  if (!lib.canAccessNetwork(req.user, c.id)) {
    audit(req.user.id, 'network.open_denied', c.id, null, req.ip);
    return res.status(403).render('error', { title: 'Ingen adgang', message: 'Du har ikke et aktivt adgangsvindue til denne kunde. Start et fra en åben supportsag.' });
  }
  const app = req.query.app === 'protect' ? 'protect' : 'network';
  audit(req.user.id, app === 'protect' ? 'protect.opened' : 'network.opened', c.id, unifi.consoleUrl(c, app), req.ip);
  res.redirect(unifi.consoleUrl(c, app));
});

// ---------- Manuelle enheder og serienumre ----------
const DEV = require('../devices');
router.post('/customers/:id/devices', requireRole('director', 'support'), (req, res) => {
  const c = getCustomer(req.params.id); if (!c) return res.status(404).end();
  const f = DEV.fields(req.body);
  if (!f.name) { flash(req, 'error', 'Giv enheden et navn.'); return res.redirect(`/customers/${c.id}?tab=devices`); }
  const id = db.prepare("INSERT INTO devices(customer_id,name,vendor,model,type,serial,mac,ip,location,notes,warranty_end,status,source,product_line) VALUES (@cid,@name,@vendor,@model,@type,@serial,@mac,@ip,@location,@notes,@warranty_end,'manual','manual','network')").run({ ...f, cid: c.id }).lastInsertRowid;
  if (req.body.parent && req.body.parent !== 'auto') require('../topology').setManual({ id, customer_id: c.id }, req.body.parent === 'none' ? 'none' : 'manual', req.body.parent);
  audit(req.user.id, 'device.created', c.id, `${f.name}${f.serial ? ' · S/N ' + f.serial : ''}`, req.ip);
  NB.soon(c.id);
  flash(req, 'ok', `${f.name} er tilføjet.`);
  res.redirect(`/customers/${c.id}?tab=devices#dev-${id}`);
});
router.post('/devices/:id', requireRole('director', 'support'), (req, res) => {
  const d = db.prepare('SELECT * FROM devices WHERE id=?').get(req.params.id); if (!d) return res.status(404).end();
  if (d.source === 'netbox') { flash(req, 'error', 'Enheden kommer fra NetBox. Ret den dér.'); return res.redirect(`/customers/${d.customer_id}?tab=devices`); }
  const f = DEV.fields(req.body);
  if (d.source === 'manual') {
    if (!f.name) { flash(req, 'error', 'Giv enheden et navn.'); return res.redirect(`/customers/${d.customer_id}?tab=devices`); }
    db.prepare('UPDATE devices SET name=@name,vendor=@vendor,model=@model,type=@type,serial=@serial,mac=@mac,ip=@ip,location=@location,notes=@notes,warranty_end=@warranty_end WHERE id=@id').run({ ...f, id: d.id });
  } else db.prepare('UPDATE devices SET serial=@serial, location=@location, notes=@notes, warranty_end=@warranty_end WHERE id=@id').run({ serial: f.serial, location: f.location, notes: f.notes, warranty_end: f.warranty_end, id: d.id }); // resten styres af UniFi
  if (req.body.parent !== undefined) {
    const err = setParent(d, req.body.parent);
    if (err) { flash(req, 'error', err); return res.redirect(`/customers/${d.customer_id}?tab=devices#dev-${d.id}`); }
  }
  audit(req.user.id, 'device.updated', d.customer_id, d.name, req.ip);
  NB.soon(d.customer_id);
  flash(req, 'ok', 'Enheden er gemt.');
  res.redirect(`/customers/${d.customer_id}?tab=devices#dev-${d.id}`);
});
// "Forbundet via": auto (fra UniFi), none (øverst) eller en anden enheds id
function setParent(d, v) {
  v = String(v || 'auto');
  return require('../topology').setManual(d, v === 'auto' || v === 'none' ? v : 'manual', v);
}
router.post('/devices/:id/parent', requireRole('director', 'support'), (req, res) => {
  const d = db.prepare('SELECT * FROM devices WHERE id=?').get(req.params.id); if (!d) return res.status(404).end();
  const err = setParent(d, req.body.parent);
  if (err) flash(req, 'error', err);
  else { audit(req.user.id, 'device.parent', d.customer_id, `${d.name}: ${req.body.parent}`, req.ip); flash(req, 'ok', `${d.name} er gemt.`); }
  res.redirect(`/customers/${d.customer_id}?tab=${d.product_line === 'protect' ? 'cctv' : 'devices'}`);
});
// Hent "forbundet via" fra kundens UniFi-console nu
router.post('/customers/:id/topology', requireRole('director', 'support'), async (req, res) => {
  const c = getCustomer(req.params.id); if (!c) return res.status(404).end();
  await require('../topology').syncUnifi({ force: true, customerId: c.id });
  const st = require('../topology').state(c.id);
  if (st?.error) flash(req, 'error', `Kunne ikke hente forbindelserne fra UniFi: ${st.error}`);
  else flash(req, 'ok', `Forbindelserne er hentet fra UniFi. ${st?.linked || 0} enheder har fået "forbundet via".`);
  res.redirect(`/customers/${c.id}?tab=devices`);
});
// ---------- Topologitegningen ----------
// Manuel placering af knuderne (træk i tegningen) eller nulstilling
router.post('/customers/:id/topology/layout', requireRole('director', 'support'), (req, res) => {
  const c = getCustomer(req.params.id); if (!c) return res.status(404).json({ ok: false });
  const TOPO = require('../topology');
  if (req.body.reset) { TOPO.saveLayout(c.id, null); audit(req.user.id, 'topology.layout_reset', c.id, null, req.ip); return res.json({ ok: true }); }
  const pos = TOPO.saveLayout(c.id, req.body.pos && typeof req.body.pos === 'object' ? req.body.pos : {});
  res.json({ ok: true, n: Object.keys(pos).length });
});
// Eksport som PDF eller Visio. Tegningen sender placeringen af de synlige knuder; resten læses fra databasen.
router.post('/customers/:id/topology/export', requireRole(...STAFF), async (req, res) => {
  const c = getCustomer(req.params.id); if (!c) return res.status(404).end();
  const X = require('../topoexport'), fmt = req.body.fmt === 'vsdx' ? 'vsdx' : 'pdf';
  const g = require('../topology').graph(c), head = `${c.name} · Netværkstopologi`;
  const pos = req.body.pos && typeof req.body.pos === 'object' ? req.body.pos : {}, hidden = req.body.hidden && typeof req.body.hidden === 'object' ? req.body.hidden : {};
  try {
    const routes = req.body.routes && typeof req.body.routes === 'object' ? req.body.routes : {};
    const buf = fmt === 'vsdx' ? X.vsdx(g, pos, hidden, head) : await X.pdf(g, pos, hidden, routes, head);
    const name = `topologi-${(c.code || NB.slugify(c.name)).toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'kunde'}-${new Date().toISOString().slice(0, 10)}.${fmt}`;
    res.set('Content-Type', fmt === 'vsdx' ? 'application/vnd.ms-visio.drawing' : 'application/pdf').set('Content-Disposition', `attachment; filename="${name}"`).send(buf);
  } catch (e) { res.status(400).type('text').send(e.message); }
});
// Forbundet via og port fra tegningen
router.post('/devices/:id/link', requireRole('director', 'support'), (req, res) => {
  const d = db.prepare('SELECT * FROM devices WHERE id=?').get(req.params.id); if (!d) return res.status(404).end();
  const err = setParent(d, req.body.parent);
  if (err) flash(req, 'error', err);
  else {
    db.prepare('UPDATE devices SET link_label=? WHERE id=?').run(String(req.body.link_label || '').trim().slice(0, 80) || null, d.id);
    audit(req.user.id, 'device.parent', d.customer_id, `${d.name}: ${req.body.parent}${req.body.link_label ? ' · ' + req.body.link_label : ''}`, req.ip);
    flash(req, 'ok', `${d.name} er gemt.`);
  }
  res.redirect(`/customers/${d.customer_id}?tab=topo&sel=${d.id}`);
});
router.post('/devices/:id/delete', requireRole('director', 'support'), (req, res) => {
  const d = db.prepare("SELECT * FROM devices WHERE id=? AND source='manual'").get(req.params.id); if (!d) return res.status(404).end();
  NB.retire('device', d.netbox_id); NB.retire('ip', d.netbox_ip_id); // udfases i NetBox, slettes ikke
  db.prepare('DELETE FROM devices WHERE id=?').run(d.id);
  audit(req.user.id, 'device.deleted', d.customer_id, d.name, req.ip);
  flash(req, 'ok', `${d.name} er slettet.`);
  res.redirect(`/customers/${d.customer_id}?tab=devices`);
});

// "Sæt valgte i PME" fra enhedslisterne: åbn vedligeholdsformularen med enhederne valgt
router.get('/customers/:id/pme', requireRole('director', 'support'), (req, res) => {
  const d = [].concat(req.query.d || []).map(Number).filter(Boolean);
  if (!d.length) { flash(req, 'error', 'Vælg en eller flere enheder først.'); return res.redirect(`/customers/${req.params.id}?tab=${req.query.tab === 'cctv' ? 'cctv' : 'devices'}`); }
  res.redirect(`/customers/${req.params.id}?tab=maint&pme=1&${d.map((x) => 'd=' + x).join('&')}`);
});

// Kør en MTR-måling mod kundens gateway nu
router.post('/customers/:id/mtr', requireRole('director', 'support'), async (req, res) => {
  const c = getCustomer(req.params.id);
  if (!c) return res.status(404).end();
  try {
    const r = await require('../mtr').runFor(c, 10);
    audit(req.user.id, 'mtr.run', c.id, r.target, req.ip);
    flash(req, 'ok', `Måling færdig: ${r.hops.length} hop, ${r.loss ?? '–'} % tab og ${r.avg ?? '–'} ms til gatewayen.`);
    return res.redirect(`/customers/${c.id}?tab=net&run=${r.id}`);
  } catch (e) { flash(req, 'error', 'Målingen fejlede: ' + e.message); }
  res.redirect(`/customers/${c.id}?tab=net`);
});

// Stillbillede fra et Protect-kamera. Kræver samme adgang som netværket (eller at det er kundens egen bruger). Logges.
router.get('/customers/:id/cameras/:cam/snapshot', requireRole('director', 'support', 'customer'), async (req, res) => {
  const c = getCustomer(req.params.id);
  if (!c) return res.status(404).end();
  const own = req.user.role === 'customer' && req.user.customer_id === c.id;
  if (!own && !(req.user.role !== 'customer' && lib.canAccessNetwork(req.user, c.id))) {
    audit(req.user.id, 'protect.snapshot_denied', c.id, req.params.cam, req.ip);
    return res.status(403).end();
  }
  audit(req.user.id, 'protect.snapshot', c.id, req.params.cam, req.ip);
  res.set('Cache-Control', 'no-store');
  try {
    const p = await unifi.protectCameras(c);
    const cam = p.cameras.find((x) => x.id === req.params.cam);
    if (!cam) return res.status(404).end();
    if (p.demo) {
      res.type('image/svg+xml');
      const off = cam.state !== 'CONNECTED';
      return res.send(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><rect width="640" height="360" fill="${off ? '#3a1d1d' : '#1d2b3a'}"/><text x="320" y="170" fill="#fff" font-family="sans-serif" font-size="28" text-anchor="middle">${cam.name.replace(/[<&>"]/g, '')}</text><text x="320" y="210" fill="#9fb3c8" font-family="sans-serif" font-size="18" text-anchor="middle">${off ? 'Offline' : 'Demo-billede ' + new Date().toLocaleTimeString('da-DK', { timeZone: 'Europe/Copenhagen' })}</text></svg>`);
    }
    const img = await unifi.protectSnapshot(c, req.params.cam, req.query.hq === '1');
    res.type(img.type).send(img.body);
  } catch (e) { res.status(e.status === 503 ? 503 : 502).type('text/plain').send(e.message); }
});

// ---------- Midlertidig adgang ----------
router.post('/customers/:id/access', requireRole('director', 'support'), async (req, res) => {
  const c = getCustomer(req.params.id);
  const s = getSettings();
  const hours = Math.min(Math.max(Number(req.body.hours || s.default_access_hours), 0.5), Number(s.max_access_hours));
  const supportId = is(req.user, 'director') && req.body.support_user_id ? Number(req.body.support_user_id) : req.user.id;
  const ticketId = req.body.ticket_id ? Number(req.body.ticket_id) : null;
  if (!is(req.user, 'director')) {
    // Supportere kræver en åben sag fra kunden
    const t = ticketId && db.prepare("SELECT * FROM tickets WHERE id=? AND customer_id=? AND status NOT IN ('resolved','completed','failed','rejected','cancelled','done')").get(ticketId, c.id);
    if (!t) { flash(req, 'error', 'Vælg en åben sag for at få adgang.'); return res.redirect(`/customers/${c.id}?tab=access`); }
  }
  const id = db.prepare('INSERT INTO access_grants(customer_id,support_user_id,ticket_id,reason,expires_at) VALUES (?,?,?,?,?)')
    .run(c.id, supportId, ticketId, req.body.reason || null, lib.sqlNow(hours)).lastInsertRowid;
  await unifi.provisionTempAccess({ id, customer: c, supportId, hours }).catch(() => {});
  audit(req.user.id, 'access.granted', c.id, `Vindue #${id} til bruger ${supportId} i ${hours} t${ticketId ? `, sag #${ticketId}` : ''}${req.body.reason ? ': ' + req.body.reason : ''}`, req.ip);
  if (ticketId) db.prepare('INSERT INTO ticket_messages(ticket_id,user_id,body,internal) VALUES (?,?,?,1)').run(ticketId, req.user.id, `Adgangsvindue startet (${hours} timer).`);
  flash(req, 'ok', `Adgang aktiv i ${hours} timer.`);
  res.redirect(req.body.back || `/customers/${c.id}?tab=access`);
});
router.post('/access/:id/revoke', requireRole('director', 'support', 'customer'), async (req, res) => {
  const g = db.prepare('SELECT * FROM access_grants WHERE id=?').get(req.params.id);
  if (!g) return res.status(404).end();
  if (req.user.role === 'customer' && req.user.customer_id !== g.customer_id) return res.status(403).end();
  if (!is(req.user, 'director') && req.user.role !== 'customer' && g.support_user_id !== req.user.id) return res.status(403).end();
  db.prepare("UPDATE access_grants SET status='revoked', revoked_at=datetime('now'), revoked_by=? WHERE id=?").run(req.user.id, g.id);
  await unifi.revokeTempAccess(g).catch(() => {});
  audit(req.user.id, 'access.revoked', g.customer_id, `Vindue #${g.id}`, req.ip);
  flash(req, 'ok', 'Adgangen er lukket.');
  res.redirect(req.get('referer') || '/');
});

// ---------- Produkter / garanti ----------
router.post('/customers/:id/products', requireRole('director', 'support', 'sales'), (req, res) => {
  const b = req.body;
  const v = {
    customer_id: req.params.id, name: b.name, vendor: b.vendor || null, model: b.model || null, serial: b.serial || null,
    purchase_date: b.purchase_date, warranty_months: Number(b.warranty_months || 24), has_service: b.has_service ? 1 : 0,
    service_provider: b.service_provider || null, service_level: b.service_level || null, service_end: b.service_end || null,
    price: b.price ? Number(b.price) : null, notes: b.notes || null,
  };
  if (b.product_id) {
    db.prepare(`UPDATE products SET name=@name,vendor=@vendor,model=@model,serial=@serial,purchase_date=@purchase_date,warranty_months=@warranty_months,has_service=@has_service,service_provider=@service_provider,service_level=@service_level,service_end=@service_end,price=@price,notes=@notes WHERE id=@id AND customer_id=@customer_id`).run({ ...v, id: b.product_id });
  } else {
    db.prepare(`INSERT INTO products(customer_id,name,vendor,model,serial,purchase_date,warranty_months,has_service,service_provider,service_level,service_end,price,notes)
      VALUES (@customer_id,@name,@vendor,@model,@serial,@purchase_date,@warranty_months,@has_service,@service_provider,@service_level,@service_end,@price,@notes)`).run(v);
  }
  audit(req.user.id, 'product.saved', req.params.id, b.name, req.ip);
  res.redirect(`/customers/${req.params.id}?tab=warranty`);
});
router.post('/products/:id/delete', requireRole('director', 'support'), (req, res) => {
  const p = db.prepare('SELECT * FROM products WHERE id=?').get(req.params.id);
  db.prepare('DELETE FROM products WHERE id=?').run(req.params.id);
  res.redirect(`/customers/${p.customer_id}?tab=warranty`);
});

// ---------- Dokumentation (Visio m.m.) ----------
const PREVIEWABLE = ['application/pdf', 'image/png', 'image/jpeg', 'image/svg+xml', 'image/gif', 'image/webp'];
router.post('/customers/:id/docs', requireRole('director', 'support'), upload.fields([{ name: 'file', maxCount: 1 }, { name: 'preview', maxCount: 1 }]), async (req, res) => {
  const f = req.files?.file?.[0];
  if (!f) { flash(req, 'error', 'Vælg en fil.'); return res.redirect(`/customers/${req.params.id}?tab=docs`); }
  let previewName = null, previewMime = null;
  const pv = req.files?.preview?.[0];
  if (pv && PREVIEWABLE.includes(pv.mimetype)) { previewName = pv.filename; previewMime = pv.mimetype; }
  else if (PREVIEWABLE.includes(f.mimetype)) { previewName = f.filename; previewMime = f.mimetype; }
  else if (/\.(vsdx?|vsdm|vdx)$/i.test(f.originalname) && await preview.available()) {
    const n = await preview.convert(UPLOADS, f.filename, 'pdf');
    if (n) { previewName = n; previewMime = 'application/pdf'; }
  }
  db.prepare('INSERT INTO documents(customer_id,title,category,original_name,stored_name,mime,size,preview_name,preview_mime,uploaded_by) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(req.params.id, req.body.title || f.originalname, req.body.category || 'Netværkstegning', f.originalname, f.filename, f.mimetype, f.size, previewName, previewMime, req.user.id);
  audit(req.user.id, 'doc.uploaded', req.params.id, f.originalname, req.ip);
  flash(req, 'ok', previewName ? 'Dokumentet er uploadet med forhåndsvisning.' : 'Dokumentet er uploadet (kan downloades; ingen forhåndsvisning).');
  res.redirect(`/customers/${req.params.id}?tab=docs`);
});

function canSeeDoc(user, d) {
  if (!user || !d) return false;
  if (user.role === 'customer') return user.customer_id === d.customer_id;
  return true;
}
router.get('/docs/:id/download', (req, res) => {
  const d = db.prepare('SELECT * FROM documents WHERE id=?').get(req.params.id);
  if (!canSeeDoc(req.user, d)) return res.status(403).end();
  res.download(path.join(UPLOADS, d.stored_name), d.original_name);
});
router.get('/docs/:id/preview', (req, res) => {
  const d = db.prepare('SELECT * FROM documents WHERE id=?').get(req.params.id);
  if (!canSeeDoc(req.user, d) || !d.preview_name) return res.status(404).end();
  res.set('Content-Type', d.preview_mime);
  res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:");
  res.set('Content-Disposition', 'inline');
  fs.createReadStream(path.join(UPLOADS, d.preview_name)).pipe(res);
});
router.get('/docs/:id', (req, res) => {
  const d = db.prepare('SELECT d.*, c.name cname FROM documents d JOIN customers c ON c.id=d.customer_id WHERE d.id=?').get(req.params.id);
  if (!canSeeDoc(req.user, d)) return res.status(403).render('error', { title: 'Ingen adgang', message: 'Du har ikke adgang til dokumentet.' });
  res.render('doc', { title: d.title, d });
});
router.post('/docs/:id/delete', requireRole('director', 'support'), (req, res) => {
  const d = db.prepare('SELECT * FROM documents WHERE id=?').get(req.params.id);
  for (const n of [d.stored_name, d.preview_name]) if (n) fs.rm(path.join(UPLOADS, n), { force: true }, () => {});
  db.prepare('DELETE FROM documents WHERE id=?').run(d.id);
  audit(req.user.id, 'doc.deleted', d.customer_id, d.original_name, req.ip);
  res.redirect(`/customers/${d.customer_id}?tab=docs`);
});

// ---------- Tid og materialer ----------
// Timepris fra formularen: tom = kundens timepris
const rateIn = (v) => { const n = Number(String(v ?? '').trim().replace(',', '.')); return String(v ?? '').trim() !== '' && Number.isFinite(n) && n >= 0 ? n : null; };
router.post('/customers/:id/time', requireRole('director', 'support'), (req, res) => {
  const b = req.body;
  const minutes = Math.round(Number(b.hours || 0) * 60) + Number(b.minutes || 0);
  if (minutes > 0) db.prepare('INSERT INTO time_entries(customer_id,user_id,ticket_id,date,minutes,description,billable,rate) VALUES (?,?,?,?,?,?,?,?)')
    .run(req.params.id, req.user.id, b.ticket_id || null, b.date || new Date().toISOString().slice(0, 10), minutes, b.description || null, b.billable && !lib.PKG.ownCustomer(req.params.id) ? 1 : 0, rateIn(b.rate));
  res.redirect(b.back || `/customers/${req.params.id}?tab=time`);
});
router.post('/customers/:id/materials', requireRole('director', 'support'), (req, res) => {
  const b = req.body;
  db.prepare('INSERT INTO materials(customer_id,date,description,qty,unit_price) VALUES (?,?,?,?,?)')
    .run(req.params.id, b.date || new Date().toISOString().slice(0, 10), b.description, Number(b.qty || 1), Number(b.unit_price || 0));
  res.redirect(`/customers/${req.params.id}?tab=time`);
});

// Sletning af tid og materialer: kun direktøren/admin. Faktureret kan ikke slettes.
for (const [kind, table, label] of [['time', 'time_entries', 'Tidsregistreringen'], ['materials', 'materials', 'Materialet']]) {
  router.post(`/${kind}/:id/delete`, requirePerm('time.delete'), (req, res) => {
    const row = db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(req.params.id);
    if (!row) return res.status(404).render('error', { title: 'Ikke fundet', message: 'Registreringen findes ikke.' });
    if (row.invoice_id) flash(req, 'error', `${label} er faktureret og kan ikke slettes. Slet først fakturakladden under Fakturering.`);
    else {
      db.prepare(`DELETE FROM ${table} WHERE id=?`).run(row.id);
      audit(req.user.id, `${kind}.deleted`, row.customer_id, kind === 'time' ? `${(row.minutes / 60).toFixed(2)} t, ${row.date}: ${row.description || ''}` : `${row.qty} × ${row.description}`, req.ip);
      flash(req, 'ok', `${label} er slettet.`);
    }
    res.redirect(req.body.back || `/customers/${row.customer_id}?tab=time`);
  });
}

// ---------- Månedsrapport ----------
const RP = require('../report');
const reportAccess = (req, res) => {
  const c = getCustomer(req.params.id);
  if (!c || (req.user.role === 'customer' && req.user.customer_id !== c.id)) { res.status(404).render('error', { title: 'Ikke fundet', message: 'Kunden findes ikke.' }); return null; }
  return c;
};
const reportMonth = (q) => (/^\d{4}-\d{2}$/.test(q || '') ? q : new Date().toISOString().slice(0, 7));
router.get('/customers/:id/report', requireRole(...STAFF, 'customer'), (req, res) => {
  const c = reportAccess(req, res); if (!c) return;
  const d = RP.data(c, reportMonth(req.query.month));
  res.render('report', { title: `Rapport ${d.month}`, ...d, layout: false });
});
router.get('/customers/:id/report.pdf', requireRole(...STAFF, 'customer'), async (req, res) => {
  const c = reportAccess(req, res); if (!c) return;
  const month = reportMonth(req.query.month);
  const buf = await RP.pdf(RP.data(c, month));
  res.set('Content-Type', 'application/pdf').set('Content-Disposition', `${req.query.dl ? 'attachment' : 'inline'}; filename="${RP.fileName(c, month)}"`).send(buf);
});
router.post('/customers/:id/report/send', requireRole('director', 'support', 'sales'), async (req, res) => {
  const c = getCustomer(req.params.id); if (!c) return res.redirect('/customers');
  const month = reportMonth(req.body.month);
  const r = await RP.sendFor(c, month);
  audit(req.user.id, 'report.sent', c.id, month, req.ip);
  flash(req, r.ok ? 'ok' : 'error', r.ok ? `Rapporten for ${RP.monthLabel(month)} er sendt til ${c.email}.` : r.why);
  res.redirect(`/customers/${c.id}/report?month=${month}`);
});
router.post('/settings/reports', requirePerm('settings'), async (req, res) => {
  setSetting('report_mail_enabled', req.body.report_mail_enabled ? '1' : '0');
  audit(req.user.id, 'settings.reports', null, req.body.report_mail_enabled ? 'til' : 'fra', req.ip);
  flash(req, 'ok', 'Gemt.');
  res.redirect('/settings#reports');
});

// ---------- Brugere, indstillinger, log, henvendelser ----------
router.get('/users', requireRole('director'), (req, res) => res.redirect('/staff'));

router.get('/settings', requirePerm('settings'), (req, res) => {
  const C = require('../config');
  if (Object.hasOwn(C.INTEG, req.query.edit || '')) return res.redirect('/settings/integrations/' + req.query.edit); // gamle links
  const MI = require('../mileage');
  res.render('settings', { kmRates: MI.allRates(), IG: require('../integrations').overview(), canApprove: require('../quotes').canApprove(req.user), backups: BK.list(), backupLast: BK.last(), backupHealth: BK.health(), backupTest: BK.lastTest(),
    ...db.prepare("SELECT SUM(role!='customer') no2fa, SUM(role='customer') no2faCust FROM users WHERE deleted_at IS NULL AND active=1 AND totp_enabled=0").get(),  title: 'Indstillinger', C, CC: CODES, open: req.query.edit || '', counts: {
    staff: db.prepare("SELECT COUNT(*) n FROM users WHERE role!='customer' AND deleted_at IS NULL").get().n,
    logins: db.prepare("SELECT COUNT(*) n FROM users WHERE role='customer' AND deleted_at IS NULL").get().n } });
});
// Integrationer: gem felter (tomme hemmelige felter beholder den gamle værdi)
function saveInteg(req, g) {
  const C = require('../config');
  for (const [key, , type, , def, opts] of g.fields) {
    const v = req.body[key];
    if (type === 'select') C.set(key, opts.some((o) => o[0] === v) ? v : def);
    else if (type === 'bool') C.set(key, v ? '1' : '0');
    else if (type === 'secret') { if (req.body[key + '_clear']) C.set(key, ''); else if (v) C.set(key, v.trim()); }
    else C.set(key, (v || '').trim());
  }
}
// Siden for én integration
router.get('/settings/integrations/:k', requirePerm('settings'), (req, res) => {
  const C = require('../config'), IG = require('../integrations'), k = req.params.k;
  if (!Object.hasOwn(C.INTEG, k)) return res.redirect('/settings?t=integrations');
  require('../mail'); // sikrer tabellen mail_log
  res.render('integration', { title: C.INTEG[k].name, k, C, g: C.INTEG[k], I: IG.one(k), sections: IG.sections(k), S: IG.states(), nuMissing: k === 'numina' ? require('../numina').missing() : 0,
    mailLog: k === 'mail' ? db.prepare('SELECT * FROM mail_log ORDER BY id DESC LIMIT 25').all() : [] });
});
router.post('/settings/integrations/:k', requirePerm('settings'), (req, res) => {
  const C = require('../config'), g = C.INTEG[req.params.k];
  if (!g) return res.redirect('/settings');
  const old = getSettings();
  saveInteg(req, g);
  const now = getSettings(), ch = g.fields.filter(([key]) => (old['integ.' + key] ?? '') !== (now['integ.' + key] ?? '')).map((x) => x[1]);
  audit(req.user.id, 'settings.integration', null, g.name + (ch.length ? ': ' + ch.join(', ') : ''), req.ip);
  flash(req, 'ok', `${g.name} er gemt.`);
  res.redirect(`/settings/integrations/${req.params.k}`);
});
router.post('/settings/integrations/:k/test', requirePerm('settings'), async (req, res) => {
  const C = require('../config'), k = req.params.k;
  if (C.INTEG[k]) saveInteg(req, C.INTEG[k]); // gem det indtastede, før der testes
  try {
    if (k === 'unifi') {
      if (!unifi.isLive()) throw new Error('Der er ingen API-nøgle.');
      const hosts = await unifi.listHosts();
      flash(req, 'ok', `Forbindelsen virker. Nøglen kan se ${hosts.length} console${hosts.length === 1 ? '' : 's'}. Se dem og opret kunder under UniFi-sites.`);
    } else if (k === 'hook') {
      const url = C.cfg('alert_webhook_url'); if (!url) throw new Error('Der er ingen webhook-adresse.');
      const text = `Testbesked fra ${getSettings().company_name}`;
      const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, content: text }), signal: AbortSignal.timeout(10000) });
      if (!r.ok) throw new Error(`Modtageren svarede ${r.status}.`);
      flash(req, 'ok', 'Testbeskeden er sendt.');
    } else if (k === 'ai') {
      const answer = await require('../ai').reply([{ role: 'user', content: 'Svar kun med ordet OK.' }], null);
      flash(req, require('../ai').enabled() ? 'ok' : 'error', `Svar fra AI: ${answer.slice(0, 200)}`);
    } else if (k === 'mail') {
      const mail = require('../mail');
      if (C.cfg('mail_enabled') !== '1') throw new Error('Slå e-mail til først.');
      if (!C.cfg('smtp_host')) throw new Error('Der er ingen SMTP-server.');
      await mail.testSmtp(req.user.email);
      let msg = `SMTP virker. Der er sendt en testmail til ${req.user.email}.`;
      if (C.cfg('imap_host')) { const st = await mail.testImap(); msg += ` IMAP virker: ${st.unseen ?? '?'} ulæste af ${st.messages ?? '?'} i indbakken.`; }
      flash(req, 'ok', msg);
    } else if (k === 'zabbix' || k === 'orion') {
      const st = await require('../extalerts').sync(k);
      if (!st.ok) throw new Error(st.error);
      flash(req, 'ok', `Forbindelsen virker. ${st.active} ${st.active === 1 ? 'aktivt problem' : 'aktive problemer'}, ${st.mapped} på kunder${st.created ? `, ${st.created} ${st.created === 1 ? 'ny alarm' : 'nye alarmer'}` : ''}${st.unmapped.length ? `. Uden kunde: ${st.unmapped.slice(0, 10).join(', ')}` : ''}.${C.cfg(k + '_enabled') !== '1' ? ' Slå hentningen til, så det sker automatisk.' : ''}`);
    } else if (k === 'omada') {
      const OM = require('../omada'); if (!OM.on()) throw new Error('Udfyld adresse, Omada ID og Client ID og secret (eller en API-nøgle).');
      const sites = await OM.listSites(null); const st = await OM.sync();
      flash(req, 'ok', `Forbindelsen til Omada virker. ${sites.length} ${sites.length === 1 ? 'site' : 'sites'}: ${sites.slice(0, 15).map((s) => s.name).join(', ')}${sites.length > 15 ? ' …' : ''}. ${st.customers ? `${st.devices} enheder hentet for ${st.customers} ${st.customers === 1 ? 'kunde' : 'kunder'}.` : 'Vælg sitet på kunden under Rediger.'}${st.errors.length ? ' Fejl: ' + st.errors.join(' · ') : ''}`);
    } else if (k === 'calsync') {
      const CS = require('../calsync'), who = await CS.test(req.user);
      const name = CS.provider() === 'google' ? 'Google Kalender' : 'Microsoft 365';
      if (C.cfg('calsync_enabled') !== '1') flash(req, 'ok', `Forbindelsen til ${name} virker (kalenderen for ${who}). Slå synkroniseringen til for at lægge begivenhederne i kalenderne.`);
      else {
        const st = await CS.sync();
        flash(req, st.ok ? 'ok' : 'error', `Forbindelsen til ${name} virker. ${st.users} ${st.users === 1 ? 'medarbejder' : 'medarbejdere'} synkroniseret: ${st.created} oprettet, ${st.updated} opdateret, ${st.deleted} slettet.${st.errors.length ? ' Fejl: ' + st.errors.slice(0, 5).join(' · ') : ''}`);
      }
    } else if (k === 'netbox') {
      const st = await require('../netbox').sync();
      if (!st.ok) throw new Error(st.errors[0]);
      flash(req, st.errors.length ? 'error' : 'ok', `Forbindelsen til NetBox ${st.version} virker. ${st.customers} ${st.customers === 1 ? 'kunde' : 'kunder'} synkroniseret: ${st.created} oprettet og ${st.updated} opdateret i NetBox, ${st.imported.devices} enheder og ${st.imported.scopes} prefixes hentet ind.${st.errors.length ? ' Fejl: ' + st.errors.slice(0, 5).join(' · ') : ''}${C.cfg('netbox_enabled') !== '1' ? ' Slå synkroniseringen til, så det sker automatisk.' : ''}`);
    } else if (k === 'notify') {
      flash(req, 'ok', await require('../notify').test());
    } else if (k === 'numina') {
      const t = await require('../numina').test();
      flash(req, t.found ? 'ok' : 'error', `Forbindelsen til Numina virker. Virksomhed: ${t.name || 'ukendt'}.${!t.sales ? ' Nøglen kan ikke læse kontoplanen, så salgskontoen er ikke tjekket.' : `${t.found ? '' : ` Salgskonto ${t.no} findes ikke i Numina.`} Dine salgskonti: ${t.sales.slice(0, 15).map((a) => `${a.no} ${a.name} (${a.vat ? 'moms ' + a.vat : 'uden moms'})`).join(', ') || 'ingen'}.`}${t.canBook ? '' : ' Nøglen må ikke bogføre, så du kan ikke sende fakturaer til kunden fra portalen.'}`);
    } else if (k === 'dinero') {
      const n = await require('../billing').testDinero();
      flash(req, 'ok', `Forbindelsen til Dinero virker. Organisationen har ${n} ${n === 1 ? 'kontakt' : 'kontakter'}.`);
    } else throw new Error('Der er ingen test for denne integration.');
  } catch (e) { flash(req, 'error', 'Testen fejlede: ' + e.message); }
  res.redirect(`/settings/integrations/${k}`);
});
// Opret alle aktive, betalende kunder i Numina (dem, der mangler) og send ændringer
router.post('/settings/numina/customers', requirePerm('settings'), async (req, res) => {
  const C = require('../config'), NU = require('../numina'); saveInteg(req, C.INTEG.numina);
  if (!C.cfg('numina_api_key')) flash(req, 'error', 'Indsæt API-nøglen fra Numina først.');
  else {
    const st = await NU.touchAll().catch((e) => ({ created: 0, updated: 0, errors: [e.message] }));
    audit(req.user.id, 'settings.integration', null, `Numina: kunder sendt, ${st.created} oprettet, ${st.updated} opdateret`, req.ip);
    const off = NU.customersOn() ? '' : ` Ændringer sendes ikke automatisk, fordi ${C.cfg('numina_use') === '1' ? '"Hold kunderne ved lige i Numina"' : '"Send nye fakturaer til Numina"'} er slået fra.`;
    flash(req, st.errors.length ? 'error' : 'ok', `Kunder i Numina: ${st.created} oprettet og ${st.updated} opdateret.${off}${st.errors.length ? ' Fejl: ' + st.errors.slice(0, 5).join(' · ') : ''}`);
  }
  res.redirect('/settings/integrations/numina');
});
// Fuld synkronisering med NetBox (overskriver også felter, der er rettet i NetBox)
router.post('/settings/netbox/sync', requirePerm('settings'), async (req, res) => {
  const C = require('../config'); saveInteg(req, C.INTEG.netbox);
  const st = await require('../netbox').sync({ force: true }).catch((e) => ({ ok: false, errors: [e.message] }));
  if (!st.ok) flash(req, 'error', 'Synkroniseringen fejlede: ' + st.errors[0]);
  else flash(req, st.errors.length ? 'error' : 'ok', `NetBox er synkroniseret: ${st.customers} ${st.customers === 1 ? 'kunde' : 'kunder'}, ${st.created} oprettet og ${st.updated} opdateret, ${st.imported.devices} enheder og ${st.imported.scopes} prefixes hentet ind.${st.errors.length ? ' Fejl: ' + st.errors.slice(0, 5).join(' · ') : ''}`);
  res.redirect('/settings/integrations/netbox');
});
// ---------- Backup og sikkerhed ----------
const BK = require('../backup');
router.post('/settings/caseno', requirePerm('settings'), (req, res) => {
  const K = require('../cases'), bad = [];
  for (const k of Object.keys(K.KINDS)) {
    const v = String(req.body['caseno_' + k] || '').trim();
    if (!v) { setSetting('caseno_' + k, ''); continue; }
    if (v.length > 40 || !/\{nr(:\d)?\}/.test(v) || /[\[\]<>"\\]/.test(v) || (v.match(/\{nr(:\d)?\}/g) || []).length > 1) { bad.push(K.KINDS[k].plural); continue; }
    setSetting('caseno_' + k, v);
  }
  audit(req.user.id, 'settings.caseno', null, null, req.ip);
  flash(req, bad.length ? 'error' : 'ok', bad.length ? `Formatet for ${bad.join(', ')} er ikke gemt. Det skal indeholde {nr} én gang og må ikke have [ ] < > eller anførselstegn.` : 'Sagsnumrene er gemt.');
  res.redirect('/settings#caseno');
});
// Lukkekoder: én ad gangen, så de andre ikke røres
const CODES = require('../closecodes'), CKINDS = require('../cases').KINDS;
const ccBack = (kind) => `/settings?cc=${CKINDS[kind] ? kind : ''}#closecodes`;
router.post('/settings/closecodes', requirePerm('settings'), (req, res) => {
  try { const l = CODES.add(req.body.kind, req.body.label); audit(req.user.id, 'settings.closecodes', null, `tilføjet: ${l}`, req.ip); flash(req, 'ok', 'Lukkekoden er tilføjet.'); }
  catch (e) { flash(req, 'error', e.message); }
  res.redirect(ccBack(req.body.kind));
});
router.post('/settings/closecodes/standard', requirePerm('settings'), (req, res) => {
  if (CKINDS[req.body.kind]) { const n = CODES.addMissing(req.body.kind); audit(req.user.id, 'settings.closecodes', null, `${n} standardkoder tilføjet`, req.ip); flash(req, 'ok', 'Standardkoderne er tilføjet.'); }
  res.redirect(ccBack(req.body.kind));
});
router.post(['/settings/closecodes/:id', '/settings/closecodes/:id/:act'], requirePerm('settings'), (req, res) => {
  const c = CODES.get(req.params.id), act = req.params.act || 'rename'; if (!c) return res.redirect('/settings#closecodes');
  try {
    let msg;
    if (act === 'rename') { const n = CODES.rename(c.id, req.body.label); msg = 'Lukkekoden er gemt.'; if (n.label !== c.label) audit(req.user.id, 'settings.closecodes', null, `${c.label} → ${n.label}`, req.ip); }
    else if (act === 'hide' || act === 'show') { CODES.setHidden(c.id, act === 'hide'); msg = act === 'hide' ? 'Lukkekoden er skjult.' : 'Lukkekoden vises igen.'; audit(req.user.id, 'settings.closecodes', null, `${act === 'hide' ? 'skjult' : 'vist'}: ${c.label}`, req.ip); }
    else if (act === 'delete') { CODES.remove(c.id); msg = 'Lukkekoden er slettet.'; audit(req.user.id, 'settings.closecodes', null, `slettet: ${c.label}`, req.ip); }
    else return res.status(404).end();
    flash(req, 'ok', msg);
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect(ccBack(c.kind));
});
// Firmaoplysninger og logo til dokumenter
const CO = require('../company'), SITE_MEDIA = require('../website').MEDIA;
const LOGO_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg' };
const logoUp = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } }).single('logo');
router.post('/settings/company', requirePerm('settings'), (req, res, next) => logoUp(req, res, (e) => { if (e) { flash(req, 'error', e.code === 'LIMIT_FILE_SIZE' ? 'Logoet er større end 5 MB.' : 'Logoet kunne ikke uploades.'); return res.redirect('/settings#company'); } next(); }), (req, res) => {
  const bad = CO.save(req.body), f = req.file, old = getSettings().company_logo;
  let logo;
  if (f?.size) {
    // Indholdet afgør typen; PDF-rapporten kan kun vise PNG og JPG
    const type = f.buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'image/png' : f.buffer[0] === 0xff && f.buffer[1] === 0xd8 && f.buffer[2] === 0xff ? 'image/jpeg' : null;
    if (!type) bad.push('Logo (skal være PNG eller JPG)');
    else { logo = crypto.randomBytes(16).toString('hex') + LOGO_EXT[type]; fs.writeFileSync(path.join(SITE_MEDIA, logo), f.buffer); }
  } else if (req.body.logo_remove) logo = '';
  if (logo !== undefined) { setSetting('company_logo', logo); if (old) fs.rm(path.join(SITE_MEDIA, path.basename(old)), () => {}); }
  audit(req.user.id, 'settings.company', null, null, req.ip);
  flash(req, bad.length ? 'error' : 'ok', bad.length ? `Ikke gemt, fordi værdien er ugyldig: ${bad.join(', ')}. Resten er gemt.` : 'Firmaoplysningerne er gemt.');
  res.redirect('/settings#company');
});
// Design og faste tekster på tilbud og fakturaer (src/docdesign.js); eksemplet viser formularens valg uden at gemme
const DD = require('../docdesign');
router.post('/settings/documents', requirePerm('settings'), (req, res) => {
  DD.save(req.body);
  audit(req.user.id, 'settings.documents', null, null, req.ip);
  flash(req, 'ok', 'Designet er gemt.');
  res.redirect('/settings#documents');
});
router.post('/settings/documents/preview', requirePerm('settings'), async (req, res) => {
  const inv = req.query.kind === 'invoice';
  DD.send(res, await DD.sample(inv ? 'invoice' : 'quote', req.body), inv ? 'eksempel-faktura.pdf' : 'eksempel-tilbud.pdf');
});
router.post('/settings/alarmcases', requirePerm('settings'), (req, res) => {
  const b = req.body, n = (v, d, lo, hi) => String(Math.min(hi, Math.max(lo, Math.round(Number(v)) || d)));
  setSetting('autoclose_enabled', b.autoclose_enabled ? '1' : '0');
  setSetting('autoclose_minutes', n(b.autoclose_minutes, 15, 1, 1440));
  setSetting('problem_enabled', b.problem_enabled ? '1' : '0');
  setSetting('flap_count', n(b.flap_count, 3, 2, 50));
  setSetting('flap_hours', n(b.flap_hours, 24, 1, 720));
  audit(req.user.id, 'settings.alarmcases', null, null, req.ip);
  flash(req, 'ok', 'Indstillingerne for alarmsager er gemt.');
  res.redirect('/settings#alarmcases');
});
router.post('/settings/backup', requirePerm('settings'), (req, res) => {
  const b = req.body, dir = String(b.backup_copy_dir || '').trim();
  if (dir && (!dir.startsWith('/') || dir.includes('..'))) { flash(req, 'error', 'Mappen skal være en fuld sti, fx /share/msp-portal-backup.'); return res.redirect('/settings#backup'); }
  const old = getSettings();
  setSetting('backup_enabled', b.backup_enabled ? '1' : '0');
  setSetting('backup_time', /^\d{2}:\d{2}$/.test(b.backup_time || '') ? b.backup_time : '03:00');
  setSetting('backup_keep', String(Math.min(365, Math.max(1, Number(b.backup_keep) || 14))));
  setSetting('backup_copy_dir', dir);
  setSetting('backup_warn', b.backup_warn ? '1' : '0');
  setSetting('backup_max_hours', String(Math.min(720, Math.max(1, Math.round(Number(b.backup_max_hours)) || 36))));
  setSetting('backup_test_auto', b.backup_test_auto ? '1' : '0');
  audit(req.user.id, 'settings.backup', null, diff({ backup_enabled: 'automatisk', backup_time: 'klokken', backup_keep: 'behold', backup_copy_dir: 'kopi til', backup_warn: 'advarsel', backup_max_hours: 'højeste alder (timer)', backup_test_auto: 'ugentlig test' }, old, getSettings(), true), req.ip);
  flash(req, 'ok', 'Backup-indstillingerne er gemt.');
  res.redirect('/settings#backup');
});
router.post('/settings/backup/run', requirePerm('settings'), async (req, res) => {
  try { const r = await BK.run('manuel, ' + req.user.name); audit(req.user.id, 'backup.created', null, r.file, req.ip); flash(req, r.copied && String(r.copied).startsWith('fejl') ? 'error' : 'ok', `Backup ${r.file} (${(r.size / 1048576).toFixed(1).replace('.', ',')} MB) er taget.${r.copied ? (String(r.copied).startsWith('fejl') ? ' Kopien fejlede: ' + r.copied.slice(6) : ' Kopieret til ' + r.copied + '.') : ''}`); }
  catch (e) { flash(req, 'error', 'Backuppen fejlede: ' + e.message); }
  res.redirect('/settings#backup');
});
// Prøv en gendannelse i en midlertidig mappe. De rigtige data røres ikke.
router.post('/settings/backup/test/:file', requirePerm('settings'), async (req, res) => {
  if (!BK.NAME.test(req.params.file)) return res.status(404).end();
  const r = await BK.test(req.params.file, req.user.name);
  audit(req.user.id, r.ok ? 'backup.tested' : 'backup.test_failed', null, r.file + (r.ok ? '' : ': ' + r.error), req.ip);
  flash(req, r.ok ? 'ok' : 'error', r.ok ? `Backuppen ${r.file} kan gendannes.` : `Testen af ${r.file} fejlede: ${r.error}`);
  res.redirect('/settings#backup');
});
router.get('/settings/backup/:file', requirePerm('settings'), (req, res) => {
  if (!BK.NAME.test(req.params.file)) return res.status(404).end();
  const f = path.join(BK.DIR, req.params.file);
  if (!fs.existsSync(f)) return res.status(404).end();
  audit(req.user.id, 'backup.downloaded', null, req.params.file, req.ip);
  res.download(f);
});
router.post('/settings/vault', requirePerm('settings'), (req, res) => {
  const V = require('../vault'), on = !!req.body.vault_enabled;
  setSetting('vault_enabled', on ? '1' : '0');
  if (!on) V.lock();
  audit(req.user.id, 'settings.vault', null, on ? 'Adgangskoder slået til' : 'Adgangskoder slået fra', req.ip);
  flash(req, 'ok', on ? 'Adgangskoder er slået til. Fanen findes under kunderne for brugere med rettigheden.' : 'Adgangskoder er slået fra. Gemte poster bliver liggende krypteret.');
  res.redirect('/settings#vault');
});
// To-faktor: 0 = frivillig, 1 = krav for medarbejdere, all = krav for alle, også kundelogins (håndhæves i server.js)
router.post('/settings/security', requirePerm('settings'), (req, res) => {
  const v = ['1', 'all'].includes(req.body.require_2fa) ? req.body.require_2fa : '0';
  if (v !== '0' && !req.user.totp_enabled) { flash(req, 'error', 'Slå to-faktor til på din egen profil først, så du ikke låser dig selv ude.'); return res.redirect('/settings#security'); }
  setSetting('require_2fa', v);
  audit(req.user.id, 'settings.security', null, { 0: '2FA frivillig', 1: '2FA påkrævet for medarbejdere', all: '2FA påkrævet for alle brugere' }[v], req.ip);
  flash(req, 'ok', { 0: 'To-faktor er frivillig.', 1: 'To-faktor er nu påkrævet for medarbejdere.', all: 'To-faktor er nu påkrævet for alle medarbejdere og kundelogins.' }[v]);
  res.redirect('/settings#security');
});
// Kun disse nøgler kan gemmes her. Andre (fx boksens godkendte netværk og to-faktor-kravet) har egne regler og egne adresser.
const SETTING_LABELS = { default_lang: 'standardsprog', public_url: 'offentlig adresse', vat_rate: 'momssats', vat_exempt: 'momsfritaget', hourly_rate: 'timepris', min_invoice: 'mindste fakturabeløb', auto_drafts: 'automatiske kladder', km_bill_rate: 'pris pr. km', sla_mult_low: 'SLA-faktor lav', sla_mult_normal: 'SLA-faktor normal',
  sla_mult_high: 'SLA-faktor høj', sla_mult_critical: 'SLA-faktor kritisk', sla_warn_pct: 'SLA-advarsel (%)', sla_notify: 'SLA-advarsler', default_access_hours: 'standardadgang (timer)', max_access_hours: 'højeste adgang (timer)',
  pub_prices: 'priser på forsiden', shop_prices: 'priser i webshoppen' };
router.post('/settings', requirePerm('settings'), (req, res) => {
  const old = getSettings();
  for (const k of Object.keys(SETTING_LABELS)) if (k in req.body) { const v = req.body[k]; setSetting(k, Array.isArray(v) ? v[v.length - 1] : v); }
  audit(req.user.id, 'settings.updated', null, diff(SETTING_LABELS, old, getSettings(), true), req.ip);
  flash(req, 'ok', 'Indstillinger gemt.');
  res.redirect('/settings' + (/^[a-z]+$/.test(req.body.back || '') ? '#' + req.body.back : ''));
});
router.post('/settings/mail/poll', requirePerm('settings'), async (req, res) => {
  const C = require('../config');
  if (C.INTEG.mail) saveInteg(req, C.INTEG.mail);
  const r = await require('../mail').poll({ force: true });
  if (r.skipped) flash(req, 'error', 'E-mail er slået fra, eller der er ingen IMAP-server.');
  else if (r.error) flash(req, 'error', 'IMAP fejlede: ' + r.error);
  else flash(req, 'ok', `Hentet ${r.fetched} ny${r.fetched === 1 ? '' : 'e'} mail${r.fetched === 1 ? '' : 's'}. ${r.results.filter((x) => x.status === 'added').length} lagt i sager, ${r.results.filter((x) => x.status === 'created').length} nye sager.`);
  res.redirect('/settings/integrations/mail');
});
router.post('/settings/sync', requirePerm('settings'), async (req, res) => {
  try { await unifi.sync(); flash(req, 'ok', 'Synkronisering kørt.'); } catch (e) { flash(req, 'error', 'Fejl: ' + e.message); }
  res.redirect('/settings/integrations/unifi');
});

router.get('/contacts', requireRole('director', 'sales'), (req, res) => {
  const vis = ['alle', 'haandterede'].includes(req.query.vis) ? req.query.vis : 'nye';
  const where = vis === 'nye' ? 'WHERE handled=0' : vis === 'haandterede' ? 'WHERE handled=1' : '';
  const counts = db.prepare('SELECT SUM(handled=0) nye, SUM(handled=1) haandterede, COUNT(*) alle FROM contact_requests').get();
  res.render('contacts', { title: 'Henvendelser', vis, counts, rows: db.prepare(`SELECT * FROM contact_requests ${where} ORDER BY handled, created_at DESC, id DESC LIMIT 500`).all() });
});
const contactsBack = (req) => '/contacts' + (['alle', 'haandterede'].includes(req.body.vis) ? '?vis=' + req.body.vis : '');
router.post('/contacts/:id/handled', requireRole('director', 'sales'), (req, res) => {
  db.prepare('UPDATE contact_requests SET handled=1 WHERE id=?').run(req.params.id);
  res.redirect(contactsBack(req));
});
router.post('/contacts/:id/delete', requireRole('director', 'sales'), (req, res) => {
  const n = db.prepare('DELETE FROM contact_requests WHERE id=?').run(req.params.id).changes;
  if (n) audit(req.user.id, 'contacts.delete', null, '1 henvendelse');
  res.redirect(contactsBack(req));
});
// Flere på én gang: markér som håndteret / ikke håndteret, eller slet
router.post('/contacts/bulk', requireRole('director', 'sales'), (req, res) => {
  const ids = [].concat(req.body.ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  const act = req.body.action;
  let n = 0;
  if (act === 'delete_handled') n = db.prepare('DELETE FROM contact_requests WHERE handled=1').run().changes;
  else if (ids.length) {
    const q = ids.map(() => '?').join(',');
    if (act === 'handled') n = db.prepare(`UPDATE contact_requests SET handled=1 WHERE id IN (${q})`).run(...ids).changes;
    else if (act === 'unhandled') n = db.prepare(`UPDATE contact_requests SET handled=0 WHERE id IN (${q})`).run(...ids).changes;
    else if (act === 'delete') n = db.prepare(`DELETE FROM contact_requests WHERE id IN (${q})`).run(...ids).changes;
  }
  if (act === 'delete' || act === 'delete_handled') { if (n) audit(req.user.id, 'contacts.delete', null, `${n} henvendelser`); flash(req, 'ok', `${n} henvendelser slettet.`); }
  else if (act === 'handled' || act === 'unhandled') flash(req, 'ok', `${n} henvendelser opdateret.`);
  else if (!ids.length) flash(req, 'error', 'Vælg mindst én henvendelse.');
  res.redirect(contactsBack(req));
});

module.exports = router;
