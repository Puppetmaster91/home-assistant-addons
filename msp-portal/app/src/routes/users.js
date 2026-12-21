// Medarbejdere, kundelogins, brugerprofiler og ansættelsesdokumenter
const AL = require('../auditlog');
const router = require('express').Router();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const { db } = require('../db');
const U = require('../users');
const H = require('../hr');
const RB = require('../rbac');
const { requireRole, requirePerm, is, requireLogin, flash } = require('../auth');

const upload = multer({
  storage: multer.diskStorage({
    destination: U.USER_DOCS,
    filename: (req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex') + path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '')),
  }),
  limits: { fileSize: Number(process.env.MAX_UPLOAD_MB || 50) * 1024 * 1024 },
});
// Multer gemmer originalnavnet som latin1; lav det om til UTF-8, så æøå bevares
const fixName = (n) => Buffer.from(n, 'latin1').toString('utf8');

const genPassword = () => { const a = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!#%&*+-?'; return Array.from(crypto.randomBytes(16), (x) => a[x % a.length]).join(''); };
const customers = () => db.prepare('SELECT id,name FROM customers ORDER BY name').all();
const getUser = (id) => db.prepare('SELECT u.*, c.name cname FROM users u LEFT JOIN customers c ON c.id=u.customer_id WHERE u.id=? AND u.deleted_at IS NULL').get(id);
const decorate = (u) => ({ ...u, st: U.status(u), del: U.deleteDate(u) });

// Hvem må se/ændre hvilken bruger
// Man kan ikke styre en medarbejder, der har flere rettigheder end en selv (medmindre man må styre roller)
const within = (me, u) => me.perms?.has('roles') || [...RB.resolve(u).perms].every((p) => me.perms?.has(p));
function canManage(me, u) {
  if (!u) return false;
  if (u.id === me.id) return true;
  if (is(me, 'director')) return u.role === 'customer' || within(me, u);
  if (is(me, 'hr')) return U.isStaff(u) && !RB.resolve(u).areas.has('director') && within(me, u);
  return is(me, 'support') && u.role === 'customer';
}
function loadTarget(req, res, next) {
  const u = getUser(req.params.id);
  if (!canManage(req.user, u)) return res.status(404).render('error', { title: 'Ikke fundet', message: 'Brugeren findes ikke, eller du har ikke adgang.' });
  req.target = u; next();
}
// Roller, som "me" må give eller fjerne
const grantable = (me) => RB.all().filter((r) => RB.canGrant(me, r));
const pickRoles = (b) => [].concat(b.roles || []).map(Number).filter(Boolean);
// Afdeling, leder og normtid (sættes af direktøren og HR)
function saveHrFields(id, b, me) {
  const c = H.ctx(), before = db.prepare('SELECT department_id, reports_to, weekly_hours, work_days, vacation_days, extra_days FROM users WHERE id=?').get(id);
  const dept = c.dById.has(Number(b.department_id)) ? Number(b.department_id) : null;
  let rep = Number(b.reports_to) || null;
  if (rep === id || (rep && !c.byId.has(rep))) rep = null;
  if (rep && c.below(id).includes(rep)) rep = null; // ingen cirkler
  const hrs = Math.min(60, Math.max(0, Number(String(b.weekly_hours ?? before.weekly_hours).replace(',', '.')) || 0));
  const days = [].concat(b.work_days || []).map(String).filter((x) => /^[0-6]$/.test(x)).sort().join('') || (b.work_days_sent ? '' : before.work_days);
  const vac = Math.min(60, Math.max(0, Number(String(b.vacation_days ?? before.vacation_days).replace(',', '.')) || 0));
  const xd = Math.min(30, Math.max(0, Number(String(b.extra_days ?? before.extra_days).replace(',', '.')) || 0));
  db.prepare('UPDATE users SET department_id=?, reports_to=?, weekly_hours=?, work_days=?, vacation_days=?, extra_days=? WHERE id=?').run(dept, rep, hrs, days || '12345', vac, xd, id);
  const ch = [];
  const money = (v) => { const t = String(v ?? '').replace(/\s|kr\.?/g, ''); const n = Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t); return String(v ?? '').trim() === '' || !(n >= 0) ? null : Math.round(n * 100) / 100; };
  if (('monthly_salary' in b || 'hourly_wage' in b) && me?.perms?.has('payroll')) {
    const ms = money(b.monthly_salary), hw = money(b.hourly_wage);
    const old = db.prepare('SELECT monthly_salary, hourly_wage FROM users WHERE id=?').get(id);
    db.prepare('UPDATE users SET monthly_salary=?, hourly_wage=? WHERE id=?').run(ms, hw, id);
    if ('employee_no' in b) db.prepare('UPDATE users SET employee_no=? WHERE id=?').run(String(b.employee_no || '').trim().slice(0, 20) || null, id);
    if (ms !== old.monthly_salary || hw !== old.hourly_wage) ch.push('løn ændret');
  }
  if (dept !== before.department_id) ch.push('afdeling ' + (c.dById.get(dept)?.name || 'ingen'));
  if (rep !== before.reports_to) ch.push('refererer til ' + (c.byId.get(rep)?.name || 'automatisk'));
  if (hrs !== before.weekly_hours) ch.push(`${hrs} t/uge`);
  if (vac !== before.vacation_days) ch.push(`${vac} feriedage`);
  if (xd !== before.extra_days) ch.push(`${xd} feriefridage`);
  return ch.join(', ');
}
const back = (u, tab) => `/users/${u.id}${tab ? '?tab=' + tab : ''}`;

// ---------- Lister ----------
router.get('/staff', requireRole('director', 'hr'), (req, res) => {
  const f = { q: req.query.q || '', role: req.query.role || '', st: req.query.st ?? 'current' };
  const all = db.prepare("SELECT * FROM users WHERE role!='customer' AND deleted_at IS NULL ORDER BY name").all().map(decorate);
  const q = f.q.toLowerCase();
  const rows = all.filter((u) => (!q || [u.name, u.email, u.phone, u.initials, u.title].join(' ').toLowerCase().includes(q))
    && (!f.role || (f.role.startsWith('r') ? RB.rolesOf(u.id).some((r) => 'r' + r.id === f.role) : RB.resolve(u).areas.has(f.role)))
    && (!f.st || (f.st === 'current' ? u.st !== 'ended' : f.st === 'no2fa' ? !u.totp_enabled : u.st === f.st)));
  const t = U.today();
  const stats = {
    active: all.filter((u) => u.st === 'active').length,
    no2fa: all.filter((u) => u.st === 'active' && !u.totp_enabled).length,
    leaving: all.filter((u) => u.end_date && u.end_date > t && U.daysTo(u.end_date) <= 30).length,
    purging: all.filter((u) => u.del && U.daysTo(u.del) <= 90).length,
  };
  const c = H.ctx();
  for (const u of rows) { u.dept = c.dById.get(u.department_id)?.name || null; u.mgr = c.byId.get(c.managerOf(u.id))?.name || null; }
  for (const u of rows) u.rlabel = RB.roleLabel(u);
  res.render('staff', { title: 'Medarbejdere', roleList: RB.all(), rows, total: all.length, f, stats, U });
});

router.get('/logins', requireRole('director', 'support'), (req, res) => {
  const f = { q: req.query.q || '', cid: req.query.cid || '', st: req.query.st || '' };
  const all = db.prepare("SELECT u.*, c.name cname FROM users u JOIN customers c ON c.id=u.customer_id WHERE u.role='customer' AND u.deleted_at IS NULL ORDER BY c.name, u.name").all().map(decorate);
  const q = f.q.toLowerCase();
  const rows = all.filter((u) => (!q || [u.name, u.email, u.phone, u.cname, u.title].join(' ').toLowerCase().includes(q))
    && (!f.cid || String(u.customer_id) === f.cid)
    && (!f.st || (f.st === 'no2fa' ? !u.totp_enabled : u.st === f.st)));
  const cs = customers();
  const stats = {
    active: all.filter((u) => u.st === 'active').length,
    locked: all.filter((u) => u.st === 'locked').length,
    without: cs.filter((c) => !all.some((u) => u.customer_id === c.id)).length,
    idle: all.filter((u) => !u.last_login || Date.now() - new Date(u.last_login.replace(' ', 'T') + 'Z') > 30 * 864e5).length,
  };
  res.render('logins', { title: 'Kundelogins', rows, total: all.length, f, stats, customers: cs, U });
});

// ---------- Opret ----------
router.get('/staff/new', requireRole('director', 'hr'), (req, res) => { const c = H.ctx(); res.render('user_new', { title: 'Ny medarbejder', kind: 'staff', U, customers: [], cid: null, depts: c.depts, people: c.users, H, roles: grantable(req.user) }); });
router.get('/logins/new', requireRole('director', 'support'), (req, res) => res.render('user_new', { title: 'Nyt kundelogin', kind: 'customer', U, customers: customers(), cid: Number(req.query.cid) || null }));

function createUser(req, res, kind) {
  const b = req.body, email = String(b.email || '').trim().toLowerCase(), name = String(b.name || '').trim();
  const fail = (msg) => { flash(req, 'error', msg); res.redirect(kind === 'staff' ? '/staff/new' : '/logins/new'); };
  if (!name || !email) return fail('Navn og e-mail skal udfyldes.');
  if (db.prepare('SELECT 1 FROM users WHERE email=?').get(email)) return fail('Den e-mail er allerede i brug.');
  const pw = genPassword();
  let ini = null;
  if (kind === 'staff') {
    if (pickRoles(b).some((id) => !grantable(req.user).some((r) => r.id === id))) return fail('Du må ikke give en af de valgte roller.');
    ini = U.iniClean(b.initials) || U.iniSuggest(name);
    const chk = U.iniCheck(ini); if (!chk.ok) return fail(chk.text);
    if (b.end_date && b.start_date && b.end_date <= b.start_date) return fail('Fratrædelsesdatoen skal ligge efter ansættelsesdatoen.');
  } else if (!db.prepare('SELECT 1 FROM customers WHERE id=?').get(b.customer_id)) return fail('Vælg en kunde.');
  const id = db.prepare(`INSERT INTO users(email,name,password_hash,role,customer_id,phone,title,notes,start_date,end_date,cust_role,must_change,pw_set_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,1,datetime('now'),datetime('now'))`).run(
    email, name, bcrypt.hashSync(pw, 10), kind === 'staff' ? 'staff' : 'customer', kind === 'staff' ? null : Number(b.customer_id),
    b.phone || null, b.title || null, b.notes || null, kind === 'staff' ? (b.start_date || U.today()) : null, kind === 'staff' ? (b.end_date || null) : null,
    kind === 'staff' ? null : (b.cust_role === 'admin' ? 'admin' : 'user')).lastInsertRowid;
  let given = [];
  if (kind === 'staff') { saveHrFields(id, b, req.user); given = RB.setRoles(id, pickRoles(b), req.user); }
  const u = getUser(id);
  if (ini) U.iniClaim(u, ini);
  U.log(req.user.id, u, 'user.created', kind === 'staff' ? `${ini}, roller: ${given.map((x) => x.slice(1)).join(', ') || 'ingen'}` : `kundelogin hos ${u.cname}`, req.ip);
  flash(req, 'ok', `${name} er oprettet${ini ? ' med initialerne ' + ini : ''}. Midlertidig adgangskode: ${pw} (vises kun nu, skal skiftes ved første login).`);
  res.redirect(`/users/${id}`);
}
router.post('/staff', requireRole('director', 'hr'), (req, res) => createUser(req, res, 'staff'));
router.post('/logins', requireRole('director', 'support'), (req, res) => createUser(req, res, 'customer'));

// Live-tjek af initialer fra formularen
router.get('/api/initials', requireRole('director', 'hr'), (req, res) => {
  const uid = Number(req.query.uid) || null, ini = U.iniClean(req.query.ini);
  res.json({ suggestion: U.iniSuggest(req.query.name || '', uid), clean: ini, ...(ini ? U.iniCheck(ini, uid) : { ok: true, text: '' }) });
});

// ---------- Profil ----------
router.get('/users/:id', requireRole('director', 'support', 'hr'), loadTarget, (req, res) => {
  const u = decorate(req.target), staff = U.isStaff(u);
  const tab = ['stamdata', 'sikkerhed', 'dok', 'teknisk'].includes(req.query.tab) && (staff || req.query.tab !== 'dok') ? req.query.tab : 'stamdata';
  const docs = staff ? db.prepare('SELECT d.*, x.name byname FROM user_documents d LEFT JOIN users x ON x.id=d.uploaded_by WHERE d.user_id=? ORDER BY d.created_at DESC').all(u.id) : [];
  const events = tab === 'teknisk' ? db.prepare('SELECT a.*, x.name uname FROM audit_log a LEFT JOIN users x ON x.id=a.user_id WHERE a.target_user_id=? OR a.user_id=? ORDER BY a.ts DESC LIMIT 50').all(u.id, u.id).map((a) => ({ ...a, label: AL.label(a.action), details: AL.details(a, req.user.perms?.has('payroll') || req.user.id === u.id) })) : [];
  const prevIni = staff ? db.prepare('SELECT ini FROM initials_registry WHERE user_id=? AND ini != ?').all(u.id, u.initials || '').map((x) => x.ini) : [];
  const extra = tab === 'teknisk' && staff ? {
    grants: db.prepare("SELECT COUNT(*) n FROM access_grants WHERE support_user_id=? AND status='active'").get(u.id).n,
    tickets: db.prepare("SELECT COUNT(*) n FROM tickets WHERE assigned_to=? AND status NOT IN ('resolved','completed','failed','rejected','cancelled','done')").get(u.id).n,
  } : {};
  const c = H.ctx();
  res.render('user', { title: u.name, u, staff, tab, docs, events, prevIni, extra, customers: customers(), U, H, depts: c.depts, people: c.users.filter((x) => x.id !== u.id), autoMgr: staff ? c.byId.get(c.managerOf(u.id)) : null, roles: grantable(req.user), uroles: RB.rolesOf(u.id) });
});

router.post('/users/:id', requireRole('director', 'support', 'hr'), loadTarget, (req, res) => {
  const u = req.target, b = req.body, staff = U.isStaff(u), ch = [];
  const email = String(b.email || '').trim().toLowerCase();
  const fail = (m) => { flash(req, 'error', m); res.redirect(back(u)); };
  if (!b.name || !email) return fail('Navn og e-mail skal udfyldes.');
  if (db.prepare('SELECT 1 FROM users WHERE email=? AND id!=?').get(email, u.id)) return fail('Den e-mail er allerede i brug.');
  if (staff) {
    const ini = U.iniClean(b.initials) || U.iniSuggest(b.name, u.id);
    const chk = U.iniCheck(ini, u.id); if (!chk.ok) return fail(chk.text);
    if (b.end_date && b.start_date && b.end_date <= b.start_date) return fail('Fratrædelsesdatoen skal ligge efter ansættelsesdatoen.');
    if (ini !== u.initials) { ch.push(`initialer ${u.initials} → ${ini}`); U.iniClaim(u, ini); }
    const self = u.id === req.user.id;
    const end = self ? u.end_date : (b.end_date || null);
    if ((end || null) !== (u.end_date || null)) ch.push(end ? `fratræder ${end}` : 'fratrædelse fjernet');
    db.prepare(`UPDATE users SET name=?, email=?, phone=?, title=?, notes=?, start_date=?, end_date=?, ended_at=CASE WHEN ? IS NULL OR ? > ? THEN NULL ELSE ended_at END, updated_at=datetime('now') WHERE id=?`)
      .run(b.name.trim(), email, b.phone || null, b.title || null, b.notes || null, b.start_date || u.start_date, end, end, end, U.today(), u.id);
    if (!self && b.roles_sent) {
      const before = RB.resolve(u);
      const rc = RB.setRoles(u.id, pickRoles(b), req.user);
      if (!RB.usersWith({ perm: 'roles' }).length) { RB.setRoles(u.id, before.roles.map((r) => r.id), null); return fail('Der skal være mindst én aktiv bruger med rettigheden "Roller og LDAP".'); }
      if (rc.length) { ch.push('roller ' + rc.join(' ')); const now = RB.resolve(getUser(u.id)).areas; if (!now.has('support') && !now.has('director')) U.cutAccess(u); }
    }
    if (!self && req.user.perms.has('roles') && ['local', 'ldap'].includes(b.auth_source) && b.auth_source !== u.auth_source) {
      db.prepare('UPDATE users SET auth_source=? WHERE id=?').run(b.auth_source, u.id);
      ch.push(b.auth_source === 'ldap' ? 'login via AD' : 'lokalt login');
    }
    if (is(req.user, 'director', 'hr')) { const hc = saveHrFields(u.id, b, req.user); if (hc) ch.push(hc); }
  } else {
    const cid = db.prepare('SELECT id FROM customers WHERE id=?').get(b.customer_id)?.id || u.customer_id;
    if (cid !== u.customer_id) ch.push('ny kunde');
    db.prepare("UPDATE users SET name=?, email=?, phone=?, title=?, notes=?, customer_id=?, cust_role=?, updated_at=datetime('now') WHERE id=?")
      .run(b.name.trim(), email, b.phone || null, b.title || null, b.notes || null, cid, b.cust_role === 'admin' ? 'admin' : 'user', u.id);
  }
  if (email !== u.email) ch.push(`e-mail → ${email}`);
  U.log(req.user.id, u, 'user.updated', ch.join(', ') || 'stamdata', req.ip);
  U.lifecycle();
  if (!getUser(u.id)) { flash(req, 'ok', `Fratrædelsen ligger mere end 2 år tilbage, så ${u.name} og dokumenterne er slettet.`); return res.redirect('/staff'); }
  flash(req, 'ok', 'Gemt.');
  res.redirect(back(u));
});

router.post('/users/:id/password', requireRole('director', 'support', 'hr'), loadTarget, (req, res) => {
  const u = req.target, given = String(req.body.password || '');
  if (given && given.length < 12) { flash(req, 'error', 'Adgangskoden skal være mindst 12 tegn.'); return res.redirect(back(u, 'sikkerhed')); }
  const pw = given || genPassword(), must = req.body.must ? 1 : 0;
  db.prepare("UPDATE users SET password_hash=?, must_change=?, pw_set_at=datetime('now'), failed_logins=0, locked=0, session_version=session_version+1 WHERE id=?").run(bcrypt.hashSync(pw, 10), must, u.id);
  U.log(req.user.id, u, 'user.password_set', must ? 'skal skiftes ved næste login' : '', req.ip);
  flash(req, 'ok', given ? `Ny adgangskode er sat for ${u.name}, og brugeren er logget ud overalt.` : `Ny adgangskode for ${u.name}: ${pw} (vises kun nu). Brugeren er logget ud overalt.`);
  res.redirect(back(u, 'sikkerhed'));
});
router.post('/users/:id/toggle', requireRole('director', 'support', 'hr'), loadTarget, (req, res) => {
  const u = req.target;
  if (u.id === req.user.id) return res.redirect(back(u, 'sikkerhed'));
  db.prepare('UPDATE users SET active=? WHERE id=?').run(u.active ? 0 : 1, u.id);
  if (u.active) U.cutAccess(u);
  U.log(req.user.id, u, u.active ? 'user.disabled' : 'user.enabled', u.name, req.ip);
  flash(req, 'ok', u.active ? `${u.name} er deaktiveret og logget ud.` : `${u.name} er aktiv igen.`);
  res.redirect(back(u, 'sikkerhed'));
});
router.post('/users/:id/unlock', requireRole('director', 'support', 'hr'), loadTarget, (req, res) => {
  db.prepare('UPDATE users SET locked=0, failed_logins=0 WHERE id=?').run(req.target.id);
  U.log(req.user.id, req.target, 'user.unlocked', '', req.ip);
  flash(req, 'ok', `${req.target.name} er låst op.`); res.redirect(back(req.target, 'sikkerhed'));
});
router.post('/users/:id/logout-all', requireRole('director', 'support', 'hr'), loadTarget, (req, res) => {
  db.prepare('UPDATE users SET session_version=session_version+1 WHERE id=?').run(req.target.id);
  U.log(req.user.id, req.target, 'user.sessions_ended', '', req.ip);
  flash(req, 'ok', `${req.target.name} er logget ud på alle enheder.`); res.redirect(back(req.target, 'sikkerhed'));
});
router.post('/users/:id/reset2fa', requireRole('director', 'support', 'hr'), loadTarget, (req, res) => {
  db.prepare('UPDATE users SET totp_enabled=0, totp_secret=NULL, session_version=session_version+1 WHERE id=?').run(req.target.id);
  U.log(req.user.id, req.target, 'user.2fa_reset', '', req.ip);
  flash(req, 'ok', `2FA er nulstillet for ${req.target.name}.`); res.redirect(back(req.target, 'sikkerhed'));
});
router.post('/users/:id/delete', requirePerm('users.admin'), loadTarget, (req, res) => {
  const u = req.target;
  if (u.id === req.user.id) return res.redirect(back(u, 'sikkerhed'));
  U.purge(u, req.user.id, false, req.ip);
  flash(req, 'ok', `${u.name} er slettet.`);
  res.redirect(U.isStaff(u) ? '/staff' : '/logins');
});
router.get('/users/:id/export.json', requirePerm('users.admin'), loadTarget, (req, res) => {
  const { password_hash, totp_secret, ...u } = req.target;
  u.documents = db.prepare('SELECT title,category,original_name,size,visible,created_at FROM user_documents WHERE user_id=?').all(u.id);
  u.initials_history = db.prepare('SELECT ini,from_date,to_date FROM initials_registry WHERE user_id=?').all(u.id);
  u.mileage = db.prepare("SELECT date,vehicle,plate,from_addr,to_addr,purpose,km,amount,status FROM mileage WHERE user_id=? AND status!='cancelled' ORDER BY date").all(u.id);
  U.log(req.user.id, req.target, 'user.exported', 'GDPR-eksport', req.ip);
  res.attachment(`bruger-${u.id}.json`).json(u);
});

// ---------- Ansættelsesdokumenter ----------
router.post('/users/:id/docs', requireRole('director', 'hr'), loadTarget, upload.single('file'), (req, res) => {
  const u = req.target, f = req.file;
  if (!f) { flash(req, 'error', 'Vælg en fil.'); return res.redirect(back(u, 'dok')); }
  const name = fixName(f.originalname);
  db.prepare('INSERT INTO user_documents(user_id,title,category,original_name,stored_name,mime,size,visible,uploaded_by) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(u.id, req.body.title || name.replace(/\.[^.]+$/, ''), U.DOCCATS.includes(req.body.category) ? req.body.category : 'Andet', name, f.filename, f.mimetype, f.size, req.body.visible ? 1 : 0, req.user.id);
  U.log(req.user.id, u, 'user.doc_uploaded', req.body.title || name, req.ip);
  flash(req, 'ok', 'Dokumentet er uploadet.'); res.redirect(back(u, 'dok'));
});
const getDoc = (id) => db.prepare('SELECT * FROM user_documents WHERE id=?').get(id);
router.get('/user-docs/:id', requireLogin, (req, res) => {
  const d = getDoc(req.params.id);
  if (!d || !(is(req.user, 'director') || (is(req.user, 'hr') && canManage(req.user, getUser(d.user_id))) || (d.user_id === req.user.id && d.visible))) return res.status(404).render('error', { title: 'Ikke fundet', message: 'Dokumentet findes ikke.' });
  res.download(path.join(U.USER_DOCS, d.stored_name), d.original_name);
});
router.post('/user-docs/:id/visible', requireRole('director', 'hr'), (req, res) => {
  const d = getDoc(req.params.id); if (!d || !canManage(req.user, getUser(d.user_id))) return res.redirect('/staff');
  db.prepare('UPDATE user_documents SET visible=1-visible WHERE id=?').run(d.id);
  U.log(req.user.id, { id: d.user_id }, d.visible ? 'user.doc_hidden' : 'user.doc_shown', d.title, req.ip);
  res.redirect(`/users/${d.user_id}?tab=dok`);
});
router.post('/user-docs/:id/delete', requireRole('director', 'hr'), (req, res) => {
  const d = getDoc(req.params.id); if (!d || !canManage(req.user, getUser(d.user_id))) return res.redirect('/staff');
  fs.rm(path.join(U.USER_DOCS, d.stored_name), { force: true }, () => {});
  db.prepare('DELETE FROM user_documents WHERE id=?').run(d.id);
  U.log(req.user.id, { id: d.user_id }, 'user.doc_deleted', d.title, req.ip);
  flash(req, 'ok', 'Dokumentet er slettet.'); res.redirect(`/users/${d.user_id}?tab=dok`);
});

// Medarbejderens egne oplysninger
router.post('/profile/info', requireLogin, (req, res) => {
  db.prepare("UPDATE users SET phone=?, updated_at=datetime('now') WHERE id=?").run(req.body.phone || null, req.user.id);
  U.log(req.user.id, req.user, 'user.self_updated', 'telefon', req.ip);
  flash(req, 'ok', 'Gemt.'); res.redirect('/profile');
});

// Kundelogins vælger selv, hvilke sager de får mail om
router.post('/profile/casemail', requireLogin, (req, res) => {
  const M = require('../mail'), v = req.body.case_mail;
  if (req.user.role !== 'customer' || !Object.hasOwn(M.CASE_MAIL, v || '')) return res.redirect('/profile');
  db.prepare("UPDATE users SET case_mail=?, updated_at=datetime('now') WHERE id=?").run(v, req.user.id);
  U.log(req.user.id, req.user, 'user.self_updated', `mails om sager: ${M.CASE_MAIL[v].toLowerCase()}`, req.ip);
  flash(req, 'ok', 'Gemt.'); res.redirect('/profile');
});

module.exports = router;
