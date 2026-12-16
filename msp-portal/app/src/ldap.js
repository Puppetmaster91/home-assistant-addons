// Login mod Active Directory / LDAP. Adgang styres af AD-grupper, som er koblet til roller.
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { Client } = require('ldapts');
const { db } = require('./db');
const { cfg } = require('./config');
const U = require('./users');
const RB = require('./rbac');

const ucols = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
if (!ucols.includes('auth_source')) db.exec("ALTER TABLE users ADD COLUMN auth_source TEXT NOT NULL DEFAULT 'local'");
if (!ucols.includes('ldap_dn')) db.exec('ALTER TABLE users ADD COLUMN ldap_dn TEXT');

const on = () => cfg('ldap_enabled') === '1' && !!cfg('ldap_url') && !!cfg('ldap_base_dn');
// RFC 4515: specialtegn i filtre skal escapes, så brugernavnet ikke kan ændre filteret
const esc = (s) => String(s).replace(/[\\*()\0]/g, (c) => '\\' + c.charCodeAt(0).toString(16).padStart(2, '0'));
const first = (v) => (Array.isArray(v) ? v[0] : v) || '';
const list = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]).map(String);
const cnOf = (dn) => (/^\s*cn=([^,]+)/i.exec(dn) || [])[1] || dn;
const norm = (s) => String(s || '').trim().toLowerCase().replace(/\s*,\s*/g, ',');

function client() {
  const url = cfg('ldap_url');
  return new Client({ url, timeout: 8000, connectTimeout: 5000,
    tlsOptions: url.startsWith('ldaps:') ? { rejectUnauthorized: cfg('ldap_tls_insecure') !== '1', minVersion: 'TLSv1.2' } : undefined });
}

// Find brugeren med servicekontoen. Returnerer { dn, email, name, login, groups } eller null.
async function lookup(c, login) {
  await c.bind(cfg('ldap_bind_dn'), cfg('ldap_bind_pw'));
  const filter = cfg('ldap_user_filter').split('{u}').join(esc(login));
  const { searchEntries } = await c.search(cfg('ldap_base_dn'), { scope: 'sub', filter, sizeLimit: 2,
    attributes: ['mail', 'userPrincipalName', 'displayName', 'cn', 'givenName', 'sn', 'memberOf', 'sAMAccountName', 'uid', 'userAccountControl'] });
  if (searchEntries.length !== 1) return searchEntries.length > 1 ? { ambiguous: true } : null;
  const e = searchEntries[0];
  let groups = list(e.memberOf);
  if (cfg('ldap_nested') === '1') {
    // AD: LDAP_MATCHING_RULE_IN_CHAIN finder også grupper i grupper
    try {
      const r = await c.search(cfg('ldap_base_dn'), { scope: 'sub', filter: `(member:1.2.840.113556.1.4.1941:=${esc(e.dn)})`, attributes: ['cn'] });
      groups = [...new Set([...groups, ...r.searchEntries.map((g) => g.dn)])];
    } catch { /* ikke AD: brug memberOf */ }
  }
  const name = first(e.displayName) || [first(e.givenName), first(e.sn)].filter(Boolean).join(' ') || first(e.cn) || login;
  const email = (first(e.mail) || first(e.userPrincipalName) || '').toLowerCase();
  const disabled = (Number(first(e.userAccountControl)) & 2) === 2; // ACCOUNTDISABLE
  return { dn: e.dn, email, name, login: first(e.sAMAccountName) || first(e.uid) || login, groups, disabled };
}

// Roller, som brugerens grupper giver (match på hele DN eller gruppens navn/CN)
function rolesFor(groups) {
  const dns = new Set(groups.map(norm)), cns = new Set(groups.map((g) => norm(cnOf(g))));
  return RB.all().filter((r) => r.ldap_group && String(r.ldap_group).split(';').map(norm).filter(Boolean).some((g) => dns.has(g) || cns.has(g)));
}

// Tjek brugernavn og adgangskode i AD. Kaster en fejl med en tekst, der kan vises.
async function authenticate(login, password) {
  const fail = (m) => Object.assign(new Error(m), { expose: true });
  if (!password) throw fail('Skriv din adgangskode.'); // tom adgangskode = anonym bind i LDAP
  const c = client();
  try {
    const info = await lookup(c, login);
    if (!info) return null;
    if (info.ambiguous) throw fail('Brugernavnet passer på flere AD-brugere. Brug din e-mail.');
    if (info.disabled) throw fail('Din AD-bruger er deaktiveret.');
    const uc = client();
    try { await uc.bind(info.dn, password); } catch { return null; } finally { await uc.unbind().catch(() => {}); }
    return info;
  } finally { await c.unbind().catch(() => {}); }
}

// Opret eller opdatér den lokale bruger og sæt rollerne fra AD
function syncUser(info, existing) {
  const roles = rolesFor(info.groups);
  if (!roles.length) {
    if (existing) RB.setRoles(existing.id, [], null, 'ldap'); // fjern roller fra grupper, brugeren ikke længere er i
    return { error: 'Din AD-bruger er ikke med i en gruppe, der giver adgang til portalen.' };
  }
  let u = existing;
  if (!u) {
    if (cfg('ldap_create_users') !== '1') return { error: 'Du er ikke oprettet i portalen endnu. Kontakt en administrator.' };
    if (!info.email) return { error: 'Din AD-bruger har ingen e-mail eller UPN.' };
    const ini = U.iniSuggest(info.name);
    const id = db.prepare(`INSERT INTO users(email,name,password_hash,role,auth_source,ldap_dn,start_date,pw_set_at,updated_at)
      VALUES (?,?,?,?,?,?,?,datetime('now'),datetime('now'))`).run(info.email, info.name, bcrypt.hashSync(crypto.randomBytes(24).toString('hex'), 10), 'staff', 'ldap', info.dn, U.today()).lastInsertRowid;
    u = db.prepare('SELECT * FROM users WHERE id=?').get(id);
    if (U.iniCheck(ini, id).ok) U.iniClaim(u, ini);
    U.log(null, u, 'user.created', `fra AD (${info.login})`, null);
  } else {
    db.prepare("UPDATE users SET name=?, ldap_dn=?, updated_at=datetime('now') WHERE id=?").run(info.name || u.name, info.dn, u.id);
    if (info.email && info.email !== u.email && !db.prepare('SELECT 1 FROM users WHERE email=? AND id!=?').get(info.email, u.id)) db.prepare('UPDATE users SET email=? WHERE id=?').run(info.email, u.id);
  }
  const ch = RB.setRoles(u.id, roles.map((r) => r.id), null, 'ldap');
  if (ch.length) U.log(null, u, 'user.roles', 'fra AD: ' + ch.join(' '), null);
  return { user: db.prepare('SELECT * FROM users WHERE id=?').get(u.id), roles };
}

// Login-forsøg: returnerer { user } ved succes, { error } ved afvisning, eller null hvis AD ikke kender brugeren
async function login(input, password) {
  const info = await authenticate(input, password);
  if (!info) return null;
  const existing = db.prepare("SELECT * FROM users WHERE deleted_at IS NULL AND (ldap_dn=? OR email=?) ORDER BY ldap_dn=? DESC").get(info.dn, info.email, info.dn);
  if (existing && existing.role === 'customer') return { error: 'Kunder logger ind med deres portal-adgangskode.' };
  if (existing && existing.auth_source !== 'ldap') return { error: 'Der findes allerede en lokal bruger med din e-mail. Log ind med portal-adgangskoden, eller bed en administrator om at skifte brugeren til AD.' };
  return syncUser(info, existing);
}

// Test fra siden Roller og AD: forbind, find evt. en bruger og vis grupper og roller
async function test(sample) {
  const c = client();
  try {
    await c.bind(cfg('ldap_bind_dn'), cfg('ldap_bind_pw'));
    let out = 'Forbindelsen og servicekontoen virker.';
    if (sample) {
      const info = await lookup(c, sample);
      if (!info) out += ` Brugeren "${sample}" blev ikke fundet med filteret.`;
      else if (info.ambiguous) out += ` "${sample}" passer på flere brugere.`;
      else {
        const roles = rolesFor(info.groups);
        out += ` Fandt ${info.name} (${info.email || 'ingen e-mail'}), ${info.groups.length} grupper: ${info.groups.map(cnOf).join(', ') || 'ingen'}. Roller: ${roles.map((r) => r.name).join(', ') || 'ingen, så login afvises'}.${info.disabled ? ' Brugeren er deaktiveret i AD.' : ''}`;
      }
    }
    return out;
  } finally { await c.unbind().catch(() => {}); }
}

module.exports = { on, esc, login, test, rolesFor, cnOf };
