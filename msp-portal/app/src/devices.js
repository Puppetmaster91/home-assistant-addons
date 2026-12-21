// Enheder: serienummer, producent og manuelt tilføjet udstyr (fx switche, printere og servere fra andre producenter)
const { db } = require('./db');

const cols = db.prepare('PRAGMA table_info(devices)').all().map((c) => c.name);
for (const [n, d] of [['serial', 'TEXT'], ['vendor', 'TEXT'], ['notes', 'TEXT'], ['location', 'TEXT']]) if (!cols.includes(n)) db.exec(`ALTER TABLE devices ADD COLUMN ${n} ${d}`);

const TYPES = { gateway: 'Gateway / router', switch: 'Switch', ap: 'Access point', firewall: 'Firewall', server: 'Server', nas: 'NAS', printer: 'Printer', camera: 'Kamera', ups: 'UPS', phone: 'Telefon', other: 'Andet' };
// Ubiquiti trykker MAC-adressen (uden kolon) som serienummer på mærkaten, og Site Manager API'et har ikke noget serienummerfelt
function fill() {
  db.prepare("UPDATE devices SET serial=upper(replace(replace(mac,':',''),'-','')) WHERE serial IS NULL AND mac IS NOT NULL AND mac!='' AND source IN ('unifi','mock')").run();
  db.prepare("UPDATE devices SET vendor=CASE WHEN (SELECT vendor FROM customers c WHERE c.id=devices.customer_id)='omada' THEN 'TP-Link' ELSE 'Ubiquiti' END WHERE vendor IS NULL AND source IN ('unifi','mock')").run();
}
fill();
const clean = (v, n = 120) => String(v ?? '').trim().slice(0, n) || null;
const fields = (b) => ({ name: clean(b.name, 80), vendor: clean(b.vendor, 60), model: clean(b.model, 80), type: TYPES[b.type] ? b.type : 'other', serial: clean(b.serial, 60)?.toUpperCase() || null,
  mac: clean(b.mac, 17)?.toUpperCase() || null, ip: clean(b.ip, 60), location: clean(b.location, 80), notes: clean(b.notes, 1000),
  warranty_end: /^\d{4}-\d{2}-\d{2}$/.test(String(b.warranty_end || '')) ? b.warranty_end : null });

module.exports = { TYPES, fill, fields };
