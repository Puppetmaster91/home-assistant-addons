// Brugeradministration: ekstra felter, initialer, ansættelsesdokumenter og automatisk fratræden/sletning.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { db, audit, DATA_DIR } = require('./db');

// --- Skema (tilføjer kolonner til eksisterende databaser) ---
const cols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
const add = (name, def) => { if (!cols.includes(name)) db.exec(`ALTER TABLE users ADD COLUMN ${name} ${def}`); };
add('phone', 'TEXT'); add('title', 'TEXT'); add('initials', 'TEXT'); add('notes', 'TEXT');
add('start_date', 'TEXT'); add('end_date', 'TEXT'); add('ended_at', 'TEXT'); add('deleted_at', 'TEXT');
add('cust_role', "TEXT DEFAULT 'user'"); add('failed_logins', 'INTEGER NOT NULL DEFAULT 0'); add('locked', 'INTEGER NOT NULL DEFAULT 0');
add('must_change', 'INTEGER NOT NULL DEFAULT 0'); add('pw_set_at', 'TEXT'); add('last_login', 'TEXT'); add('last_ip', 'TEXT');
add('case_mail', 'TEXT'); // kundelogins: mails om sager (off | own | all, NULL = standard, se src/mail.js)
add('updated_at', 'TEXT'); add('lang', 'TEXT'); add('employee_no', 'TEXT'); add('session_version', 'INTEGER NOT NULL DEFAULT 1');
const acols = db.prepare('PRAGMA table_info(audit_log)').all().map((c) => c.name);
if (!acols.includes('target_user_id')) db.exec('ALTER TABLE audit_log ADD COLUMN target_user_id INTEGER');
db.exec(`
CREATE TABLE IF NOT EXISTS initials_registry (
  ini TEXT NOT NULL, user_id INTEGER, name TEXT, from_date TEXT, to_date TEXT
);
CREATE INDEX IF NOT EXISTS idx_ini ON initials_registry(ini);
CREATE TABLE IF NOT EXISTS user_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL, category TEXT, original_name TEXT NOT NULL, stored_name TEXT NOT NULL,
  mime TEXT, size INTEGER, visible INTEGER NOT NULL DEFAULT 1,
  uploaded_by INTEGER, created_at TEXT DEFAULT (datetime('now'))
);
`);

const USER_DOCS = path.join(DATA_DIR, 'user-docs');
fs.mkdirSync(USER_DOCS, { recursive: true });

const CROLES = { admin: 'Kunde-admin', user: 'Bruger' };
const DOCCATS = ['Ansættelseskontrakt', 'Tillæg til kontrakt', 'Lønaftale', 'Personalehåndbog', 'Kursusbevis', 'Opsigelse', 'Andet'];
const PERMS = {
  director: ['Alle kunder og netværk, altid', 'Medarbejdere og kundelogins', 'Fakturering og integrationer', 'Aktivitetslog og indstillinger'],
  sales: ['Kunder (læse og oprette)', 'Tilbud og henvendelser', 'Ingen adgang til netværk'],
  support: ['Kunder (læse)', 'Statistik for eget team, hvis man er leder', 'Sager (incident, change, projekt)', 'Netværk kun i tidsbegrænset vindue med åben sag', 'Kundelogins (oprette, nulstille, låse op)'],
  hr: ['Medarbejdere (ikke direktører): stamdata, dokumenter, afdeling og normtid', 'Afdelinger, organisationsdiagram og anmodninger', 'Alle ugesedler, fravær og vagtplaner', 'Ingen adgang til kunder, sager eller netværk'],
  customer: ['Eget netværk (status og oppetid)', 'Egne sager og rapporter', 'Tilbud, klippekort og fakturaer', 'Dokumentation og garanti', 'AI-support'],
};
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: process.env.TZ || 'Europe/Copenhagen' });
const addYears = (s, n) => { const [y, m, d] = s.split('-').map(Number); return `${y + n}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`; };
const deleteDate = (u) => (u.end_date ? addYears(u.end_date, 2) : null);
const daysTo = (s) => Math.round((new Date(s + 'T00:00:00Z') - new Date(today() + 'T00:00:00Z')) / 864e5);
const isStaff = (u) => u && u.role !== 'customer';

function status(u) {
  if (isStaff(u) && u.end_date && u.end_date <= today()) return 'ended';
  if (!u.active) return 'disabled';
  if (u.locked) return 'locked';
  if (u.start_date && u.start_date > today()) return 'future';
  return 'active';
}
const STATUS = { active: ['ok', 'Aktiv'], future: ['warn', 'Starter senere'], disabled: ['', 'Deaktiveret'], locked: ['bad', 'Låst'], ended: ['bad', 'Fratrådt'] };
// Må brugeren logge ind? (fratrådte, deaktiverede, låste og fremtidige kan ikke)
const canLogin = (u) => u && !u.deleted_at && status(u) === 'active';

// --- Initialer: 4 tegn, unikke blandt alle der nogensinde har haft dem ---
const iniClean = (s) => String(s || '').normalize('NFC').toUpperCase().replace(/[^\p{L}]/gu, '');
const iniTaken = (ini, uid) => db.prepare('SELECT * FROM initials_registry WHERE ini=? AND (user_id IS NULL OR user_id != ?)').get(ini, uid || -1);
function iniSuggest(name, uid) {
  const p = String(name || '').split(/\s+/).map(iniClean).filter(Boolean);
  if (!p.length) return '';
  const f = p[0], l = p.length > 1 ? p[p.length - 1] : '', m = p.slice(1, -1);
  const c = l ? [f.slice(0, 2) + l.slice(0, 2), f[0] + l.slice(0, 3), f.slice(0, 3) + l[0], ...(m.length ? [f[0] + m[0][0] + l.slice(0, 2), f.slice(0, 2) + m[0][0] + l[0]] : []), f[0] + l[0] + l.slice(2, 4), f.slice(0, 2) + l[0] + l[l.length - 1], f[0] + f[f.length - 1] + l.slice(0, 2)] : [f.slice(0, 4)];
  const ok = c.map((x) => x.padEnd(4, 'X').slice(0, 4)).find((x) => !iniTaken(x, uid));
  if (ok) return ok;
  for (let i = 1; i < 10; i++) { const x = (f.slice(0, 2) + (l || f)[0]).padEnd(3, 'X') + i; if (!iniTaken(x, uid)) return x; }
  return '';
}
function iniCheck(ini, uid) {
  if (!ini) return { ok: true, text: '' };
  if (!/^\p{L}{2,5}$/u.test(ini)) return { ok: false, text: 'Brug 2–5 bogstaver.' };
  const t = iniTaken(ini, uid);
  if (!t) return { ok: true, text: `${ini} er ledig og har ikke været brugt før.` };
  const u = t.user_id && db.prepare('SELECT name, deleted_at FROM users WHERE id=?').get(t.user_id);
  if (u && !u.deleted_at) return { ok: false, text: `${ini} bruges af ${u.name}.` };
  return { ok: false, text: `${ini} har været brugt før (${t.name || 'slettet medarbejder'}, ${t.from_date || '?'} til ${t.to_date || '?'}). Vælg andre initialer.` };
}
function iniClaim(u, ini) {
  if (u.initials && u.initials !== ini) db.prepare('UPDATE initials_registry SET to_date=? WHERE ini=? AND user_id=? AND to_date IS NULL').run(today(), u.initials, u.id);
  if (!db.prepare('SELECT 1 FROM initials_registry WHERE ini=? AND user_id=?').get(ini, u.id))
    db.prepare('INSERT INTO initials_registry(ini,user_id,name,from_date) VALUES (?,?,?,?)').run(ini, u.id, u.name, u.start_date || today());
  db.prepare('UPDATE users SET initials=? WHERE id=?').run(ini, u.id);
}

// Eksisterende medarbejdere uden initialer får dem
for (const u of db.prepare("SELECT * FROM users WHERE role!='customer' AND (initials IS NULL OR initials='') AND deleted_at IS NULL").all()) {
  const ini = iniSuggest(u.name, u.id); if (ini) iniClaim(u, ini);
}

function log(actorId, target, action, details, ip) {
  db.prepare('INSERT INTO audit_log(user_id,customer_id,action,details,ip,target_user_id) VALUES (?,?,?,?,?,?)')
    .run(actorId || null, target?.customer_id || null, action, details || null, ip || null, target?.id || null);
}

// Skal brugeren have to-faktor? (indstillingen require_2fa: 0, 1 = medarbejdere, all = alle)
const must2fa = (u, s) => !!u && (s.require_2fa === 'all' || (s.require_2fa === '1' && u.role !== 'customer'));

// Lukker sessioner, netværksvinduer og frigiver sager
function cutAccess(u) {
  db.prepare('UPDATE users SET session_version=session_version+1 WHERE id=?').run(u.id);
  db.prepare("UPDATE access_grants SET status='revoked', revoked_at=datetime('now') WHERE support_user_id=? AND status='active'").run(u.id);
  db.prepare("UPDATE tickets SET assigned_to=NULL WHERE assigned_to=? AND status NOT IN ('resolved','completed','failed','rejected','cancelled','done')").run(u.id);
}

// Sletning: dokumenter fjernes fra disken, personoplysninger fjernes. Rækken bliver stående
// (anonymiseret), så sager, tidsregistrering og log stadig hænger sammen.
function purge(u, actorId, auto, ip) {
  for (const d of db.prepare('SELECT * FROM user_documents WHERE user_id=?').all(u.id)) fs.rm(path.join(USER_DOCS, d.stored_name), { force: true }, () => {});
  const n = db.prepare('DELETE FROM user_documents WHERE user_id=?').run(u.id).changes;
  cutAccess(u);
  db.prepare('UPDATE initials_registry SET name=NULL, to_date=COALESCE(to_date, ?) WHERE user_id=?').run(today(), u.id);
  const label = isStaff(u) ? `${u.initials || ''} (slettet)` : 'Slettet kundelogin';
  db.prepare(`UPDATE users SET name=?, email=?, phone=NULL, title=NULL, notes=NULL, password_hash=?, totp_secret=NULL, totp_enabled=0,
    active=0, last_ip=NULL, deleted_at=datetime('now') WHERE id=?`).run(label, `slettet-${u.id}@invalid`, bcrypt.hashSync(crypto.randomBytes(24).toString('hex'), 4), u.id);
  log(auto ? null : actorId, u, auto ? 'user.purged_auto' : 'user.deleted', isStaff(u) ? `${u.initials} og ${n} dokumenter${auto ? ', 2 år efter fratræden' : ''}` : `kundelogin (${n} dokumenter)`, ip);
}

// Kører hvert minut: lukker adgang på fratrædelsesdatoen og sletter 2 år efter
function lifecycle() {
  const t = today();
  for (const u of db.prepare("SELECT * FROM users WHERE role!='customer' AND deleted_at IS NULL AND end_date IS NOT NULL AND end_date <= ?").all(t)) {
    if (!u.ended_at) {
      cutAccess(u);
      db.prepare("UPDATE users SET ended_at=datetime('now') WHERE id=?").run(u.id);
      db.prepare('UPDATE initials_registry SET to_date=? WHERE user_id=? AND ini=? AND to_date IS NULL').run(u.end_date, u.id, u.initials);
      log(null, u, 'user.ended', `${u.name} fratrådt ${u.end_date}. Login og adgange lukket.`);
    }
    if (deleteDate(u) <= t) purge(u, null, true);
  }
}

module.exports = { CROLES, DOCCATS, PERMS, STATUS, USER_DOCS, status, canLogin, isStaff, today, deleteDate, daysTo, iniClean, iniSuggest, iniCheck, iniClaim, log, must2fa, cutAccess, purge, lifecycle };
