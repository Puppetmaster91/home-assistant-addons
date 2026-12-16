// Fakturering: generér månedlige fakturakladder og eksportér til Dinero.
const { db, getSettings } = require('./db');
const { driftPrice, hourlyRate, PACKAGES } = require('./lib');

// Lav fakturakladder for en periode (YYYY-MM) for alle betalende kunder.
function generate(period) {
  const s = getSettings();
  const created = [];
  const customers = db.prepare("SELECT * FROM customers WHERE package != 'pilot'").all();
  const [y, m] = period.split('-').map(Number);
  const from = `${period}-01`;
  const to = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
  db.transaction(() => {
    for (const c of customers) {
      if (db.prepare('SELECT id FROM invoices WHERE customer_id=? AND period=?').get(c.id, period)) continue;
      const lines = [];
      if (c.package === 'drift') lines.push({ d: `Drift af netværk ${period} (${PACKAGES.drift})`, q: 1, u: 'mdr.', p: driftPrice(c, s) });
      const times = db.prepare('SELECT * FROM time_entries WHERE customer_id=? AND billable=1 AND invoice_id IS NULL AND date>=? AND date<?').all(c.id, from, to);
      for (const t of times) lines.push({ d: `${t.date}: ${t.description || 'Arbejde'}`, q: Math.round((t.minutes / 60) * 100) / 100, u: 'timer', p: hourlyRate(c, s), te: t.id });
      const mats = db.prepare('SELECT * FROM materials WHERE customer_id=? AND invoice_id IS NULL AND date>=? AND date<?').all(c.id, from, to);
      for (const mm of mats) lines.push({ d: `${mm.date}: ${mm.description}`, q: mm.qty, u: 'stk.', p: mm.unit_price, ma: mm.id });
      if (!lines.length) continue;
      const total = lines.reduce((a, l) => a + l.q * l.p, 0);
      const inv = db.prepare('INSERT INTO invoices(customer_id,period,total) VALUES (?,?,?)').run(c.id, period, total).lastInsertRowid;
      for (const l of lines) {
        db.prepare('INSERT INTO invoice_lines(invoice_id,description,qty,unit,unit_price) VALUES (?,?,?,?,?)').run(inv, l.d, l.q, l.u, l.p);
        if (l.te) db.prepare('UPDATE time_entries SET invoice_id=? WHERE id=?').run(inv, l.te);
        if (l.ma) db.prepare('UPDATE materials SET invoice_id=? WHERE id=?').run(inv, l.ma);
      }
      created.push(inv);
    }
  })();
  return created;
}

// CSV til manuel import / genindtastning i Dinero (semikolon, dansk talformat).
function toCsv(invoiceIds) {
  const rows = [['Fakturanr. (portal)', 'Periode', 'Kunde', 'CVR', 'E-mail', 'Beskrivelse', 'Antal', 'Enhed', 'Stykpris ekskl. moms', 'Beløb ekskl. moms']];
  const num = (n) => String(Math.round(n * 100) / 100).replace('.', ',');
  for (const id of invoiceIds) {
    const inv = db.prepare('SELECT i.*, c.name, c.cvr, c.email FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE i.id=?').get(id);
    for (const l of db.prepare('SELECT * FROM invoice_lines WHERE invoice_id=?').all(id)) {
      rows.push([inv.id, inv.period, inv.name, inv.cvr || '', inv.email || '', l.description, num(l.qty), l.unit || '', num(l.unit_price), num(l.qty * l.unit_price)]);
    }
  }
  return '﻿' + rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(';')).join('\r\n');
}

// Dinero API (kræver API-adgang/udvikler-app hos Dinero). Krog til senere:
// POST https://api.dinero.dk/v1/{organizationId}/invoices med OAuth-token.
const dineroConfigured = () => { const { cfg } = require('./config'); return !!(cfg('dinero_client_id') && cfg('dinero_api_key') && cfg('dinero_org_id')); };
async function pushToDinero(/* invoiceId */) {
  throw new Error('Dinero API er ikke sat op endnu. Brug CSV-eksport.');
}

module.exports = { generate, toCsv, dineroConfigured, pushToDinero };
