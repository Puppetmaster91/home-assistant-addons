// Fælles hjælpefunktioner: priser, oppetid, garanti, SLA, adgang.
const { db, getSettings } = require('./db');
require('./cases'); // sikrer kolonnen device_samples.maint

const PACKAGES = { drift: 'Drift', tm: 'Time and material', pilot: 'Pilot / gratis' };
const SIZES = { small: 'Lille (1–5 enheder)', medium: 'Mellem (6–20 enheder)', large: 'Stor (20+ enheder)' };
const ROLES = { director: 'Ledelse', staff: 'Medarbejder', sales: 'Sælger', support: 'Supporter', hr: 'HR', customer: 'Kunde' };
const PRIORITIES = { low: 'Lav', normal: 'Normal', high: 'Høj', critical: 'Kritisk' };
const TICKET_STATUS = { open: 'Åben', in_progress: 'I gang', waiting: 'Afventer kunde', resolved: 'Løst' };

function driftPrice(c, s = getSettings()) {
  if (c.package !== 'drift') return 0;
  if (c.monthly_price_override != null && c.monthly_price_override !== '') return Number(c.monthly_price_override);
  const base = Number(s['price_' + c.network_size] || 0);
  const km = Math.max(0, Number(c.distance_km || 0) - Number(s.free_km || 0));
  return Math.round(base + km * Number(s.price_per_km || 0));
}
function hourlyRate(c, s = getSettings()) {
  return Number(c.hourly_rate || s.hourly_rate || 0);
}

// Oppetid i procent over de seneste N dage, baseret på målinger.
function uptime(customerId, days = 30) {
  const r = db.prepare(`SELECT AVG(s.online)*100 AS pct, COUNT(*) n FROM device_samples s
    JOIN devices d ON d.id=s.device_id WHERE d.customer_id=? AND s.ts >= ? AND s.maint=0`)
    .get(customerId, new Date(Date.now() - days * 864e5).toISOString());
  return r.n ? Math.round(r.pct * 100) / 100 : null;
}
function deviceUptime(deviceId, days = 30) {
  const r = db.prepare('SELECT AVG(online)*100 pct, COUNT(*) n FROM device_samples WHERE device_id=? AND ts >= ? AND maint=0')
    .get(deviceId, new Date(Date.now() - days * 864e5).toISOString());
  return r.n ? Math.round(r.pct * 100) / 100 : null;
}
// Daglig oppetid til mini-graf
function dailyUptime(customerId, days = 30) {
  return db.prepare(`SELECT substr(s.ts,1,10) day, AVG(s.online)*100 pct FROM device_samples s
    JOIN devices d ON d.id=s.device_id WHERE d.customer_id=? AND s.ts >= ? AND s.maint=0 GROUP BY day ORDER BY day`)
    .all(customerId, new Date(Date.now() - days * 864e5).toISOString());
}

function customerStatus(customerId) {
  const r = db.prepare("SELECT COUNT(*) total, SUM(status='online') online FROM devices WHERE customer_id=? AND source NOT IN ('manual','netbox')").get(customerId);
  const state = r.total === 0 ? 'unknown' : r.online === r.total ? 'ok' : r.online === 0 ? 'down' : 'degraded';
  return { total: r.total, online: r.online || 0, state };
}

function warranty(p) {
  const start = new Date(p.purchase_date);
  const end = new Date(start); end.setMonth(end.getMonth() + Number(p.warranty_months));
  const now = new Date();
  const total = end - start;
  const used = Math.min(Math.max(now - start, 0), total);
  const pct = total > 0 ? Math.round((used / total) * 100) : 100;
  const daysLeft = Math.ceil((end - now) / 864e5);
  const state = daysLeft <= 0 ? 'expired' : daysLeft <= 90 ? 'soon' : 'ok';
  let service = null;
  if (p.has_service && p.service_end) {
    const se = new Date(p.service_end);
    const sd = Math.ceil((se - now) / 864e5);
    service = { end: p.service_end, daysLeft: sd, state: sd <= 0 ? 'expired' : sd <= 60 ? 'soon' : 'ok' };
  }
  return { end: end.toISOString().slice(0, 10), pct, daysLeft, state, service };
}

function sqlNow(offsetHours = 0) {
  return new Date(Date.now() + offsetHours * 3600e3).toISOString().replace('T', ' ').slice(0, 19);
}
// Kunder uden SLA (fx gratis eller ikke-betalende) får ingen svar- og løsningstider og ingen oppetidsgaranti
{ const cc = db.prepare('PRAGMA table_info(customers)').all().map((c) => c.name); if (!cc.includes('no_sla')) db.exec('ALTER TABLE customers ADD COLUMN no_sla INTEGER NOT NULL DEFAULT 0');
  // Ophørte kunder: beholdes med historik, men markeres (og sættes som udfaset i NetBox)
  if (!cc.includes('active')) db.exec('ALTER TABLE customers ADD COLUMN active INTEGER NOT NULL DEFAULT 1');
  if (!cc.includes('ended_at')) db.exec('ALTER TABLE customers ADD COLUMN ended_at TEXT');
  const tc = db.prepare('PRAGMA table_info(tickets)').all().map((c) => c.name); if (!tc.includes('sla_excluded')) db.exec('ALTER TABLE tickets ADD COLUMN sla_excluded INTEGER NOT NULL DEFAULT 0'); }
function slaFor(pkg, s = getSettings()) {
  return { response: Number(s[`sla_${pkg}_response`] || 24), resolve: Number(s[`sla_${pkg}_resolve`] || 72) };
}
function slaState(t) {
  if ((t.kind && t.kind !== 'incident') || t.sla_excluded) return 'none';
  const now = sqlNow();
  if (t.status === 'resolved') return t.resolved_at && t.resolve_due && t.resolved_at > t.resolve_due ? 'breached' : 'met';
  if (t.resolve_due && now > t.resolve_due) return 'breached';
  if (!t.first_response_at && t.response_due && now > t.response_due) return 'breached';
  const due = !t.first_response_at ? t.response_due : t.resolve_due;
  if (due && (new Date(due.replace(' ', 'T') + 'Z') - Date.now()) < 2 * 3600e3) return 'warning';
  return 'ok';
}

// Har brugeren adgang til kundens netværk lige nu?
function activeGrant(user, customerId) {
  expireGrants();
  return db.prepare("SELECT * FROM access_grants WHERE customer_id=? AND support_user_id=? AND status='active' AND expires_at > ? ORDER BY expires_at DESC LIMIT 1")
    .get(customerId, user.id, sqlNow());
}
function canAccessNetwork(user, customerId) {
  if (user.perms ? user.perms.has('network.always') : user.role === 'director') return true;
  if (user.areas ? user.areas.has('support') || user.areas.has('director') : user.role === 'support') return !!activeGrant(user, customerId);
  return false;
}
function expireGrants() {
  const n = sqlNow();
  const expired = db.prepare("SELECT * FROM access_grants WHERE status='active' AND expires_at <= ?").all(n);
  for (const g of expired) {
    db.prepare("UPDATE access_grants SET status='expired' WHERE id=?").run(g.id);
    db.prepare('INSERT INTO audit_log(user_id,customer_id,action,details) VALUES (?,?,?,?)')
      .run(g.support_user_id, g.customer_id, 'access.expired', `Adgangsvindue #${g.id} udløb automatisk`);
    require('./unifi').revokeTempAccess(g).catch(() => {});
  }
}

const kr = (n) => (Number(n) || 0).toLocaleString('da-DK', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' kr.';
const fmtDate = (s) => (s ? new Date(String(s).includes('T') ? s : String(s).replace(' ', 'T') + (String(s).length > 10 ? 'Z' : '')).toLocaleString('da-DK', { dateStyle: 'short', timeStyle: String(s).length > 10 ? 'short' : undefined, timeZone: process.env.TZ || 'Europe/Copenhagen' }) : '–');

module.exports = { PACKAGES, SIZES, ROLES, PRIORITIES, TICKET_STATUS, driftPrice, hourlyRate, uptime, deviceUptime, dailyUptime, customerStatus, warranty, slaFor, slaState, sqlNow, activeGrant, canAccessNetwork, expireGrants, kr, fmtDate };
