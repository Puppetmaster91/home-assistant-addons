// Adgangskoder pr. kunde (boksen): krypteret med AES-256-GCM.
// Datanøglen er tilfældig og ligger kun krypteret i databasen (settings vault.*), låst med en hovedadgangskode via scrypt.
// Hovedadgangskoden gemmes ikke: efter genstart er boksen låst, til en med rettigheden "vault" låser op (eller VAULT_KEY_FILE peger på en fil uden for /data).
// En kopi af databasen eller backuppen alene afslører derfor intet. Koderne kommer aldrig i sager, mails, AI eller eksport (se scrub()).
const crypto = require('crypto');
const fs = require('fs');
const { db, getSettings, setSetting, audit } = require('./db');

db.exec(`
CREATE TABLE IF NOT EXISTS vault_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  title TEXT NOT NULL, category TEXT, username TEXT, url TEXT,
  secret_enc TEXT, notes_enc TEXT,
  created_by INTEGER, updated_by INTEGER,
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')), secret_changed_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS vault_cust ON vault_entries(customer_id);
`);

const CATS = ['Router/firewall', 'Switch/AP', 'Wi-Fi', 'Server', 'Konto/tjeneste', 'Kamera/NVR', 'Andet'];
const CONFIRM_MIN = 5; // så længe gælder en bekræftelse
const SHOW_SEC = 20, CLEAR_SEC = 30; // vis i 20 sek., ryd udklipsholderen efter 30 sek.
const KDF = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
let dek = null; // datanøglen; kun i hukommelsen

const b64 = (b) => Buffer.from(b).toString('base64');
const kek = (pass, salt) => crypto.scryptSync(String(pass).normalize('NFC'), Buffer.from(salt, 'base64'), 32, KDF);
function seal(key, plain, aad) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(Buffer.from(plain, 'utf8')), c.final()]);
  return ['v1', b64(iv), b64(c.getAuthTag()), b64(ct)].join(':');
}
function open(key, box, aad) {
  const [v, iv, tag, ct] = String(box).split(':');
  if (v !== 'v1') throw new Error('Ukendt format');
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
  d.setAAD(Buffer.from(aad)); d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
}

// Slået til/fra under Indstillinger → Sikkerhed. Fra = fanen skjules, boksen låses, og posterne bliver liggende krypteret.
const enabled = () => getSettings().vault_enabled === '1';
const isSetup = () => !!getSettings()['vault.wrapped'];
const isOpen = () => !!dek;
const PASS_MIN = 12;
function setup(pass) {
  if (isSetup()) throw new Error('Boksen er allerede oprettet.');
  if (String(pass || '').length < PASS_MIN) throw new Error(`Hovedadgangskoden skal være mindst ${PASS_MIN} tegn.`);
  const salt = b64(crypto.randomBytes(16)), key = crypto.randomBytes(32);
  setSetting('vault.salt', salt);
  setSetting('vault.wrapped', seal(kek(pass, salt), key.toString('base64'), 'vault-dek'));
  dek = key;
}
function unlock(pass) {
  const s = getSettings();
  try { dek = Buffer.from(open(kek(pass, s['vault.salt']), s['vault.wrapped'], 'vault-dek'), 'base64'); return true; } catch { return false; }
}
function lock() { dek = null; }
// Ny hovedadgangskode: kun datanøglen pakkes om, posterne røres ikke
function changePass(oldPass, newPass) {
  if (String(newPass || '').length < PASS_MIN) throw new Error(`Hovedadgangskoden skal være mindst ${PASS_MIN} tegn.`);
  const s = getSettings();
  let key;
  try { key = Buffer.from(open(kek(oldPass, s['vault.salt']), s['vault.wrapped'], 'vault-dek'), 'base64'); } catch { throw new Error('Den nuværende hovedadgangskode er forkert.'); }
  const salt = b64(crypto.randomBytes(16));
  db.transaction(() => { setSetting('vault.salt', salt); setSetting('vault.wrapped', seal(kek(newPass, salt), key.toString('base64'), 'vault-dek')); })();
  dek = key;
}
// Automatisk oplåsning fra en fil uden for /data (valgfrit, fx /ssl/msp-vault.key)
function autoUnlock() {
  const f = process.env.VAULT_KEY_FILE;
  if (!f || !enabled() || !isSetup() || dek) return;
  try { if (!unlock(fs.readFileSync(f, 'utf8').trim())) console.error('Boks: hovedadgangskoden i VAULT_KEY_FILE passer ikke.'); else console.log('Boks: låst op fra nøglefil.'); }
  catch (e) { console.error('Boks: kunne ikke læse VAULT_KEY_FILE:', e.message); }
}
autoUnlock();

// Netværk, boksen må bruges fra. Standard: kun interne net (lokalnet, VPN, jumphost), aldrig direkte fra internettet.
const net = require('net');
const PRIVATE = '10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10, 127.0.0.0/8, ::1/128, fc00::/7, fe80::/10';
const normIp = (ip) => String(ip || '').replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/, '$1');
// "10.0.0.0/8, 203.0.113.7" → [{ ip, bits, type }]; ugyldige linjer giver fejl
function parseNets(text) {
  const out = [], bad = [];
  for (const raw of String(text || '').split(/[\s,;]+/).filter(Boolean)) {
    const [ip, b] = raw.split('/'), type = net.isIPv4(ip) ? 'ipv4' : net.isIPv6(ip) ? 'ipv6' : null;
    const max = type === 'ipv4' ? 32 : 128, bits = b === undefined ? max : Number(b);
    if (!type || !Number.isInteger(bits) || bits < 0 || bits > max) bad.push(raw); else out.push({ ip, bits, type });
  }
  return { nets: out, bad };
}
const netsText = () => getSettings()['vault.allowed_ips'] ?? PRIVATE;
function ipAllowed(ip, text = netsText()) {
  const a = normIp(ip), type = net.isIPv4(a) ? 'ipv4' : net.isIPv6(a) ? 'ipv6' : null;
  if (!type) return false;
  const bl = new net.BlockList();
  for (const n of parseNets(text).nets) bl.addSubnet(n.ip, n.bits, n.type);
  return bl.check(a, type);
}
// Gem listen. Afvises, hvis den ville lukke den, der gemmer, ude.
function setNets(text, myIp) {
  const { nets, bad } = parseNets(text);
  if (bad.length) throw new Error('Ugyldige adresser: ' + bad.join(', '));
  if (!nets.length) throw new Error('Angiv mindst ét netværk.');
  const clean = nets.map((n) => n.ip + (n.bits === (n.type === 'ipv4' ? 32 : 128) ? '' : '/' + n.bits)).join(', ');
  if (!ipAllowed(myIp, clean)) throw new Error(`Listen skal omfatte din egen adresse (${normIp(myIp)}), ellers lukker du dig selv ude.`);
  setSetting('vault.allowed_ips', clean);
  return clean;
}

const need = () => { if (!dek) { const e = new Error('Boksen er låst.'); e.status = 423; e.expose = true; throw e; } };
const aad = (cid, field) => `c${cid}:${field}`;
const enc = (cid, field, v) => (v ? seal(dek, v, aad(cid, field)) : null);
const dec = (cid, field, v) => (v ? open(dek, v, aad(cid, field)) : '');

// Liste uden koder (titel, bruger, adresse er ikke hemmelige)
const list = (cid) => db.prepare('SELECT e.id, e.customer_id, e.title, e.category, e.username, e.url, e.secret_enc IS NOT NULL has_secret, e.notes_enc IS NOT NULL has_notes, e.updated_at, e.secret_changed_at, u.name uname FROM vault_entries e LEFT JOIN users u ON u.id=e.updated_by WHERE e.customer_id=? ORDER BY e.category, e.title COLLATE NOCASE').all(cid);
const get = (id) => db.prepare('SELECT * FROM vault_entries WHERE id=?').get(id);
function reveal(e, field) { need(); return dec(e.customer_id, field, field === 'secret' ? e.secret_enc : e.notes_enc); }

const clean = (v, n = 300) => String(v ?? '').trim().slice(0, n);
// Opret eller ret. En tom kode ved ret betyder "behold den nuværende".
function save(cid, b, userId, id) {
  need();
  const f = { title: clean(b.title, 120), category: CATS.includes(b.category) ? b.category : 'Andet', username: clean(b.username), url: clean(b.url, 500) };
  if (!f.title) throw Object.assign(new Error('Skriv en titel.'), { expose: true });
  if (f.url && !/^(https?|ssh|rdp):\/\//i.test(f.url) && !/^[\w.-]+(:\d+)?(\/.*)?$/.test(f.url)) f.url = '';
  const secret = String(b.secret ?? '').slice(0, 2000), notes = String(b.notes ?? '').slice(0, 5000);
  if (!id) {
    return db.prepare(`INSERT INTO vault_entries(customer_id,title,category,username,url,secret_enc,notes_enc,created_by,updated_by) VALUES (?,?,?,?,?,?,?,?,?)`)
      .run(cid, f.title, f.category, f.username, f.url, enc(cid, 'secret', secret), enc(cid, 'notes', notes), userId, userId).lastInsertRowid;
  }
  const e = get(id);
  const sets = ['title=@title', 'category=@category', 'username=@username', 'url=@url', 'updated_by=@uid', "updated_at=datetime('now')"];
  const p = { ...f, uid: userId, id };
  if (secret) { sets.push("secret_enc=@s", "secret_changed_at=datetime('now')"); p.s = enc(e.customer_id, 'secret', secret); }
  if (b.clear_secret) { sets.push('secret_enc=NULL'); }
  if (b.notes !== undefined && b.notes_touched) { sets.push('notes_enc=@n'); p.n = enc(e.customer_id, 'notes', notes); }
  db.prepare(`UPDATE vault_entries SET ${sets.join(',')} WHERE id=@id`).run(p);
  return id;
}
const remove = (id) => db.prepare('DELETE FROM vault_entries WHERE id=?').run(id);

// Erstat kundens koder i en tekst med ●●●●, så de ikke havner i sager og mails. Virker kun, når boksen er låst op.
function scrub(cid, text) {
  if (!dek || !text || !cid) return text;
  let out = String(text), hit = false;
  for (const r of db.prepare('SELECT customer_id, secret_enc FROM vault_entries WHERE customer_id=? AND secret_enc IS NOT NULL').all(cid)) {
    let s; try { s = dec(r.customer_id, 'secret', r.secret_enc); } catch { continue; }
    if (s.length < 6 || !out.includes(s)) continue;
    out = out.split(s).join('●●●●●●'); hit = true;
  }
  return hit ? out : text;
}

// Ny bekræftelse før visning: adgangskode (lokal eller AD) og to-faktor-kode, hvis brugeren har det. Højst 5 forsøg pr. 15 min.
async function confirm(req, password, code) {
  const u = req.user, now = Date.now();
  const tries = (req.session.vaultTries || []).filter((t) => now - t < 15 * 60e3);
  if (tries.length >= 5) return 'For mange forkerte forsøg. Vent et kvarter.';
  let ok = false;
  if (u.auth_source === 'ldap') { try { const r = await require('./ldap').login(u.email, password); ok = !!r && r.id === u.id; } catch { ok = false; } }
  else ok = !!password && require('bcryptjs').compareSync(password, u.password_hash || '');
  if (ok && u.totp_enabled) {
    const otp = require('otplib');
    ok = otp.verifySync({ secret: u.totp_secret, token: String(code || '').replace(/\s/g, '') }).valid;
  }
  if (!ok) {
    req.session.vaultTries = [...tries, now];
    audit(u.id, 'vault.confirm_failed', null, null, req.ip);
    return u.totp_enabled ? 'Forkert adgangskode eller to-faktor-kode.' : 'Forkert adgangskode.';
  }
  req.session.vaultTries = [];
  req.session.vaultUntil = now + CONFIRM_MIN * 60e3;
  audit(u.id, 'vault.confirmed', null, null, req.ip);
  return null;
}
const confirmed = (req) => (req.session.vaultUntil || 0) > Date.now();

module.exports = { enabled, PRIVATE, normIp, ipAllowed, netsText, setNets, CATS, CONFIRM_MIN, SHOW_SEC, CLEAR_SEC, PASS_MIN, isSetup, isOpen, setup, unlock, lock, changePass, list, get, reveal, save, remove, scrub, confirm, confirmed };
