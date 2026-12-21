// Webshop + ekstra kundefelter (UniFi fabric). Tilføjer tabeller/kolonner til eksisterende databaser.
const { db, getSettings } = require('./db');

const ccols = db.prepare('PRAGMA table_info(customers)').all().map((c) => c.name);
for (const [n, d] of [['ukey_mode', "TEXT DEFAULT 'global'"], ['fabric_name', 'TEXT'], ['unifi_api_key', 'TEXT']]) if (!ccols.includes(n)) db.exec(`ALTER TABLE customers ADD COLUMN ${n} ${d}`);

db.exec(`
CREATE TABLE IF NOT EXISTS shop_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL, vendor TEXT, model TEXT, category TEXT, description TEXT,
  price REAL NOT NULL DEFAULT 0, stock INTEGER, warranty_months INTEGER NOT NULL DEFAULT 24,
  active INTEGER NOT NULL DEFAULT 1, created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL, user_id INTEGER,
  name TEXT NOT NULL, email TEXT NOT NULL, phone TEXT, company TEXT, address TEXT, note TEXT,
  pay TEXT NOT NULL DEFAULT 'faktura', is_quote INTEGER NOT NULL DEFAULT 0, quote_id INTEGER,
  status TEXT NOT NULL DEFAULT 'new', created_at TEXT DEFAULT (datetime('now')), updated_at TEXT
);
CREATE TABLE IF NOT EXISTS order_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  item_id INTEGER, description TEXT NOT NULL, vendor TEXT, model TEXT,
  qty INTEGER NOT NULL DEFAULT 1, unit_price REAL NOT NULL DEFAULT 0, warranty_months INTEGER NOT NULL DEFAULT 0
);
`);
const ins = db.prepare('INSERT OR IGNORE INTO settings(key,value) VALUES (?,?)');
ins.run('shop_enabled', '0'); ins.run('pub_prices', '1'); ins.run('shop_prices', '1');

// Eksempelvarer første gang (kan slettes eller rettes under Webshop)
if (!db.prepare('SELECT COUNT(*) n FROM shop_items').get().n && !db.prepare("SELECT 1 FROM settings WHERE key='shop_seeded'").get()) {
  const i = db.prepare('INSERT INTO shop_items(name,vendor,model,category,price,stock,warranty_months,description) VALUES (?,?,?,?,?,?,?,?)');
  i.run('Cloud Gateway Ultra', 'Ubiquiti', 'UCG-Ultra', 'Gateway / router', 1099, 4, 24, 'Kompakt gateway til små kontorer og hjem. Styrer hele UniFi-netværket.');
  i.run('Access point U7 Lite', 'Ubiquiti', 'U7-Lite', 'Access point', 899, 12, 24, 'WiFi 7 til loftet. Godt til butikker, kontorer og hjem.');
  i.run('Access point U7 Pro', 'Ubiquiti', 'U7-Pro', 'Access point', 1499, 6, 24, 'WiFi 7 med 6 GHz til steder med mange brugere.');
  i.run('Switch Lite 8 PoE', 'Ubiquiti', 'USW-Lite-8-PoE', 'Switch', 899, 5, 24, '8 porte, 4 med PoE til access points og kameraer.');
  i.run('Omada router ER605', 'TP-Link', 'ER605', 'Gateway / router', 499, 3, 60, 'Router til Omada-netværk med VPN. 5 års garanti fra TP-Link.');
  i.run('Installation pr. enhed', '', 'Service', 'Ydelse', 350, null, 0, 'Vi monterer og sætter enheden op i dit netværk.');
  ins.run('shop_seeded', '1');
}

const OSTATUS = { new: ['bad', 'Ny'], confirmed: ['warn', 'Bekræftet'], shipped: ['warn', 'Afsendt'], delivered: ['ok', 'Leveret'], cancelled: ['', 'Annulleret'] };
const PAY = { faktura: 'Faktura (eksisterende kunde)', overforsel: 'Bankoverførsel', forespoergsel: 'Prisforespørgsel', tilbud: 'Faktureret via tilbud' };
const on = () => getSettings().shop_enabled === '1';
const lines = (oid) => db.prepare('SELECT * FROM order_lines WHERE order_id=?').all(oid);
const total = (ls) => ls.reduce((a, l) => a + l.qty * l.unit_price, 0);

module.exports = { OSTATUS, PAY, on, lines, total };
