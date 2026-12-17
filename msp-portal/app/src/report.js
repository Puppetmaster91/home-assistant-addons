// Månedsrapport til kunden: data, PDF (pdfkit, ingen browser) og automatisk udsendelse den 1. i måneden.
const { db, getSettings, setSetting } = require('./db');
const lib = require('./lib');

{ const cc = db.prepare('PRAGMA table_info(customers)').all().map((c) => c.name); if (!cc.includes('report_mail')) db.exec('ALTER TABLE customers ADD COLUMN report_mail INTEGER NOT NULL DEFAULT 0'); }

const MN = ['januar', 'februar', 'marts', 'april', 'maj', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'december'];
const monthLabel = (m) => `${MN[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: process.env.TZ || 'Europe/Copenhagen' });
const prevMonth = (t = today()) => { const [y, m] = t.split('-').map(Number); return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7); };
const fmt = (s) => (s ? String(s).slice(0, 10).split('-').reverse().join('.') : '');
const pct = (x) => (x == null ? '–' : x.toFixed(2).replace('.', ',') + ' %');

function data(c, month) {
  const [y, m] = month.split('-').map(Number);
  const from = new Date(Date.UTC(y, m - 1, 1)).toISOString(), to = new Date(Date.UTC(y, m, 1)).toISOString();
  const up = db.prepare('SELECT AVG(s.online)*100 pct FROM device_samples s JOIN devices d ON d.id=s.device_id WHERE d.customer_id=? AND s.ts>=? AND s.ts<?').get(c.id, from, to).pct;
  const perDevice = db.prepare('SELECT d.name, d.model, AVG(s.online)*100 pct FROM device_samples s JOIN devices d ON d.id=s.device_id WHERE d.customer_id=? AND s.ts>=? AND s.ts<? GROUP BY d.id ORDER BY pct, d.name').all(c.id, from, to);
  const fs_ = from.replace('T', ' ').slice(0, 19), ts_ = to.replace('T', ' ').slice(0, 19);
  const alerts = db.prepare('SELECT * FROM alerts WHERE customer_id=? AND created_at>=? AND created_at<? ORDER BY created_at').all(c.id, fs_, ts_);
  const tickets = db.prepare("SELECT * FROM tickets WHERE customer_id=? AND kind!='problem' AND created_at>=? AND created_at<? ORDER BY created_at").all(c.id, fs_, ts_).map((t) => ({ ...t, sla: lib.slaState(t) }));
  const products = db.prepare('SELECT * FROM products WHERE customer_id=?').all(c.id).map((p) => ({ ...p, w: lib.warranty(p) })).filter((p) => p.w.state !== 'ok');
  const renewals = require('./renewals').forCustomer(c.id).filter((r) => r.s.daysLeft <= 90);
  const maint = db.prepare('SELECT * FROM maintenance WHERE customer_id=? AND starts_at<? AND ends_at>=? ORDER BY starts_at').all(c.id, ts_, fs_);
  const slaN = tickets.filter((t) => t.sla !== 'none').length, slaOk = tickets.filter((t) => t.sla === 'met' || t.sla === 'ok').length;
  return { c, month, label: monthLabel(month), up, perDevice, alerts, tickets, products, renewals, maint, slaN, slaOk };
}

function pdf(d) {
  const PDFDocument = require('pdfkit');
  const s = getSettings(), K = require('./cases');
  const doc = new PDFDocument({ size: 'A4', margin: 50, bufferPages: true, info: { Title: `Driftsrapport ${d.label} – ${d.c.name}`, Author: s.company_name || 'MSP-portal' } });
  const chunks = []; doc.on('data', (b) => chunks.push(b));
  const done = new Promise((r) => doc.on('end', () => r(Buffer.concat(chunks))));
  const BLUE = '#2563eb', INK = '#111827', MUTED = '#6b7280', LINE = '#e5e7eb', W = doc.page.width - 100;
  const ensure = (h) => { if (doc.y + h > doc.page.height - 60) doc.addPage(); };
  const h2 = (t) => { ensure(60); doc.moveDown(1.2).font('Helvetica-Bold').fontSize(13).fillColor(INK).text(t, 50); doc.moveDown(0.4); };
  const table = (cols, rows, empty) => {
    if (!rows.length) { doc.font('Helvetica').fontSize(10).fillColor(MUTED).text(empty, 50); return; }
    const head = () => { let x = 50; const y = doc.y; doc.font('Helvetica-Bold').fontSize(8.5).fillColor(MUTED); for (const c of cols) { doc.text(c.t.toUpperCase(), x, y, { width: c.w - 6, align: c.a || 'left' }); x += c.w; } doc.y = y + 14; doc.moveTo(50, doc.y - 3).lineTo(50 + W, doc.y - 3).strokeColor(LINE).lineWidth(0.8).stroke(); };
    head();
    for (const r of rows) {
      doc.font('Helvetica').fontSize(9.5);
      const h = Math.max(...cols.map((c, i) => doc.heightOfString(String(r[i] ?? ''), { width: c.w - 6 }))) + 6;
      if (doc.y + h > doc.page.height - 60) { doc.addPage(); head(); doc.font('Helvetica').fontSize(9.5); }
      let x = 50; const y = doc.y;
      cols.forEach((c, i) => { doc.font(c.b ? 'Helvetica-Bold' : 'Helvetica').fillColor(c.color?.(r) || INK).text(String(r[i] ?? ''), x, y, { width: c.w - 6, align: c.a || 'left' }); x += c.w; });
      doc.y = y + h; doc.moveTo(50, doc.y - 3).lineTo(50 + W, doc.y - 3).strokeColor(LINE).lineWidth(0.5).stroke();
    }
  };

  // Top
  doc.rect(0, 0, doc.page.width, 8).fill(BLUE);
  doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(s.company_name || '', 50, 30, { width: W, align: 'right' });
  doc.font('Helvetica-Bold').fontSize(22).fillColor(INK).text('Driftsrapport', 50, 50);
  doc.font('Helvetica').fontSize(12).fillColor(MUTED).text(`${d.label[0].toUpperCase() + d.label.slice(1)} · ${d.c.name}`);
  doc.fontSize(9).text(`${lib.PACKAGES[d.c.package] || ''}${d.c.no_sla ? ' · uden SLA og oppetidsgaranti' : ''}`);
  // Nøgletal
  const kpi = [[pct(d.up), 'Samlet oppetid'], [String(d.alerts.length), 'Hændelser'], [String(d.tickets.length), 'Sager'], [d.c.no_sla ? '–' : `${d.slaOk}/${d.slaN}`, 'Inden for SLA']];
  const y0 = doc.y + 16, bw = (W - 3 * 10) / 4;
  kpi.forEach(([n, l], i) => {
    const x = 50 + i * (bw + 10);
    doc.roundedRect(x, y0, bw, 58, 6).fillAndStroke('#f9fafb', LINE);
    doc.font('Helvetica-Bold').fontSize(18).fillColor(i === 0 && d.up != null && d.up < 99 ? '#b45309' : INK).text(n, x + 10, y0 + 10, { width: bw - 20 });
    doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text(l, x + 10, y0 + 36, { width: bw - 20 });
  });
  doc.y = y0 + 70;

  h2('Oppetid pr. enhed');
  table([{ t: 'Enhed', w: W * 0.45 }, { t: 'Model', w: W * 0.35 }, { t: 'Oppetid', w: W * 0.2, a: 'right', b: true, color: (r) => (r[3] < 99 ? '#b45309' : INK) }],
    d.perDevice.map((x) => [x.name, x.model || '', pct(x.pct), x.pct]), 'Ingen målinger i perioden.');
  if (d.maint.length) {
    doc.moveDown(0.5).font('Helvetica').fontSize(9).fillColor(MUTED).text(`Planlagt vedligehold i perioden: ${d.maint.map((m) => `${fmt(m.starts_at)} ${m.title || ''}`.trim()).join(', ')}. Udfald i vedligeholdsvinduer tæller ikke i oppetiden.`, 50, doc.y, { width: W });
  }
  h2('Hændelser');
  table([{ t: 'Dato', w: W * 0.16 }, { t: 'Hændelse', w: W * 0.6 }, { t: 'Status', w: W * 0.24 }],
    d.alerts.map((a) => [fmt(a.created_at), a.message, a.resolved_at ? 'løst ' + fmt(a.resolved_at) : 'aktiv']), 'Ingen hændelser i perioden.');
  h2('Sager');
  table([{ t: 'Sag', w: W * 0.14 }, { t: 'Emne', w: W * 0.5 }, { t: 'Status', w: W * 0.2 }, { t: 'SLA', w: W * 0.16 }],
    d.tickets.map((t) => [K.ref(t), t.subject, K.statusLabel(t), { met: 'overholdt', ok: 'overholdt', warning: 'i gang', breached: 'overskredet', none: '–' }[t.sla]]), 'Ingen sager i perioden.');
  if (d.products.length || d.renewals.length) {
    h2('Udløber snart');
    table([{ t: 'Hvad', w: W * 0.55 }, { t: 'Type', w: W * 0.2 }, { t: 'Udløber', w: W * 0.25 }],
      [...d.products.map((p) => [`${p.name}${p.model ? ' (' + p.model + ')' : ''}`, 'Garanti', p.w.daysLeft > 0 ? `${fmt(p.w.end)} (${p.w.daysLeft} dage)` : `udløbet ${fmt(p.w.end)}`]),
        ...d.renewals.map((r) => [r.name, require('./renewals').KINDS[r.kind], r.s.daysLeft >= 0 ? `${fmt(r.expires_on)} (${r.s.daysLeft} dage)` : `udløbet ${fmt(r.expires_on)}`])], '');
  }
  // Sidefod på alle sider
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i); doc.page.margins.bottom = 0;
    doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(`${s.company_name || ''} · Driftsrapport ${d.label} · side ${i + 1} af ${range.count}`, 50, doc.page.height - 40, { width: W, align: 'center', lineBreak: false });
  }
  doc.end();
  return done;
}

const fileName = (c, month) => `driftsrapport-${(c.code || 'kunde').toLowerCase()}-${month}.pdf`;

// Den 1. i måneden kl. 8 sendes sidste måneds rapport til kunder, der har det slået til
async function sendFor(c, month) {
  const mail = require('./mail'), s = getSettings();
  if (!c.email) return { ok: false, why: 'Kunden har ingen e-mail.' };
  const buf = await pdf(data(c, month));
  const r = await mail.send({ to: c.email, subject: `Driftsrapport for ${monthLabel(month)}`, attachments: [{ filename: fileName(c, month), content: buf, contentType: 'application/pdf' }],
    text: `Hej${c.contact_name ? ' ' + c.contact_name.split(' ')[0] : ''}\n\nHer er driftsrapporten for jeres netværk for ${monthLabel(month)}. Den viser oppetid, hændelser og sager i måneden og det, der snart udløber.\n\nHar I spørgsmål, så svar bare på denne mail.\n\nVenlig hilsen\n${s.company_name || 'Din IT-partner'}` });
  return { ok: r !== null, why: r === null ? 'Mailen kunne ikke sendes. Se mailloggen under Indstillinger.' : '' };
}
async function runMonthly(month = prevMonth()) {
  const out = [];
  for (const c of db.prepare('SELECT * FROM customers WHERE report_mail=1 ORDER BY name').all()) out.push({ c: c.name, ...(await sendFor(c, month)) });
  setSetting('report_last', JSON.stringify({ at: new Date().toISOString(), month, sent: out.filter((x) => x.ok).length, failed: out.filter((x) => !x.ok).length }));
  return out;
}
function tick() {
  const s = getSettings(), t = today();
  if (s.report_mail_enabled !== '1' || t.slice(8) !== '01' || s.report_auto_month === t.slice(0, 7)) return;
  const now = new Date().toLocaleTimeString('sv-SE', { timeZone: process.env.TZ || 'Europe/Copenhagen', hour12: false }).slice(0, 5);
  if (now < '08:00' || !require('./mail').on()) return;
  setSetting('report_auto_month', t.slice(0, 7));
  runMonthly().catch((e) => console.error('Rapport-fejl:', e.message));
}

module.exports = { data, pdf, fileName, sendFor, runMonthly, tick, prevMonth, monthLabel };
