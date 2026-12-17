// IP-scopes pr. kunde: net (prefix), VLAN og gateway. Oprettes i portalen eller hentes fra NetBox (source='netbox').
const net = require('net');
const { db } = require('./db');

db.exec(`CREATE TABLE IF NOT EXISTS ip_scopes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  name TEXT, prefix TEXT NOT NULL, vlan_id INTEGER, gateway TEXT, description TEXT,
  source TEXT NOT NULL DEFAULT 'portal',
  netbox_id INTEGER, netbox_vlan_id INTEGER, netbox_hash TEXT,
  created_at TEXT DEFAULT (datetime('now'))
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_ip_scopes_c ON ip_scopes(customer_id)');

const v4n = (ip) => ip.split('.').reduce((a, o) => a * 256 + Number(o), 0);
const v4s = (n) => [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join('.');

// "192.168.1.10/24" → "192.168.1.0/24". IPv6 tjekkes, men normaliseres ikke. Ugyldig → null
function normPrefix(v) {
  const m = String(v || '').trim().match(/^([0-9a-fA-F:.]+)\/(\d{1,3})$/);
  if (!m) return null;
  const fam = net.isIP(m[1]), len = Number(m[2]);
  if (fam === 4) {
    if (len > 32) return null;
    const size = 2 ** (32 - len);
    return `${v4s(Math.floor(v4n(m[1]) / size) * size)}/${len}`;
  }
  if (fam === 6 && len <= 128) return `${m[1].toLowerCase()}/${len}`;
  return null;
}
// Ligger IPv4-adressen i nettet?
function contains(prefix, ip) {
  const [p, l] = String(prefix).split('/');
  if (net.isIP(p) !== 4 || net.isIP(ip) !== 4) return false;
  const size = 2 ** (32 - Number(l));
  return Math.floor(v4n(p) / size) === Math.floor(v4n(ip) / size);
}
const clean = (v, n) => String(v ?? '').trim().slice(0, n) || null;
function fields(b) {
  const vlan = Number(b.vlan_id);
  const gw = clean(b.gateway, 45);
  return { name: clean(b.name, 80), prefix: normPrefix(b.prefix), vlan_id: Number.isInteger(vlan) && vlan >= 1 && vlan <= 4094 ? vlan : null,
    gateway: gw && net.isIP(gw) ? gw : null, description: clean(b.description, 200) };
}
const forCustomer = (cid) => db.prepare("SELECT * FROM ip_scopes WHERE customer_id=? ORDER BY CASE source WHEN 'portal' THEN 0 ELSE 1 END, prefix").all(cid);

module.exports = { normPrefix, contains, fields, forCustomer };
