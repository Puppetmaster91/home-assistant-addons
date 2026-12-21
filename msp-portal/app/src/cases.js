// Sagssystem: incident, change og projekt i én tabel (tickets) + planlagt vedligehold (PME).
const { db, getSettings } = require('./db');

// --- Skema ---
{
  const tc = db.prepare('PRAGMA table_info(tickets)').all().map((c) => c.name);
  const add = (n, d) => { if (!tc.includes(n)) db.exec(`ALTER TABLE tickets ADD COLUMN ${n} ${d}`); };
  add('kind', "TEXT NOT NULL DEFAULT 'incident'");
  add('related_id', 'INTEGER');
  add('description', 'TEXT');
  // change
  add('change_type', 'TEXT'); add('risk', 'TEXT'); add('impact', 'TEXT'); add('plan', 'TEXT'); add('rollback', 'TEXT');
  add('planned_start', 'TEXT'); add('planned_end', 'TEXT');
  add('needs_approval', 'INTEGER DEFAULT 1'); add('approval', 'TEXT'); add('approved_by', 'INTEGER'); add('approved_name', 'TEXT'); add('approved_at', 'TEXT'); add('approval_note', 'TEXT');
  // problem
  add('root_cause', 'TEXT'); add('workaround', 'TEXT'); add('problem_device_id', 'INTEGER');
  // projekt
  add('start_date', 'TEXT'); add('due_date', 'TEXT'); add('budget_hours', 'REAL'); add('budget_amount', 'REAL');
  add('closed_at', 'TEXT');
  // lukning: kode (fra listen under Indstillinger) og tekst (kunden kan se den)
  add('close_code', 'TEXT'); add('close_note', 'TEXT');
  const sc = db.prepare('PRAGMA table_info(device_samples)').all().map((c) => c.name);
  if (!sc.includes('maint')) db.exec('ALTER TABLE device_samples ADD COLUMN maint INTEGER NOT NULL DEFAULT 0');
  const ac = db.prepare('PRAGMA table_info(alerts)').all().map((c) => c.name);
  if (!ac.includes('maint')) db.exec('ALTER TABLE alerts ADD COLUMN maint INTEGER NOT NULL DEFAULT 0');
}
db.exec(`
CREATE TABLE IF NOT EXISTS project_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  title TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0, assigned_to INTEGER REFERENCES users(id),
  due_date TEXT, sort INTEGER NOT NULL DEFAULT 0, done_at TEXT
);
CREATE TABLE IF NOT EXISTS maintenance (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  ticket_id INTEGER REFERENCES tickets(id) ON DELETE CASCADE,
  title TEXT NOT NULL, starts_at TEXT NOT NULL, ends_at TEXT NOT NULL,
  device_ids TEXT,            -- ",3,7," eller NULL = alt udstyr hos kunden
  created_by INTEGER REFERENCES users(id), created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_maint ON maintenance(customer_id, starts_at, ends_at);
`);

const KINDS = {
  incident: { label: 'Incident', prefix: 'INC', plural: 'Incidents' },
  change: { label: 'Change', prefix: 'CHG', plural: 'Changes' },
  project: { label: 'Projekt', prefix: 'PRJ', plural: 'Projekter' },
  problem: { label: 'Problem', prefix: 'PRB', plural: 'Problemer' },
};
const STATUS = {
  incident: { open: 'Åben', in_progress: 'I gang', waiting: 'Afventer kunde', resolved: 'Løst' },
  change: { draft: 'Kladde', awaiting_approval: 'Afventer godkendelse', approved: 'Godkendt', in_progress: 'Udføres', completed: 'Gennemført', failed: 'Fejlet / rullet tilbage', rejected: 'Afvist', cancelled: 'Annulleret' },
  project: { planned: 'Planlagt', active: 'I gang', on_hold: 'På pause', done: 'Afsluttet', cancelled: 'Annulleret' },
  problem: { open: 'Åben', investigating: 'Under undersøgelse', known_error: 'Kendt fejl', resolved: 'Løst' },
};
const FIRST = { incident: 'open', change: 'draft', project: 'planned', problem: 'open' };
const CLOSED = new Set(['resolved', 'completed', 'failed', 'rejected', 'cancelled', 'done']);
const CHANGE_TYPES = { standard: 'Standard (forhåndsgodkendt)', normal: 'Normal', emergency: 'Akut' };
const RISKS = { low: 'Lav', medium: 'Mellem', high: 'Høj' };
// Lukkekoder pr. sagstype. Listen kan rettes under Indstillinger → Lukkekoder. Koden gemmes som tekst på sagen,
// så gamle sager beholder deres kode, selv om listen ændres.
const CLOSE_CODES = {
  incident: ['Løst – fejl rettet', 'Løst – konfiguration ændret', 'Løst – udstyr udskiftet', 'Løst – vejledning givet', 'Løst af sig selv', 'Kunden løste selv', 'Dublet', 'Kan ikke genskabes', 'Uden for aftalen', 'Intet svar fra kunden'],
  change: ['Gennemført som planlagt', 'Gennemført med afvigelser', 'Rullet tilbage', 'Afvist', 'Annulleret'],
  project: ['Leveret', 'Leveret med afvigelser', 'Annulleret'],
  problem: ['Årsag fundet og fjernet', 'Workaround gjort permanent', 'Leverandørfejl', 'Kan ikke genskabes', 'Accepteret risiko'],
};
// Koder, systemet selv sætter, når en sag lukkes automatisk
const AUTO_CLOSE = { pme: 'Planlagt vedligehold (PME)', recovered: 'Løst af sig selv', problem: 'Løst via problemsag', merged: 'Samlet i anden sag' };
const parseCodes = (v) => [...new Set(String(v || '').split(/\r?\n/).map((x) => x.trim().slice(0, 100)).filter(Boolean))];
const closeCodes = (k) => { const own = parseCodes(getSettings()['close_codes_' + k]); return own.length ? own : CLOSE_CODES[k] || []; };
const statusPill = (s) => (CLOSED.has(s) ? (['failed', 'rejected'].includes(s) ? 'bad' : s === 'cancelled' ? '' : 'ok') : s === 'awaiting_approval' || s === 'waiting' || s === 'on_hold' ? 'warn' : 'info');

const kindOf = (t) => (KINDS[t?.kind] ? t.kind : 'incident');
// Sagsnumre: formatet sættes pr. sagstype under Indstillinger, fx INC{yyyy}{nr} eller INC-{yy}{mm}-{nr:5}.
// {nr} er sagens nummer, {nr:5} med nuller foran, {yyyy}, {yy} og {mm} er oprettelsesåret og -måneden.
const defFormat = (k) => `${KINDS[k].prefix}-{nr}`;
const formatOf = (k) => { const f = getSettings()['caseno_' + k]; return f && /\{nr(:\d)?\}/.test(f) ? f : defFormat(k); };
function renderRef(fmt, id, created) {
  const c = String(created || ''), d = c ? new Date(c.includes('T') ? c : c.replace(' ', 'T') + 'Z') : new Date();
  const dk = new Date((Number.isNaN(d.getTime()) ? new Date() : d).toLocaleString('en-US', { timeZone: process.env.TZ || 'Europe/Copenhagen' }));
  const yyyy = String(dk.getFullYear()), mm = String(dk.getMonth() + 1).padStart(2, '0');
  return fmt.replace(/\{yyyy\}/g, yyyy).replace(/\{yy\}/g, yyyy.slice(2)).replace(/\{mm\}/g, mm).replace(/\{nr(?::(\d))?\}/g, (m, w) => String(id).padStart(Number(w) || 0, '0'));
}
const ref = (t) => renderRef(formatOf(kindOf(t)), t.id, t.created_at);
// Find sagen ud fra et sagsnummer i et vilkårligt format (det aktuelle eller det gamle PREFIX-123)
function parseRef(str) {
  const s = String(str || '').trim();
  const reOf = (fmt) => new RegExp('^' + fmt.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{yyyy\}/g, '\\d{4}').replace(/\{yy\}|\{mm\}/g, '\\d{2}').replace(/\{nr(?::\d)?\}/g, '(\\d+)') + '$', 'i');
  for (const k of Object.keys(KINDS)) for (const f of [formatOf(k), defFormat(k)]) {
    let m = null; try { m = reOf(f).exec(s); } catch (e) { /* ugyldigt format */ } if (!m) continue;
    const t = db.prepare('SELECT id, kind, created_at FROM tickets WHERE id=?').get(Number(m[1]));
    if (t && kindOf(t) === k && (f === defFormat(k) || ref(t).toLowerCase() === s.toLowerCase())) return t.id;
  }
  return null;
}
const statusLabel = (t) => STATUS[kindOf(t)][t.status] || Object.values(STATUS).find((m) => m[t.status])?.[t.status] || t.status;
const isClosed = (t) => CLOSED.has(t.status);
const closedSql = `(${[...CLOSED].map((s) => `'${s}'`).join(',')})`;

// --- Projekt ---
function projectStats(t) {
  const tasks = db.prepare('SELECT COUNT(*) n, SUM(done) d FROM project_tasks WHERE ticket_id=?').get(t.id);
  const minutes = db.prepare('SELECT COALESCE(SUM(minutes),0) m FROM time_entries WHERE ticket_id=?').get(t.id).m;
  return { tasks: tasks.n, done: tasks.d || 0, pct: tasks.n ? Math.round((tasks.d || 0) / tasks.n * 100) : 0, hours: minutes / 60, overBudget: t.budget_hours ? minutes / 60 > t.budget_hours : false };
}

// --- Planlagt vedligehold ---
// Tidspunkter gemmes som ISO (UTC) ligesom målingerne. Input fra <input type=datetime-local> er dansk tid.
function toIso(local) {
  if (!local) return null;
  const d = new Date(local); // serveren kører med TZ=Europe/Copenhagen
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
function toLocal(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
const covers = (m, deviceId) => !m.device_ids || m.device_ids.includes(`,${deviceId},`);

function activeMaintenance(customerId, deviceId, at = new Date().toISOString()) {
  return db.prepare('SELECT * FROM maintenance WHERE customer_id=? AND starts_at<=? AND ends_at>=?').all(customerId, at, at).find((m) => covers(m, deviceId)) || null;
}
// Marker målinger og alarmer i vinduet, så de ikke tæller (også bagudrettet, hvis vinduet oprettes bagefter)
function applyMaintenance(m) {
  const devs = db.prepare('SELECT id FROM devices WHERE customer_id=?').all(m.customer_id).filter((d) => covers(m, d.id)).map((d) => d.id);
  if (!devs.length) return;
  const q = devs.map(() => '?').join(',');
  db.prepare(`UPDATE device_samples SET maint=1 WHERE device_id IN (${q}) AND ts>=? AND ts<=?`).run(...devs, m.starts_at, m.ends_at);
  const a1 = m.starts_at.replace('T', ' ').slice(0, 19), a2 = m.ends_at.replace('T', ' ').slice(0, 19);
  db.prepare(`UPDATE alerts SET maint=1, resolved_at=COALESCE(resolved_at, datetime('now')) WHERE device_id IN (${q}) AND created_at>=? AND created_at<=?`).run(...devs, a1, a2);
}
// Når et vindue slettes eller ændres: nulstil og læg de resterende vinduer på igen
function rebuildMaintenance(customerId) {
  db.prepare('UPDATE device_samples SET maint=0 WHERE device_id IN (SELECT id FROM devices WHERE customer_id=?)').run(customerId);
  for (const m of db.prepare('SELECT * FROM maintenance WHERE customer_id=?').all(customerId)) applyMaintenance(m);
}
function saveMaintenance({ id, customerId, ticketId, title, startsLocal, endsLocal, deviceIds, userId }) {
  const s = toIso(startsLocal), e = toIso(endsLocal);
  if (!s || !e || e <= s) throw new Error('Angiv et gyldigt start- og sluttidspunkt (slut efter start).');
  const ids = (Array.isArray(deviceIds) ? deviceIds : deviceIds ? [deviceIds] : []).map(Number).filter(Boolean);
  const dev = ids.length ? `,${ids.join(',')},` : null;
  if (id) db.prepare('UPDATE maintenance SET title=?, starts_at=?, ends_at=?, device_ids=? WHERE id=?').run(title, s, e, dev, id);
  else id = db.prepare('INSERT INTO maintenance(customer_id,ticket_id,title,starts_at,ends_at,device_ids,created_by) VALUES (?,?,?,?,?,?,?)').run(customerId, ticketId || null, title, s, e, dev, userId).lastInsertRowid;
  rebuildMaintenance(customerId);
  try { require('./alarms').sweep(); } catch (e) { console.error('PME-alarm:', e.message); }
  return id;
}
function deleteMaintenance(id) {
  const m = db.prepare('SELECT * FROM maintenance WHERE id=?').get(id);
  if (!m) return null;
  db.prepare('DELETE FROM maintenance WHERE id=?').run(id);
  rebuildMaintenance(m.customer_id);
  return m;
}
function endMaintenance(id) {
  const m = db.prepare('SELECT * FROM maintenance WHERE id=?').get(id);
  if (!m) return null;
  const now = new Date().toISOString();
  if (m.ends_at > now) db.prepare('UPDATE maintenance SET ends_at=? WHERE id=?').run(now < m.starts_at ? m.starts_at : now, id);
  rebuildMaintenance(m.customer_id);
  return m;
}
// Alle enheder i PME lige nu, på tværs af kunder
function devicesInMaintenance() {
  const now = new Date().toISOString();
  const wins = db.prepare('SELECT m.*, c.name cname FROM maintenance m JOIN customers c ON c.id=m.customer_id WHERE m.starts_at<=? AND m.ends_at>=? ORDER BY m.ends_at').all(now, now);
  const out = [];
  for (const m of wins) {
    const devs = db.prepare('SELECT * FROM devices WHERE customer_id=? ORDER BY name').all(m.customer_id).filter((d) => covers(m, d.id));
    out.push({ ...m, devices: devs });
  }
  return out;
}
function maintState(m) {
  const now = new Date().toISOString();
  return now < m.starts_at ? ['info', 'planlagt'] : now > m.ends_at ? ['', 'afsluttet'] : ['warn', 'i gang'];
}

module.exports = { CLOSE_CODES, AUTO_CLOSE, parseCodes, closeCodes, parseRef, renderRef, formatOf, defFormat, KINDS, STATUS, FIRST, CLOSED, CHANGE_TYPES, RISKS, kindOf, ref, statusLabel, statusPill, isClosed, closedSql, projectStats,
  toIso, toLocal, covers, activeMaintenance, applyMaintenance, saveMaintenance, deleteMaintenance, endMaintenance, devicesInMaintenance, maintState };
