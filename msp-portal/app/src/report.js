// Månedsrapport til kunden: data, PDF (pdfkit, ingen browser) og automatisk udsendelse den 1. i måneden.
const { db, getSettings, setSetting } = require('./db');
const lib = require('./lib');
const K = require('./cases');
const SLA = require('./sla');

{ const cc = db.prepare('PRAGMA table_info(customers)').all().map((c) => c.name); if (!cc.includes('report_mail')) db.exec('ALTER TABLE customers ADD COLUMN report_mail INTEGER NOT NULL DEFAULT 0');
  // report_mail: 0 = fra, 1 = den 1. i måneden, 2 = sammen med fakturaen (invoices.report_sent_at forhindrer dobbelt udsendelse)
  require('./billing');
  if (!db.prepare('PRAGMA table_info(invoices)').all().some((x) => x.name === 'report_sent_at')) db.exec('ALTER TABLE invoices ADD COLUMN report_sent_at TEXT'); }

const MN = ['januar', 'februar', 'marts', 'april', 'maj', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'december'];
const monthLabel = (m) => `${MN[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: process.env.TZ || 'Europe/Copenhagen' });
const prevMonth = (t = today()) => { const [y, m] = t.split('-').map(Number); return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 7); };
const fmt = (s) => (s ? String(s).slice(0, 10).split('-').reverse().join('.') : '');
const pct = (x) => (x == null ? '–' : x.toFixed(2).replace('.', ',') + ' %');
const num = (n) => (Math.round(Number(n || 0) * 100) / 100).toLocaleString('da-DK');
const hrs = (min) => `${num(min / 60)} t`;

function data(c, month) {
  const [y, m] = month.split('-').map(Number);
  const from = new Date(Date.UTC(y, m - 1, 1)).toISOString(), to = new Date(Date.UTC(y, m, 1)).toISOString();
  const up = db.prepare('SELECT AVG(s.online)*100 pct FROM device_samples s JOIN devices d ON d.id=s.device_id WHERE d.customer_id=? AND s.ts>=? AND s.ts<?').get(c.id, from, to).pct;
  const perDevice = db.prepare('SELECT d.name, d.model, AVG(s.online)*100 pct FROM device_samples s JOIN devices d ON d.id=s.device_id WHERE d.customer_id=? AND s.ts>=? AND s.ts<? GROUP BY d.id ORDER BY pct, d.name').all(c.id, from, to);
  const fs_ = from.replace('T', ' ').slice(0, 19), ts_ = to.replace('T', ' ').slice(0, 19);
  const alerts = db.prepare('SELECT * FROM alerts WHERE customer_id=? AND created_at>=? AND created_at<? ORDER BY created_at').all(c.id, fs_, ts_);
  const tickets = db.prepare("SELECT * FROM tickets WHERE customer_id=? AND kind!='problem' AND created_at>=? AND created_at<? ORDER BY created_at").all(c.id, fs_, ts_).map((t) => ({ ...t, sla: lib.slaState(t) }));
  // Licenser, aftaler, garantier og serviceaftaler, der udløber inden for 90 dage (eller er udløbet inden for 30)
  const upcoming = require('./renewals').upcoming(90, { customerId: c.id });
  const maint = db.prepare('SELECT * FROM maintenance WHERE customer_id=? AND starts_at<? AND ends_at>=? ORDER BY starts_at').all(c.id, ts_, fs_);
  // Lukket i måneden (også sager oprettet tidligere)
  const closed = db.prepare("SELECT * FROM tickets WHERE customer_id=? AND kind!='problem' AND COALESCE(resolved_at, closed_at)>=? AND COALESCE(resolved_at, closed_at)<? ORDER BY COALESCE(resolved_at, closed_at)").all(c.id, fs_, ts_)
    .map((t) => ({ ...t, sla: lib.slaState(t), d: SLA.detail(t) }));
  const sla = SLA.stats(tickets.filter((t) => t.kind === 'incident'));
  const slaN = sla.slaN, slaOk = sla.slaOk;
  // Brugt tid i måneden, samlet pr. sag (problemsager er interne og vises som øvrigt arbejde)
  const df = from.slice(0, 10), dt = to.slice(0, 10);
  const te = db.prepare('SELECT te.*, t.kind tkind, t.subject tsubject, t.created_at tcreated FROM time_entries te LEFT JOIN tickets t ON t.id=te.ticket_id WHERE te.customer_id=? AND te.date>=? AND te.date<? ORDER BY te.date').all(c.id, df, dt);
  const groups = new Map();
  for (const e of te) {
    const key = e.ticket_id && e.tkind !== 'problem' ? 't' + e.ticket_id : 'x';
    const g = groups.get(key) || { label: key === 'x' ? 'Øvrigt arbejde' : `${K.ref({ id: e.ticket_id, kind: e.tkind, created_at: e.tcreated })} ${e.tsubject}`, minutes: 0, billable: 0, notes: new Set() };
    g.minutes += e.minutes; if (e.billable) g.billable += e.minutes; if (key === 'x' && e.description) g.notes.add(String(e.description).split('\n')[0].slice(0, 60));
    groups.set(key, g);
  }
  const time = { minutes: te.reduce((a, e) => a + e.minutes, 0), billable: te.filter((e) => e.billable).reduce((a, e) => a + e.minutes, 0),
    card: db.prepare('SELECT COALESCE(SUM(u.minutes),0) n FROM hour_card_use u JOIN time_entries te ON te.id=u.time_entry_id WHERE te.customer_id=? AND te.date>=? AND te.date<?').get(c.id, df, dt).n,
    rows: [...groups.values()].map((g) => ({ ...g, notes: [...g.notes].slice(0, 3).join(', ') })).sort((a, b) => b.minutes - a.minutes) };
  const cards = require('./hourcards').forCustomer(c.id);
  cards.active = cards.cards.filter((k) => !k.expired && k.left > 0);
  return { c, month, label: monthLabel(month), up, perDevice, alerts, tickets, closed, upcoming, maint, slaN, slaOk, sla, slaT: SLA.targets(c), time, cards, asOf: today() };
}

function pdf(d) {
  const PDFDocument = require('pdfkit');
  const s = getSettings(), K = require('./cases'), CO = require('./company');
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
  doc.font('Helvetica').fontSize(9).fillColor(MUTED).text([s.company_name, ...CO.lines(s)].filter(Boolean).join('\n'), 50 + W / 2, 30, { width: W / 2, align: 'right' });
  const topY = doc.y;
  const logo = CO.logoFile(s); if (logo) { try { doc.image(logo, 50, 24, { fit: [150, 36] }); } catch (e) { console.error('Logo i rapporten:', e.message); } }
  doc.font('Helvetica-Bold').fontSize(22).fillColor(INK).text('Driftsrapport', 50, Math.max(logo ? 70 : 50, topY + 6));
  doc.font('Helvetica').fontSize(12).fillColor(MUTED).text(`${d.label[0].toUpperCase() + d.label.slice(1)} · ${d.c.name}`);
  doc.fontSize(9).text(`${lib.PACKAGES[d.c.package] || ''}${d.c.no_sla ? ' · uden SLA og oppetidsgaranti' : ''}`);
  // Nøgletal
  const kpi = [[pct(d.up), 'Samlet oppetid'], [String(d.alerts.length), 'Hændelser'], [`${d.tickets.length} / ${d.closed.length}`, 'Sager oprettet / lukket'], [d.c.no_sla ? '–' : `${d.slaOk}/${d.slaN}`, 'Inden for SLA'], [hrs(d.time.minutes), 'Brugt tid']];
  const y0 = doc.y + 16, bw = (W - 4 * 8) / 5;
  kpi.forEach(([n, l], i) => {
    const x = 50 + i * (bw + 8);
    doc.roundedRect(x, y0, bw, 58, 6).fillAndStroke('#f9fafb', LINE);
    doc.font('Helvetica-Bold').fontSize(15).fillColor(i === 0 && d.up != null && d.up < 99 ? '#b45309' : INK).text(n, x + 10, y0 + 10, { width: bw - 20 });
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
  const SL = { met: 'overholdt', ok: 'i gang', warning: 'i gang', breached: 'overskredet', none: '–' };
  h2('Sager oprettet i måneden');
  table([{ t: 'Sag', w: W * 0.16 }, { t: 'Emne', w: W * 0.48 }, { t: 'Status', w: W * 0.2 }, { t: 'SLA', w: W * 0.16 }],
    d.tickets.map((t) => [K.ref(t), t.subject, K.statusLabel(t), SL[t.sla]]), 'Ingen sager i perioden.');
  h2('Lukkede sager');
  table([{ t: 'Sag', w: W * 0.16 }, { t: 'Emne', w: W * 0.44 }, { t: 'Lukket', w: W * 0.14 }, { t: 'Løsningstid', w: W * 0.14 }, { t: 'SLA', w: W * 0.12 }],
    d.closed.map((t) => [K.ref(t), t.subject + (t.close_note ? `\n${String(t.close_note).split('\n')[0].slice(0, 140)}` : ''), fmt(t.resolved_at || t.closed_at), SLA.dur(t.d.resMin), SL[t.sla]]), 'Ingen sager blev lukket i perioden.');
  if (!d.c.no_sla) {
    h2('Svar- og løsningstider');
    table([{ t: 'Incidents i måneden', w: W * 0.4 }, { t: 'Aftalt', w: W * 0.2, a: 'right' }, { t: 'Gennemsnit', w: W * 0.2, a: 'right' }, { t: 'Median', w: W * 0.2, a: 'right' }], [
      ['Første svar', `${num(d.slaT.response)} t`, SLA.dur(d.sla.respAvg), SLA.dur(d.sla.respMed)],
      ['Løst', `${num(d.slaT.resolve)} t`, SLA.dur(d.sla.resAvg), SLA.dur(d.sla.resMed)],
    ], '');
    doc.moveDown(0.4).font('Helvetica').fontSize(9).fillColor(MUTED).text(`Aftalte frister gælder normal prioritet; høj og kritisk prioritet har kortere frister. ${d.sla.slaN ? `${d.sla.slaOk} af ${d.sla.slaN} afgjorte incidents blev løst inden for fristen.` : 'Ingen afgjorte incidents i perioden.'}`, 50, doc.y, { width: W });
  }
  h2('Brugt tid');
  table([{ t: 'Sag / arbejde', w: W * 0.6 }, { t: 'Timer', w: W * 0.2, a: 'right', b: true }, { t: 'Fakturerbar', w: W * 0.2, a: 'right' }],
    [...d.time.rows.map((g) => [g.label + (g.notes ? `\n${g.notes}` : ''), hrs(g.minutes), hrs(g.billable)]), ...(d.time.rows.length > 1 ? [['I alt', hrs(d.time.minutes), hrs(d.time.billable)]] : [])], 'Ingen registreret tid i perioden.');
  if (d.time.card) doc.moveDown(0.4).font('Helvetica').fontSize(9).fillColor(MUTED).text(`${hrs(d.time.card)} af tiden er trukket fra klippekort.`, 50, doc.y, { width: W });
  if (d.cards.cards.length) {
    h2(`Klippekort (saldo pr. ${fmt(d.asOf)})`);
    table([{ t: 'Kort', w: W * 0.4 }, { t: 'Timer', w: W * 0.15, a: 'right' }, { t: 'Brugt', w: W * 0.15, a: 'right' }, { t: 'Tilbage', w: W * 0.15, a: 'right', b: true }, { t: 'Udløber', w: W * 0.15, a: 'right' }],
      d.cards.cards.filter((k) => !k.expired || k.left > 0).slice(0, 10).map((k) => [k.name, num(k.hours), num(k.used), k.expired ? 'udløbet' : num(k.left), k.expires_on ? fmt(k.expires_on) : '–']), '');
    if (d.cards.pending > 0) doc.moveDown(0.4).font('Helvetica').fontSize(9).fillColor(MUTED).text(`${num(d.cards.pending)} timer er endnu ikke trukket. Forventet saldo efter næste faktura: ${num(d.cards.est)} timer.`, 50, doc.y, { width: W });
  }
  if (d.upcoming.length) {
    h2('Kommende fornyelser og udløb');
    table([{ t: 'Hvad', w: W * 0.55 }, { t: 'Type', w: W * 0.2 }, { t: 'Udløber', w: W * 0.25 }],
      d.upcoming.map((u) => [u.name, u.type, u.daysLeft >= 0 ? `${fmt(u.date)} (${u.daysLeft} dage)` : `udløbet ${fmt(u.date)}`]), '');
  }
  // Sidefod på alle sider
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i); doc.page.margins.bottom = 0;
    doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(`${s.company_name || ''}${s.company_cvr ? ` · CVR ${s.company_cvr}` : ''} · Driftsrapport ${d.label} · side ${i + 1} af ${range.count}`, 50, doc.page.height - 40, { width: W, align: 'center', lineBreak: false });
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
    text: `Hej${c.contact_name ? ' ' + c.contact_name.split(' ')[0] : ''}\n\nHer er driftsrapporten for jeres netværk for ${monthLabel(month)}. Den viser oppetid, hændelser og sager i måneden, svar- og løsningstider, brugt tid, klippekort og det, der snart skal fornyes.\n\nHar I spørgsmål, så svar bare på denne mail.\n\nVenlig hilsen\n${s.company_name || 'Din IT-partner'}` });
  return { ok: r !== null, why: r === null ? 'Mailen kunne ikke sendes. Se mailloggen under Indstillinger.' : '' };
}
// Kunder med report_mail=2 får rapporten for fakturaens måned, når fakturaen er sendt (Dinero eller markeret som sendt).
// Er fakturaen bogført, hentes den som PDF og vedhæftes samme mail, medmindre Numina allerede har sendt den til kunden.
async function sendWithInvoice(invoiceId) {
  const inv = db.prepare('SELECT * FROM invoices WHERE id=?').get(invoiceId);
  if (!inv || inv.report_sent_at || !['exported', 'paid'].includes(inv.status) || !/^\d{4}-\d{2}$/.test(inv.period || '')) return null;
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(inv.customer_id);
  const mail = require('./mail'), s = getSettings();
  if (!c || c.report_mail !== 2 || !c.email || !mail.on()) return null;
  db.prepare("UPDATE invoices SET report_sent_at=datetime('now') WHERE id=?").run(inv.id); // før afsendelse, så to klik ikke giver to mails
  let invPdf = null;
  if (inv.dinero_guid && inv.dinero_ref && !inv.mailed_at) { try { invPdf = await require('./billing').pdfOf(inv); } catch (e) { console.error('Faktura-PDF:', e.message); } }
  const att = [{ filename: fileName(c, inv.period), content: await pdf(data(c, inv.period)), contentType: 'application/pdf' }];
  if (invPdf) att.unshift({ filename: `faktura-${inv.dinero_ref && inv.dinero_ref !== 'bogført' ? inv.dinero_ref : inv.id}.pdf`, content: invPdf, contentType: 'application/pdf' });
  const label = monthLabel(inv.period);
  const r = await mail.send({ to: c.email, subject: invPdf ? `Faktura og driftsrapport for ${label}` : `Driftsrapport for ${label}`, attachments: att,
    text: `Hej${c.contact_name ? ' ' + c.contact_name.split(' ')[0] : ''}\n\n${invPdf ? `Her er fakturaen for ${label} og driftsrapporten for samme måned.` : `Her er driftsrapporten for ${label}. Fakturaen for måneden får I for sig.`} Rapporten viser oppetid, hændelser, sager, brugt tid, klippekort og det, der snart skal fornyes.\n\nHar I spørgsmål, så svar bare på denne mail.\n\nVenlig hilsen\n${s.company_name || 'Din IT-partner'}` });
  if (r === null) db.prepare('UPDATE invoices SET report_sent_at=NULL WHERE id=?').run(inv.id);
  return { ok: r !== null, invoice: !!invPdf };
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

module.exports = { data, pdf, fileName, sendFor, sendWithInvoice, runMonthly, tick, prevMonth, monthLabel };
