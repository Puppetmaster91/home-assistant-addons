// Roller og rettigheder (RBAC).
// En rolle er et sæt områder (hvad man arbejder med) og rettigheder (følsomme handlinger).
// En bruger kan have flere roller. Titel og afdeling har intet med adgang at gøre.
const { db } = require('./db');

// Områder: giver adgang til sider og data
const AREAS = {
  director: ['Ledelse', 'Alle kunder, sager, alarmer, medarbejdere og statistik'],
  support: ['Support', 'Kunder, sager, alarmer, UniFi-sites og kundelogins. Netværk kun i tidsvindue.'],
  sales: ['Salg', 'Kunder, tilbud, henvendelser og webshop'],
  hr: ['HR', 'Medarbejdere, afdelinger, fravær, ugesedler, vagter og fridage. Ingen kunder.'],
};
// Rettigheder: følsomme handlinger, som ikke følger med et område
const PERMS = {
  settings: ['Indstillinger og integrationer', 'Firma, moms, pakker, SLA, UniFi, e-mail, AI, webshop og fridage'],
  billing: ['Fakturering', 'Fakturakladder og eksport til Dinero eller Numina'],
  'quotes.approve': ['Godkende tilbud', 'Godkende tilbud med lavere avance end sælgernes grænse og rette grænsen. Ledelse har den altid.'],
  audit: ['Aktivitetslog', 'Se hvem der har gjort hvad'],
  roles: ['Roller og LDAP', 'Oprette og rette roller, tildele alle roller og opsætte AD/LDAP'],
  'users.admin': ['Slette brugere', 'Slette medarbejdere og kundelogins permanent og GDPR-eksport'],
  'network.always': ['Altid netværksadgang', 'Adgang til kunders netværk uden tidsvindue'],
  'time.delete': ['Slette tid', 'Slette tidsregistreringer og materialer'],
  payroll: ['Løn', 'Se og rette løn og markere udbetalinger'],
  vault: ['Adgangskoder', 'Se, kopiere og rette kunders adgangskoder i den krypterede boks'],
  templates: ['Svarbibliotek', 'Oprette, rette og slette faste svar og løsningstekster til sager'],
  website: ['Hjemmeside', 'Rette den offentlige hjemmeside: sider, menu, tekster og billeder'],
};
const AREA_ORDER = ['director', 'hr', 'support', 'sales'];

db.exec(`
CREATE TABLE IF NOT EXISTS roles (
  id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT UNIQUE, name TEXT NOT NULL, description TEXT,
  areas TEXT NOT NULL DEFAULT '', perms TEXT NOT NULL DEFAULT '', ldap_group TEXT, builtin INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS user_roles (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  source TEXT NOT NULL DEFAULT 'manual', PRIMARY KEY (user_id, role_id)
);
`);
if (!db.prepare('SELECT 1 FROM roles LIMIT 1').get()) {
  const ins = db.prepare('INSERT INTO roles(key,name,description,areas,perms,builtin) VALUES (?,?,?,?,?,1)');
  ins.run('admin', 'Administrator', 'Fuld adgang til hele systemet', 'director', Object.keys(PERMS).join(','));
  ins.run('direktor', 'Direktør', 'Ledelse uden systemadministration', 'director', 'billing,network.always,time.delete,payroll');
  ins.run('support', 'Supporter', 'Sager, alarmer og kunder', 'support', '');
  ins.run('sales', 'Sælger', 'Tilbud, henvendelser og webshop', 'sales', '');
  ins.run('hr', 'HR', 'Medarbejdere og personale', 'hr', 'payroll');
}
db.prepare("UPDATE roles SET perms=?, areas='director' WHERE key='admin'").run(Object.keys(PERMS).join(','));
const roleByKey = (k) => db.prepare('SELECT * FROM roles WHERE key=?').get(k);
// Eksisterende brugere: direktører bliver administratorer (de beholder deres adgang), resten får rollen med samme navn
for (const u of db.prepare("SELECT id, role FROM users WHERE role!='customer' AND deleted_at IS NULL AND id NOT IN (SELECT user_id FROM user_roles)").all()) {
  const r = roleByKey({ director: 'admin', support: 'support', sales: 'sales', hr: 'hr' }[u.role]);
  if (r) db.prepare('INSERT OR IGNORE INTO user_roles(user_id,role_id) VALUES (?,?)').run(u.id, r.id);
}

const csv = (s) => String(s || '').split(',').map((x) => x.trim()).filter(Boolean);
function rolesOf(uid) {
  return db.prepare('SELECT r.*, ur.source FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=? ORDER BY r.builtin DESC, r.name').all(uid);
}
function resolve(u) {
  if (!u) return { areas: new Set(), perms: new Set(), roles: [] };
  if (u.role === 'customer') return { areas: new Set(['customer']), perms: new Set(), roles: [] };
  const roles = rolesOf(u.id);
  const areas = new Set(['staff', ...roles.flatMap((r) => csv(r.areas))]);
  // Administrator har altid alle rettigheder, også nye, der kommer til ved en opdatering
  const perms = new Set(roles.flatMap((r) => (r.key === 'admin' ? Object.keys(PERMS) : csv(r.perms))));
  return { areas, perms, roles };
}
const primary = (areas) => AREA_ORDER.find((a) => areas.has(a)) || 'staff';
// users.role holdes opdateret med det "højeste" område, så lister og gamle forespørgsler virker
function syncPrimary(uid) {
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(uid);
  if (!u || u.role === 'customer') return;
  const p = primary(resolve(u).areas);
  if (p !== u.role) db.prepare('UPDATE users SET role=? WHERE id=?').run(p, uid);
}
// Må "me" give eller fjerne rollen? Med rettigheden "roles" alle; ellers kun roller uden rettigheder, man ikke selv har
function canGrant(me, role) {
  if (me.perms?.has('roles')) return true;
  if (role.key === 'admin') return false;
  // Ingen rettigheder ud over ens egne. Ledelse kan kun gives af ledelse; øvrige områder kan ledelse og HR give.
  return csv(role.perms).every((p) => me.perms?.has(p)) && csv(role.areas).every((a) => me.areas?.has(a) || (a !== 'director' && (me.areas?.has('director') || me.areas?.has('hr'))));
}
function setRoles(uid, roleIds, me, source = 'manual') {
  const all = db.prepare('SELECT * FROM roles').all(), want = new Set(roleIds.map(Number));
  const cur = db.prepare("SELECT role_id, source FROM user_roles WHERE user_id=?").all(uid);
  const changes = [];
  for (const r of all) {
    const has = cur.find((x) => x.role_id === r.id);
    if (me && !canGrant(me, r)) continue; // rører ikke roller, man ikke må give
    if (want.has(r.id) && !has) { db.prepare('INSERT INTO user_roles(user_id,role_id,source) VALUES (?,?,?)').run(uid, r.id, source); changes.push('+' + r.name); }
    if (!want.has(r.id) && has && (source === 'manual' || has.source === source)) { db.prepare('DELETE FROM user_roles WHERE user_id=? AND role_id=?').run(uid, r.id); changes.push('−' + r.name); }
  }
  syncPrimary(uid);
  return changes;
}
// Brugere med et bestemt område eller en rettighed (til mails og lister)
function usersWith({ area, perm }) {
  return db.prepare("SELECT * FROM users WHERE role!='customer' AND active=1 AND deleted_at IS NULL").all()
    .filter((u) => { const r = resolve(u); return (!area || r.areas.has(area)) && (!perm || r.perms.has(perm)); });
}
const roleLabel = (u) => (u.role === 'customer' ? 'Kunde' : rolesOf(u.id).map((r) => r.name).join(', ') || 'Medarbejder uden rolle');

module.exports = { AREAS, PERMS, AREA_ORDER, csv, rolesOf, resolve, primary, syncPrimary, canGrant, setRoles, usersWith, roleByKey, roleLabel };
module.exports.all = () => db.prepare('SELECT * FROM roles ORDER BY builtin DESC, name').all();
// Kort tekst til lister: "Ledelse · Fakturering, Løn"
module.exports.describe = (r) => [csv(r.areas).map((a) => AREAS[a]?.[0] || a).join(', ') || 'Ingen områder', csv(r.perms).map((p) => PERMS[p]?.[0] || p).join(', ')].filter(Boolean).join(' · ');
