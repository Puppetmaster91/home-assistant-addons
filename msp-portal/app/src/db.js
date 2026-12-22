// Database: SQLite via better-sqlite3. Schema + demo-data.
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const bcrypt = require('bcryptjs');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(path.join(DATA_DIR, 'uploads'), { recursive: true });

const db = new Database(path.join(DATA_DIR, 'portal.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, cvr TEXT, contact_name TEXT, email TEXT, phone TEXT, address TEXT,
  package TEXT NOT NULL DEFAULT 'drift',          -- drift | tm | pilot
  network_size TEXT NOT NULL DEFAULT 'small',     -- small | medium | large
  distance_km REAL NOT NULL DEFAULT 0,
  monthly_price_override REAL,                    -- valgfri fast pris (overstyrer beregning)
  hourly_rate REAL,                               -- valgfri timepris (ellers standard)
  vendor TEXT NOT NULL DEFAULT 'unifi',           -- unifi | omada
  unifi_host_id TEXT,                             -- host/console id fra Site Manager
  console_url TEXT,                               -- valgfri direkte URL (overstyrer)
  notes TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, password_hash TEXT NOT NULL,
  role TEXT NOT NULL,                              -- director | sales | support | customer
  customer_id INTEGER REFERENCES customers(id) ON DELETE CASCADE,
  totp_secret TEXT, totp_enabled INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS devices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  external_id TEXT, name TEXT NOT NULL, model TEXT, type TEXT, mac TEXT, ip TEXT,
  firmware TEXT, update_available INTEGER DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'online', last_seen TEXT, source TEXT DEFAULT 'mock'
);

CREATE TABLE IF NOT EXISTS device_samples (
  device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  ts TEXT NOT NULL, online INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_samples ON device_samples(device_id, ts);

CREATE TABLE IF NOT EXISTS alerts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  device_id INTEGER REFERENCES devices(id) ON DELETE SET NULL,
  type TEXT NOT NULL, message TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now')), resolved_at TEXT, acknowledged_by INTEGER
);

CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  name TEXT NOT NULL, vendor TEXT, model TEXT, serial TEXT,
  purchase_date TEXT NOT NULL, warranty_months INTEGER NOT NULL DEFAULT 24,
  has_service INTEGER NOT NULL DEFAULT 0, service_provider TEXT, service_level TEXT, service_end TEXT,
  price REAL, notes TEXT
);

CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  title TEXT NOT NULL, category TEXT, original_name TEXT NOT NULL, stored_name TEXT NOT NULL,
  mime TEXT, size INTEGER, preview_name TEXT, preview_mime TEXT,
  uploaded_by INTEGER REFERENCES users(id), created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  subject TEXT NOT NULL, priority TEXT NOT NULL DEFAULT 'normal', -- low|normal|high|critical
  status TEXT NOT NULL DEFAULT 'open',                            -- open|in_progress|waiting|resolved
  assigned_to INTEGER REFERENCES users(id), created_by INTEGER REFERENCES users(id),
  source TEXT DEFAULT 'portal',
  created_at TEXT DEFAULT (datetime('now')), first_response_at TEXT, resolved_at TEXT,
  response_due TEXT, resolve_due TEXT
);

CREATE TABLE IF NOT EXISTS ticket_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id), body TEXT NOT NULL, internal INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS access_grants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  support_user_id INTEGER NOT NULL REFERENCES users(id),
  ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
  reason TEXT, status TEXT NOT NULL DEFAULT 'active', -- active|revoked|expired
  starts_at TEXT DEFAULT (datetime('now')), expires_at TEXT NOT NULL,
  revoked_at TEXT, revoked_by INTEGER
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT DEFAULT (datetime('now')), user_id INTEGER, customer_id INTEGER,
  action TEXT NOT NULL, details TEXT, ip TEXT
);

CREATE TABLE IF NOT EXISTS time_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  user_id INTEGER REFERENCES users(id), ticket_id INTEGER REFERENCES tickets(id) ON DELETE SET NULL,
  date TEXT NOT NULL, minutes INTEGER NOT NULL, description TEXT, billable INTEGER NOT NULL DEFAULT 1,
  invoice_id INTEGER
);

CREATE TABLE IF NOT EXISTS materials (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  date TEXT NOT NULL, description TEXT NOT NULL, qty REAL NOT NULL DEFAULT 1, unit_price REAL NOT NULL,
  invoice_id INTEGER
);

CREATE TABLE IF NOT EXISTS quotes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER REFERENCES customers(id) ON DELETE CASCADE,
  prospect_name TEXT, title TEXT NOT NULL, package TEXT, status TEXT NOT NULL DEFAULT 'draft', -- draft|sent|accepted|rejected
  valid_until TEXT, notes TEXT, created_by INTEGER REFERENCES users(id),
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS quote_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  quote_id INTEGER NOT NULL REFERENCES quotes(id) ON DELETE CASCADE,
  description TEXT NOT NULL, qty REAL NOT NULL DEFAULT 1, unit_price REAL NOT NULL, recurring INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  period TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft', -- draft|exported|paid
  total REAL NOT NULL DEFAULT 0, dinero_ref TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS invoice_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  description TEXT NOT NULL, qty REAL NOT NULL, unit TEXT, unit_price REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS contact_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, email TEXT NOT NULL, phone TEXT, company TEXT, message TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now')), handled INTEGER NOT NULL DEFAULT 0
);
`);

const DEFAULT_SETTINGS = {
  company_name: 'NMIT Netværk',
  price_small: '399', price_medium: '799', price_large: '1499',
  price_per_km: '4', free_km: '10',
  hourly_rate: '650', vat_rate: '25', vat_exempt: '0', min_invoice: '0', auto_drafts: 'prev',
  max_access_hours: '8', default_lang: 'da', default_access_hours: '2',
  // SLA i timer: [svar, løsning] pr. pakke
  sla_drift_response: '4', sla_drift_resolve: '24',
  sla_tm_response: '8', sla_tm_resolve: '48',
  sla_pilot_response: '24', sla_pilot_resolve: '120',
  // Prioritet ganger fristen; advarsel, når en given del af tiden er gået
  sla_mult_low: '1', sla_mult_normal: '1', sla_mult_high: '0.5', sla_mult_critical: '0.25',
  sla_warn_pct: '75', sla_notify: '1',
};
const insSetting = db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES (?,?)');
for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) insSetting.run(k, v);

function getSettings() {
  const o = {};
  for (const r of db.prepare('SELECT key,value FROM settings').all()) o[r.key] = r.value;
  return o;
}
function setSetting(k, v) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));
}

function audit(userId, action, customerId, details, ip) {
  db.prepare('INSERT INTO audit_log(user_id,customer_id,action,details,ip) VALUES (?,?,?,?,?)')
    .run(userId || null, customerId || null, action, details || null, ip || null);
}

// ---------- Demo-data ----------
function seed() {
  if (db.prepare('SELECT COUNT(*) c FROM users').get().c > 0) return;
  const pw = (p) => bcrypt.hashSync(p, 10);
  const adminPw = process.env.ADMIN_PASSWORD || 'admin123';
  const insUser = db.prepare('INSERT INTO users(email,name,password_hash,role,customer_id) VALUES (?,?,?,?,?)');
  const director = insUser.run(process.env.ADMIN_EMAIL || 'direktor@demo.dk', 'Direktør', pw(adminPw), 'director', null).lastInsertRowid;
  const sales = insUser.run('saelger@demo.dk', 'Sofie Sælger', pw('demo123'), 'sales', null).lastInsertRowid;
  const support = insUser.run('support@demo.dk', 'Simon Support', pw('demo123'), 'support', null).lastInsertRowid;

  if (process.env.SEED_DEMO === 'false') return;
  insUser.run('sara@demo.dk', 'Sara Support', pw('demo123'), 'support', null);
  insUser.run('hr@demo.dk', 'Hanne HR', pw('demo123'), 'hr', null);

  const insCust = db.prepare(`INSERT INTO customers(name,cvr,contact_name,email,phone,address,package,network_size,distance_km,vendor,unifi_host_id,notes)
    VALUES (@name,@cvr,@contact_name,@email,@phone,@address,@package,@network_size,@distance_km,@vendor,@unifi_host_id,@notes)`);
  const customers = [
    { name: 'Bager Hansen ApS', cvr: '12345678', contact_name: 'Lars Hansen', email: 'lars@bagerhansen.dk', phone: '20304050', address: 'Hovedgaden 12, 4000 Roskilde', package: 'drift', network_size: 'small', distance_km: 18, vendor: 'unifi', unifi_host_id: 'demo-host-bager', notes: 'Butik + bageri, gæste-WiFi til kunder.' },
    { name: 'Tandlæge Østergaard', cvr: '87654321', contact_name: 'Mette Østergaard', email: 'mette@tand-oe.dk', phone: '30405060', address: 'Algade 3, 4100 Ringsted', package: 'drift', network_size: 'medium', distance_km: 42, vendor: 'unifi', unifi_host_id: 'demo-host-tand', notes: 'Klinik-VLAN adskilt fra gæster. Røntgen-PC på fast IP.' },
    { name: 'Vognmand Jensen', cvr: '11223344', contact_name: 'Bent Jensen', email: 'bent@vm-jensen.dk', phone: '40506070', address: 'Industrivej 7, 4300 Holbæk', package: 'tm', network_size: 'medium', distance_km: 55, vendor: 'omada', unifi_host_id: null, notes: 'TP-Link Omada. Lager + kontor.' },
    { name: 'Mor & Far (pilot)', cvr: null, contact_name: 'Mor', email: 'mor@familie.dk', phone: '50607080', address: 'Skovvej 1, 4000 Roskilde', package: 'pilot', network_size: 'small', distance_km: 5, vendor: 'unifi', unifi_host_id: 'demo-host-familie', notes: 'Pilotkunde, gratis.' },
  ];
  const ids = customers.map((c) => insCust.run(c).lastInsertRowid);
  insUser.run('lars@bagerhansen.dk', 'Lars Hansen', pw('demo123'), 'customer', ids[0]);
  const mette = insUser.run('mette@tand-oe.dk', 'Mette Østergaard', pw('demo123'), 'customer', ids[1]).lastInsertRowid;

  const insDev = db.prepare(`INSERT INTO devices(customer_id,external_id,name,model,type,mac,ip,firmware,update_available,status,last_seen,source)
    VALUES (?,?,?,?,?,?,?,?,?,?,datetime('now'),'mock')`);
  const mac = () => Array.from({ length: 6 }, () => Math.floor(Math.random() * 256).toString(16).padStart(2, '0')).join(':');
  const fleet = {
    [ids[0]]: [['Gateway', 'UDR7', 'gateway', '4.3.6'], ['Switch butik', 'USW-Lite-8-PoE', 'switch', '7.1.26'], ['AP Butik', 'U7-Lite', 'ap', '8.0.24'], ['AP Bageri', 'U7-Lite', 'ap', '8.0.24']],
    [ids[1]]: [['Gateway', 'UCG-Fiber', 'gateway', '4.3.6'], ['Core switch', 'USW-Pro-24-PoE', 'switch', '7.1.26'], ['Switch klinik', 'USW-Lite-16-PoE', 'switch', '7.1.26'], ['AP Reception', 'U7-Pro', 'ap', '8.0.24'], ['AP Klinik 1', 'U7-Pro', 'ap', '8.0.24'], ['AP Klinik 2', 'U7-Pro', 'ap', '8.0.21'], ['AP Personalestue', 'U6-Lite', 'ap', '6.7.31']],
    [ids[2]]: [['Router', 'ER7206', 'gateway', '2.2.4'], ['Controller', 'OC220', 'controller', '5.15.20'], ['Switch lager', 'SG3428MP', 'switch', '3.0.1'], ['AP Lager', 'EAP670', 'ap', '1.1.3'], ['AP Kontor', 'EAP650', 'ap', '1.1.3']],
    [ids[3]]: [['Gateway', 'UX7', 'gateway', '4.3.6'], ['AP Stue', 'U7-Lite', 'ap', '8.0.24']],
  };
  const devIds = [];
  for (const [cid, list] of Object.entries(fleet)) {
    list.forEach(([n, m, t, fw], i) => {
      const ip = `192.168.1.${i + 1}`;
      devIds.push(insDev.run(cid, `ext-${cid}-${i}`, n, m, t, mac(), ip, fw, fw.endsWith('21') || fw.endsWith('31') ? 1 : 0, 'online').lastInsertRowid);
    });
  }
  // 30 dages historik (hver time) med lidt nedetid hist og her
  const insSample = db.prepare('INSERT INTO device_samples(device_id,ts,online) VALUES (?,?,?)');
  const now = Date.now();
  db.transaction(() => {
    for (const d of devIds) {
      let downLeft = 0;
      for (let h = 30 * 24; h > 0; h--) {
        if (downLeft === 0 && Math.random() < 0.001) downLeft = 1 + Math.floor(Math.random() * 4);
        const online = downLeft > 0 ? 0 : 1;
        if (downLeft > 0) downLeft--;
        insSample.run(d, new Date(now - h * 3600e3).toISOString(), online);
      }
    }
  })();
  // Et enkelt AP er offline lige nu hos tandlægen
  const offline = db.prepare("SELECT id FROM devices WHERE customer_id=? AND name='AP Personalestue'").get(ids[1]);
  db.prepare("UPDATE devices SET status='offline', last_seen=datetime('now','-3 hours') WHERE id=?").run(offline.id);
  db.prepare('INSERT INTO alerts(customer_id,device_id,type,message,created_at) VALUES (?,?,?,?,datetime(\'now\',\'-3 hours\'))')
    .run(ids[1], offline.id, 'offline', 'AP Personalestue (U6-Lite) er gået offline');

  // Produkter / garanti
  const insProd = db.prepare(`INSERT INTO products(customer_id,name,vendor,model,serial,purchase_date,warranty_months,has_service,service_provider,service_level,service_end,price)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
  const d = (monthsAgo) => { const x = new Date(); x.setMonth(x.getMonth() - monthsAgo); return x.toISOString().slice(0, 10); };
  insProd.run(ids[0], 'Gateway', 'Ubiquiti', 'UDR7', 'UBNT-A1B2C3', d(4), 24, 0, null, null, null, 2299);
  insProd.run(ids[0], 'Access point x2', 'Ubiquiti', 'U7-Lite', 'UBNT-D4E5F6', d(4), 24, 0, null, null, null, 1798);
  insProd.run(ids[1], 'Core switch', 'Ubiquiti', 'USW-Pro-24-PoE', 'UBNT-112233', d(22), 24, 0, null, null, null, 6499);
  insProd.run(ids[1], 'AP Personalestue', 'Ubiquiti', 'U6-Lite', 'UBNT-445566', d(30), 24, 0, null, null, null, 899);
  insProd.run(ids[1], 'Firewall-licens (ekstra)', 'Ubiquiti', 'CyberSecure', null, d(10), 12, 0, null, null, null, 799);
  insProd.run(ids[2], 'Router', 'TP-Link', 'ER7206', 'TPL-778899', d(14), 60, 1, 'TP-Link', 'Next Business Day', d(-22), 1499);
  insProd.run(ids[2], 'Switch lager', 'TP-Link', 'SG3428MP', 'TPL-990011', d(14), 60, 1, 'TP-Link', 'Next Business Day', d(-22), 3999);

  // Tickets
  const settings = getSettings();
  const insT = db.prepare(`INSERT INTO tickets(customer_id,subject,priority,status,created_by,assigned_to,created_at,response_due,resolve_due,first_response_at)
    VALUES (?,?,?,?,?,?,datetime('now',?),datetime('now',?),datetime('now',?),?)`);
  const t1 = insT.run(ids[1], 'WiFi i personalestuen virker ikke', 'high', 'open', null, null, '-2 hours', `+${settings.sla_drift_response - 2} hours`, `+${settings.sla_drift_resolve - 2} hours`, null).lastInsertRowid;
  db.prepare('INSERT INTO ticket_messages(ticket_id,user_id,body,created_at) VALUES (?,?,?,datetime(\'now\',\'-2 hours\'))')
    .run(t1, mette, 'Hej, personalet siger at WiFi i personalestuen er helt væk siden i morges. Kan I kigge på det?');
  const t2 = insT.run(ids[2], 'Ny printer skal på netværket', 'normal', 'in_progress', null, support, '-1 days', '-16 hours', '+1 days', new Date(now - 20 * 3600e3).toISOString().replace('T', ' ').slice(0, 19)).lastInsertRowid;
  db.prepare('INSERT INTO ticket_messages(ticket_id,user_id,body) VALUES (?,?,?)').run(t2, support, 'Jeg kigger på det i morgen formiddag og opretter en fast IP til printeren.');

  // Tid og materialer (T&M-kunde)
  const today = new Date().toISOString().slice(0, 10);
  db.prepare('INSERT INTO time_entries(customer_id,user_id,ticket_id,date,minutes,description) VALUES (?,?,?,?,?,?)').run(ids[2], support, t2, today, 45, 'Opsætning af fast IP + test af print');
  db.prepare('INSERT INTO materials(customer_id,date,description,qty,unit_price) VALUES (?,?,?,?,?)').run(ids[2], today, 'Netværkskabel CAT6 5m', 2, 49);

  // Tilbud
  const q = db.prepare('INSERT INTO quotes(prospect_name,title,package,status,valid_until,created_by) VALUES (?,?,?,?,?,?)')
    .run('Frisør Lotte', 'Nyt netværk til salon', 'drift', 'sent', d(-1), sales).lastInsertRowid;
  const ql = db.prepare('INSERT INTO quote_lines(quote_id,description,qty,unit_price,recurring) VALUES (?,?,?,?,?)');
  ql.run(q, 'UniFi Cloud Gateway Ultra', 1, 1099, 0);
  ql.run(q, 'U7-Lite access point', 2, 899, 0);
  ql.run(q, 'Installation og opsætning (timer)', 3, 650, 0);
  ql.run(q, 'Drift, lille netværk (pr. måned)', 1, 399, 1);

  db.prepare('INSERT INTO contact_requests(name,email,phone,company,message) VALUES (?,?,?,?,?)')
    .run('Lotte Frisør', 'lotte@salon.dk', '60708090', 'Salon Lotte', 'Hej, vi har dårlig WiFi i salonen. Kan I give et tilbud?');
}
db.transaction(seed)();

module.exports = { db, getSettings, setSetting, audit, DATA_DIR };
