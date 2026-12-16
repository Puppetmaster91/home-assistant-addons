// Roller og AD/LDAP: kræver rettigheden "roles"
const router = require('express').Router();
const { db, audit } = require('../db');
const { requirePerm, flash } = require('../auth');
const RB = require('../rbac');
const C = require('../config');
const LDAP = require('../ldap');

const R = requirePerm('roles');
const pick = (v, allowed) => [].concat(v || []).map(String).filter((x) => allowed.includes(x)).join(',');

router.get('/roles', R, (req, res) => {
  const roles = RB.all().map((r) => ({ ...r, users: db.prepare("SELECT u.id, u.name, u.initials, ur.source FROM user_roles ur JOIN users u ON u.id=ur.user_id WHERE ur.role_id=? AND u.deleted_at IS NULL ORDER BY u.name").all(r.id) }));
  const without = db.prepare("SELECT id, name, initials FROM users WHERE role!='customer' AND deleted_at IS NULL AND id NOT IN (SELECT user_id FROM user_roles) ORDER BY name").all();
  const edit = req.query.edit === 'new' ? { id: 0, name: '', description: '', areas: '', perms: '', ldap_group: '' } : roles.find((r) => String(r.id) === req.query.edit) || null;
  res.render('roles', { title: 'Roller og AD', roles, without, edit, C, LDAP, openLdap: req.query.ldap === '1' });
});

function save(req, res, r) {
  const b = req.body, name = String(b.name || '').trim().slice(0, 60);
  if (!name) { flash(req, 'error', 'Giv rollen et navn.'); return res.redirect('/roles?edit=' + (r?.id || 'new')); }
  if (db.prepare('SELECT 1 FROM roles WHERE lower(name)=lower(?) AND id!=?').get(name, r?.id || 0)) { flash(req, 'error', 'Der findes allerede en rolle med det navn.'); return res.redirect('/roles?edit=' + (r?.id || 'new')); }
  // Administrator-rollen har altid alt, så man ikke kan låse sig selv ude
  const areas = r?.key === 'admin' ? r.areas : pick(b.areas, Object.keys(RB.AREAS));
  const perms = r?.key === 'admin' ? r.perms : pick(b.perms, Object.keys(RB.PERMS));
  const group = String(b.ldap_group || '').trim().slice(0, 500) || null;
  let id = r?.id;
  if (r) db.prepare('UPDATE roles SET name=?, description=?, areas=?, perms=?, ldap_group=? WHERE id=?').run(name, String(b.description || '').slice(0, 200) || null, areas, perms, group, r.id);
  else id = db.prepare('INSERT INTO roles(name,description,areas,perms,ldap_group) VALUES (?,?,?,?,?)').run(name, String(b.description || '').slice(0, 200) || null, areas, perms, group).lastInsertRowid;
  if (!RB.usersWith({ perm: 'roles' }).length) {
    if (r) db.prepare('UPDATE roles SET areas=?, perms=? WHERE id=?').run(r.areas, r.perms, r.id);
    flash(req, 'error', 'Ændringen blev ikke gemt: så ville ingen aktiv bruger have rettigheden "Roller og LDAP".');
    return res.redirect('/roles?edit=' + id);
  }
  for (const u of db.prepare('SELECT user_id FROM user_roles WHERE role_id=?').all(id)) RB.syncPrimary(u.user_id);
  audit(req.user.id, r ? 'role.updated' : 'role.created', null, `${name}: ${RB.describe({ areas, perms })}${group ? ' · AD: ' + group : ''}`, req.ip);
  flash(req, 'ok', `Rollen ${name} er gemt.`);
  res.redirect('/roles');
}
router.post('/roles', R, (req, res) => save(req, res, null));
router.post('/roles/:id', R, (req, res) => {
  const r = db.prepare('SELECT * FROM roles WHERE id=?').get(req.params.id);
  if (!r) return res.redirect('/roles');
  save(req, res, r);
});
router.post('/roles/:id/delete', R, (req, res) => {
  const r = db.prepare('SELECT * FROM roles WHERE id=?').get(req.params.id);
  if (!r || r.builtin) { flash(req, 'error', 'Indbyggede roller kan ikke slettes, men du kan rette dem.'); return res.redirect('/roles'); }
  const users = db.prepare('SELECT user_id FROM user_roles WHERE role_id=?').all(r.id).map((x) => x.user_id);
  db.prepare('DELETE FROM user_roles WHERE role_id=?').run(r.id);
  if (!RB.usersWith({ perm: 'roles' }).length) {
    const ins = db.prepare('INSERT INTO user_roles(user_id,role_id) VALUES (?,?)'); users.forEach((u) => ins.run(u, r.id));
    flash(req, 'error', 'Rollen blev ikke slettet: så ville ingen aktiv bruger have rettigheden "Roller og LDAP".');
    return res.redirect('/roles');
  }
  db.prepare('DELETE FROM roles WHERE id=?').run(r.id);
  users.forEach((u) => RB.syncPrimary(u));
  audit(req.user.id, 'role.deleted', null, `${r.name} (${users.length} brugere)`, req.ip);
  flash(req, 'ok', `Rollen ${r.name} er slettet.`);
  res.redirect('/roles');
});

// ---------- AD / LDAP ----------
function saveLdap(req) {
  for (const [key, , type] of C.LDAP.fields) {
    const v = req.body[key];
    if (type === 'bool') C.set(key, v ? '1' : '0');
    else if (type === 'secret') { if (req.body[key + '_clear']) C.set(key, ''); else if (v) C.set(key, v.trim()); }
    else C.set(key, (v || '').trim());
  }
}
router.post('/roles/ldap', R, (req, res) => {
  saveLdap(req);
  audit(req.user.id, 'settings.integration', null, C.LDAP.name + (C.cfg('ldap_enabled') === '1' ? ' (slået til)' : ' (slået fra)'), req.ip);
  flash(req, 'ok', 'AD-opsætningen er gemt.' + (C.cfg('ldap_enabled') === '1' && !RB.all().some((r) => r.ldap_group) ? ' Husk at koble AD-grupper til roller, ellers kan ingen logge ind med AD.' : ''));
  res.redirect('/roles?ldap=1#ldap');
});
router.post('/roles/ldap/test', R, async (req, res) => {
  saveLdap(req);
  try {
    if (!C.cfg('ldap_url') || !C.cfg('ldap_base_dn')) throw new Error('Udfyld server og base DN.');
    flash(req, 'ok', await LDAP.test(String(req.body.test_user || '').trim()));
  } catch (e) { flash(req, 'error', 'Testen fejlede: ' + e.message); }
  res.redirect('/roles?ldap=1#ldap');
});

module.exports = router;
