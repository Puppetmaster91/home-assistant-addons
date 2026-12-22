// Tilbud og fakturaer som PDF (pdfkit, ingen browser) i virksomhedens eget design. Udseende og faste tekster ligger i
// settings doc_* og rettes under Indstillinger → Firma → Tilbud og fakturaer. Kostpris og avance må aldrig med her.
const { db, getSettings, setSetting } = require('./db');
const lib = require('./lib');
const CO = require('./company');

// Betingelserne låses på tilbuddet, når det sendes, så en senere rettelse ikke ændrer det, kunden har sagt ja til
if (!db.prepare('PRAGMA table_info(quotes)').all().some((c) => c.name === 'terms')) db.exec('ALTER TABLE quotes ADD COLUMN terms TEXT');

const STYLES = { modern: 'Moderne (farvet top)', classic: 'Klassisk (brevpapir)', minimal: 'Enkel (kun en farvet streg)' };
const FONTS = { sans: 'Uden fødder (Helvetica)', serif: 'Med fødder (Times)' };
const SIDES = { left: 'Venstre', right: 'Højre' };
const SIZES = { s: 'Lille', m: 'Mellem', l: 'Stor' };
const DEFAULTS = { style: 'modern', color: '#2563eb', font: 'sans', logo_side: 'left', logo_size: 'm', prices: '1', sign: '0', mail_pdf: '1', quote_intro: '', quote_terms: '', invoice_text: '', footer: '' };
const CHOICES = { style: STYLES, font: FONTS, logo_side: SIDES, logo_size: SIZES };
const FLAGS = ['prices', 'sign', 'mail_pdf'];
const TEXTS = { quote_intro: 1500, quote_terms: 6000, invoice_text: 1500, footer: 200 };

const design = (s = getSettings()) => Object.fromEntries(Object.entries(DEFAULTS).map(([k, d]) => [k, s[`doc_${k}`] ?? d]));
// Formularens felter renset; ugyldige valg falder tilbage til det nuværende. Skjult 0 + flueben 1 giver en liste: tag den sidste
function clean(b, cur = design()) {
  const d = { ...cur }, v = (k) => [].concat(b[k]).pop();
  for (const [k, opts] of Object.entries(CHOICES)) if (Object.hasOwn(opts, v(k) ?? '')) d[k] = v(k);
  if (/^#[0-9a-f]{6}$/i.test(v('color') ?? '')) d.color = v('color').toLowerCase();
  for (const k of FLAGS) if (b[k] !== undefined) d[k] = v(k) === '1' ? '1' : '0';
  for (const [k, max] of Object.entries(TEXTS)) if (b[k] !== undefined) d[k] = String(v(k)).replace(/\r\n?/g, '\n').trim().slice(0, max);
  return d;
}
function save(b) { for (const [k, v] of Object.entries(clean(b))) setSetting(`doc_${k}`, v); }
// Et sendt eller besvaret tilbud har sine egne betingelser; en kladde følger indstillingerne
const termsOf = (q) => (q.status === 'draft' || q.terms == null ? design().quote_terms : q.terms);
const lockTerms = (id) => db.prepare('UPDATE quotes SET terms=? WHERE id=?').run(design().quote_terms, id);

// ---------- Tegning ----------
const INK = '#111827', MUTED = '#5b6472', LINE = '#dfe3ea';
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lum = (h) => { const [r, g, b] = rgb(h).map((c) => { const x = c / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const onColor = (h) => (lum(h) > 0.4 ? INK : '#ffffff');
const tint = (h, k) => '#' + rgb(h).map((c) => Math.round(c + (255 - c) * k).toString(16).padStart(2, '0')).join('');
// Lyse farver er ulæselige som tekst på hvidt papir
const asText = (h) => (lum(h) > 0.4 ? INK : h);
// PDF'ens indbyggede skrifter kan kun Windows-1252; andre tegn forenkles eller udelades
const EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
const safe = (t) => [...String(t ?? '').normalize('NFC').replace(/[\u2212\u2010\u2011]/g, '-').replace(/[\u202f\u2009]/g, ' ').replace(/\t/g, '  ').replace(/[ŁłĐđıİ]/g, (c) => ({ Ł: 'L', ł: 'l', Đ: 'D', đ: 'd', ı: 'i', İ: 'I' })[c])].map((c) => {
  const ok = (x) => x === '\n' || (x >= ' ' && x <= '~') || (x >= '\u00a0' && x <= '\u00ff') || EXTRA.includes(x);
  return ok(c) ? c : [...c.normalize('NFKD')].filter(ok).join('');
}).join('');
const n = (v) => String(Math.round(Number(v) * 100) / 100).replace('.', ',');

// m: { kind, no, title, to: [linjer], meta: [[navn, værdi]], intro, cols, rows: [{ cells, sub, indent }], sums: [[navn, beløb, fed]], notes: [], terms, sign, watermark }
function render(m, d = design()) {
  const PDFDocument = require('pdfkit'), s = getSettings(), info = CO.info(s);
  const [F, B] = d.font === 'serif' ? ['Times-Roman', 'Times-Bold'] : ['Helvetica', 'Helvetica-Bold'];
  const doc = new PDFDocument({ size: 'A4', margins: { top: 50, left: 50, right: 50, bottom: 0 }, bufferPages: true, info: { Title: safe(`${m.kind} ${m.no}`), Author: safe(info.name || 'MSP-portal') } });
  const chunks = []; doc.on('data', (b) => chunks.push(b));
  const done = new Promise((ok, bad) => { doc.on('end', () => ok(Buffer.concat(chunks))); doc.on('error', bad); });
  const X = 50, PW = doc.page.width, W = PW - 100, END = doc.page.height - 70, accent = asText(d.color), modern = d.style === 'modern', classic = d.style === 'classic';
  const put = (t, x, y, o = {}) => { doc.font(o.b ? B : F).fontSize(o.s || 10).fillColor(o.c || INK).text(safe(t), x, y, { width: o.w || W, align: o.a || 'left', lineGap: o.g ?? 1.5 }); return doc.y; };
  const high = (t, o = {}) => doc.font(o.b ? B : F).fontSize(o.s || 10).heightOfString(safe(t), { width: o.w || W, lineGap: o.g ?? 1.5 });
  const page = () => { doc.addPage(); if (modern) doc.rect(0, 0, PW, 6).fill(d.color); doc.y = 46; };
  const ensure = (h) => { if (doc.y + h > END) page(); };
  // Længere tekst i afsnit, så den kan deles over flere sider
  const prose = (t, o = {}) => { for (const p of String(t).split('\n')) { if (!p.trim()) { doc.y += 6; continue; }
    const words = p.split(' '); let part = '';
    for (const w of words) { const next = part ? part + ' ' + w : w; if (high(next, o) > 160) { ensure(high(part, o)); put(part, X, doc.y, o); part = w; } else part = next; }
    ensure(high(part, o)); put(part, X, doc.y, o); } };

  // Top: logo i den ene side, titel eller afsender i den anden
  const lh = { s: 32, m: 46, l: 66 }[d.logo_size] || 46, lw = { s: 130, m: 180, l: 230 }[d.logo_size] || 180, left = d.logo_side !== 'right';
  const logoAt = (y, h, chip) => {
    const file = CO.logoFile(s); if (!file) return 0;
    try {
      const im = doc.openImage(file), k = Math.min(lw / im.width, h / im.height), w = im.width * k, hh = im.height * k, x = left ? X : PW - X - w;
      if (chip) doc.roundedRect(x - 10, y + (h - hh) / 2 - 8, w + 20, hh + 16, 6).fill('#ffffff');
      doc.image(im, x, y + (h - hh) / 2, { width: w, height: hh }); return w;
    } catch (e) { console.error('Logo på dokument:', e.message); return 0; }
  };
  const sender = [info.name, ...CO.lines(s)].filter(Boolean), half = W / 2 - 10, away = left ? 'right' : 'left', ax = left ? X + half + 20 : X;
  if (modern) {
    const h = Math.max(104, lh + 48), ink = onColor(d.color);
    doc.rect(0, 0, PW, h).fill(d.color);
    if (!logoAt((h - lh) / 2, lh, true)) put(info.name, left ? X : ax === X ? X + half + 20 : X, h / 2 - 9, { b: 1, s: 16, c: ink, w: half, a: left ? 'left' : 'right' });
    put(m.kind.toUpperCase(), ax, h / 2 - 25, { b: 1, s: 25, c: ink, w: half, a: away }); put(m.no, ax, h / 2 + 7, { s: 12, c: ink, w: half, a: away });
    doc.y = h + 26;
  } else {
    const top = classic ? 46 : 52;
    if (!classic) doc.rect(X, 34, 46, 4).fill(d.color);
    const w = logoAt(top, lh, false);
    if (!w) put(info.name, left ? X : X + half + 20, top + 6, { b: 1, s: 17, c: accent, w: half, a: left ? 'left' : 'right' });
    let y = put(info.name, ax, top, { b: 1, s: 10, w: half, a: away });
    for (const l of CO.lines(s)) y = put(l, ax, y, { s: 9, c: MUTED, w: half, a: away });
    y = Math.max(y, top + lh) + 16;
    if (classic) { doc.moveTo(X, y).lineTo(X + W, y).strokeColor(d.color).lineWidth(1.2).stroke(); y += 18; }
    put(m.kind, X, y, { b: 1, s: classic ? 22 : 28, c: accent, w: W * 0.6 }); put(m.no, X + W * 0.6, y + (classic ? 7 : 12), { s: 12, c: MUTED, w: W * 0.4, a: 'right' });
    doc.y = y + (classic ? 40 : 50);
  }
  // Modtager til venstre, datoer til højre
  const y0 = doc.y, lab = (t, x, y, w) => put(t.toUpperCase(), x, y, { b: 1, s: 7.5, c: MUTED, w });
  let yl = lab('Til', X, y0, half) + 2; m.to.filter(Boolean).forEach((t, i) => { yl = put(t, X, yl, { b: i === 0, s: i === 0 ? 11.5 : 9.5, c: i === 0 ? INK : MUTED, w: half }); });
  let yr = y0; const mx = X + W - 210;
  for (const [k, v] of m.meta.filter((x) => x[1])) { const hh = Math.max(high(k, { s: 9.5, w: 95 }), high(v, { s: 9.5, w: 110, b: 1 })); put(k, mx, yr, { s: 9.5, c: MUTED, w: 95 }); put(v, mx + 100, yr, { s: 9.5, b: 1, w: 110, a: 'right' }); yr += hh + 3; }
  if (modern) { yr += 8; yr = lab('Fra', mx, yr, 210) + 2; for (const [i, l] of sender.entries()) yr = put(l, mx, yr, { s: i ? 8.5 : 9.5, b: !i, c: i ? MUTED : INK, w: 210 }); }
  doc.y = Math.max(yl, yr) + 20;
  if (m.watermark) { const y = doc.y; doc.roundedRect(X, y, W, 24, 4).fill('#fff4d6'); put(m.watermark, X + 10, y + 7, { b: 1, s: 9.5, c: '#7a4b00', w: W - 20 }); doc.y = y + 36; }
  if (m.title) { ensure(40); put(m.title, X, doc.y, { b: 1, s: 15, c: modern ? INK : accent }); doc.y += 6; }
  if (m.intro) { prose(m.intro, { s: 10, g: 2.5 }); doc.y += 6; }

  // Linjer
  const cols = m.cols.map((c) => ({ ...c, w: c.w * W })), pad = modern ? 8 : 0;
  const head = () => {
    const y = doc.y + 4, hc = modern ? onColor(d.color) : MUTED; let x = X;
    if (modern) doc.roundedRect(X, y, W, 22, 3).fill(d.color);
    for (const c of cols) { put(c.t, x + pad, y + 7, { b: 1, s: 8.5, c: hc, w: c.w - pad * 2, a: c.a }); x += c.w; }
    doc.y = y + 26; if (!modern) doc.moveTo(X, doc.y - 4).lineTo(X + W, doc.y - 4).strokeColor(classic ? INK : d.color).lineWidth(classic ? 0.8 : 1.4).stroke();
  };
  ensure(80); head();
  m.rows.forEach((r) => {
    const c0 = cols[0], ind = r.indent ? 14 : 0, tw = c0.w - pad * 2 - ind;
    const h = Math.max(high(r.cells[0], { s: 9.5, w: tw }) + (r.sub ? high(r.sub, { s: 8, w: tw }) : 0), ...r.cells.slice(1).map((t, i) => high(t, { s: 9.5, w: cols[i + 1].w - pad * 2 }))) + 11;
    if (doc.y + h > END) { page(); head(); }
    const y = doc.y; let x = X;
    if (modern && r.band) doc.rect(X, y, W, h).fill(tint(d.color, 0.94));
    r.cells.forEach((t, i) => { const e = put(t, x + pad + (i ? 0 : ind), y + 5, { s: 9.5, c: r.indent && !i ? MUTED : INK, w: (i ? cols[i].w : c0.w - ind) - pad * 2, a: cols[i].a }); if (!i && r.sub) put(r.sub, x + pad + ind, e, { s: 8, c: MUTED, w: tw }); x += cols[i].w; });
    doc.y = y + h; if (!modern) doc.moveTo(X, doc.y).lineTo(X + W, doc.y).strokeColor(LINE).lineWidth(0.5).stroke();
  });
  // Totaler: holdes samlet på én side
  const sw = 270, sx = X + W - sw; ensure(m.sums.length * 24 + 14); doc.y += 12;
  for (const [k, v, big] of m.sums) {
    const y = doc.y, box = big && modern;
    if (box) doc.roundedRect(sx, y, sw, 26, 4).fill(d.color); else if (big) doc.moveTo(sx, y).lineTo(sx + sw, y).strokeColor(classic ? INK : d.color).lineWidth(1).stroke();
    const c = box ? onColor(d.color) : big ? accent : INK, o = { b: big, s: big ? 11.5 : 9.5, c };
    put(k, sx + 8, y + (big ? 7 : 4), { ...o, w: sw * 0.56 }); put(v, sx + sw * 0.5, y + (big ? 7 : 4), { ...o, w: sw * 0.5 - 8, a: 'right' });
    doc.y = y + (big ? 30 : 19);
  }
  doc.y += 10;
  for (const t of m.notes.filter(Boolean)) { prose(t, { s: 9, c: MUTED }); doc.y += 5; }
  if (m.pay) { const h = high(m.pay, { s: 10, w: W - 24 }) + 34; ensure(h); const y = doc.y + 4; doc.roundedRect(X, y, W, h - 6, 5).fill(modern ? tint(d.color, 0.92) : '#f4f6f9'); put('Betaling', X + 12, y + 8, { b: 1, s: 9.5, c: accent, w: W - 24 }); put(m.pay, X + 12, y + 21, { s: 10, w: W - 24 }); doc.y = y + h + 4; }
  if (m.text) { doc.y += 4; prose(m.text, { s: 9.5, g: 2 }); }
  if (m.terms) { ensure(50); doc.y += 10; put('Betingelser', X, doc.y, { b: 1, s: 11, c: accent }); doc.y += 3; prose(m.terms, { s: 8.5, c: MUTED, g: 2 }); }
  if (m.accepted) { ensure(36); doc.y += 12; const y = doc.y; doc.roundedRect(X, y, W, 26, 4).fill('#e3f6e8'); put(m.accepted, X + 10, y + 8, { b: 1, s: 9.5, c: '#0f5323', w: W - 20 }); doc.y = y + 32; }
  if (m.sign) { ensure(62); const y = doc.y + 40, w = (W - 40) / 3; ['Dato', 'Navn', 'Underskrift'].forEach((t, i) => { const x = X + i * (w + 20); doc.moveTo(x, y).lineTo(x + w, y).strokeColor(MUTED).lineWidth(0.7).stroke(); put(t, x, y + 4, { s: 8.5, c: MUTED, w }); }); doc.y = y + 20; }
  // Bund på alle sider
  const rg = doc.bufferedPageRange(), foot = d.footer || [info.name, info.cvr && `CVR ${info.cvr}`, info.contact].filter(Boolean).join(' · ');
  for (let i = 0; i < rg.count; i++) {
    doc.switchToPage(i); const y = doc.page.height - 44;
    doc.moveTo(X, y - 8).lineTo(X + W, y - 8).strokeColor(modern ? d.color : LINE).lineWidth(0.7).stroke();
    doc.font(F).fontSize(8).fillColor(MUTED).text(safe(foot), X, y, { width: W - 80, height: 20, ellipsis: true }); doc.text(`Side ${i + 1} af ${rg.count}`, X + W - 80, y, { width: 80, align: 'right', lineBreak: false });
  }
  doc.end();
  return done;
}

// ---------- Indhold ----------
const day = (v) => (v ? lib.fmtDate(v).split(' ')[0].replace(/,$/, '') : '');
const EXEMPT = 'Der er ikke beregnet moms, da virksomheden ikke er momsregistreret.';
const banded = (rows) => { let b = true; return rows.map((r) => { if (!r.indent) b = !b; return { ...r, band: b }; }); };
const toLines = (c) => (c ? [c.name, c.contact_name && c.contact_name !== c.name ? `Att.: ${c.contact_name}` : '', ...String(c.address || '').split(', '), c.cvr ? `CVR ${c.cvr}` : '', c.person && c.private_no ? `Kundenr. ${c.private_no}` : ''] : []);
const custOf = (id) => (id ? db.prepare('SELECT * FROM customers WHERE id=?').get(id) : null);

function quoteModel(q, lines, d, c = custOf(q.customer_id)) {
  const Q = require('./quotes'), t = Q.totals(lines), ex = lib.vatExempt(), v = lib.vatRate() / 100, full = d.prices === '1', kr = lib.kr;
  const rows = lines.map((l) => { const sum = kr(l.qty * l.unit_price) + (l.kind === 'sub' ? ' /md.' : ''); return { indent: !!l.parent_id, sub: full || l.kind === 'sub' ? Q.kindLabel(l) : '', cells: full ? [l.description, n(l.qty), kr(l.unit_price), sum] : [l.description, n(l.qty)] }; });
  const sums = [];
  if (t.once || !t.monthly) sums.push(...(ex ? [['Engangsbeløb', kr(t.once), true]] : [['Engangsbeløb ekskl. moms', kr(t.once)], [`Moms ${n(v * 100)} %`, kr(t.once * v)], ['Engangsbeløb inkl. moms', kr(t.once * (1 + v)), true]]));
  if (t.monthly) sums.push(...(ex ? [['Pr. måned', kr(t.monthly), true]] : [['Pr. måned ekskl. moms', kr(t.monthly)], ['Pr. måned inkl. moms', kr(t.monthly * (1 + v)), true]]));
  return { kind: 'Tilbud', no: `Nr. ${q.id}`, title: q.title, to: c ? toLines(c) : [q.prospect_name], meta: [['Dato', day(q.sent_at || q.created_at)], ['Gyldigt til', day(q.valid_until)]],
    watermark: Q.needsApproval(q) ? 'Kladde: ikke godkendt internt endnu' : q.status === 'draft' && !q.sample ? 'Kladde' : '', intro: [d.quote_intro, q.notes].filter(Boolean).join('\n\n'),
    cols: full ? [{ t: 'Beskrivelse', w: 0.5 }, { t: 'Antal', w: 0.1, a: 'right' }, { t: 'Stykpris', w: 0.18, a: 'right' }, { t: 'I alt', w: 0.22, a: 'right' }] : [{ t: 'Beskrivelse', w: 0.85 }, { t: 'Antal', w: 0.15, a: 'right' }],
    rows: banded(rows), sums, notes: [ex && EXEMPT, lines.some((l) => l.kind === 'sub' && l.billed !== 'package') && 'Abonnementer faktureres forud fra godkendelsen, indtil de opsiges.', lines.some((l) => l.kind === 'card') && 'Klippekort faktureres på næste faktura. Derefter trækkes vores tid fra kortet.'],
    terms: q.sample ? d.quote_terms : termsOf(q), sign: d.sign === '1' && ['draft', 'sent'].includes(q.status), accepted: q.status === 'accepted' ? `Godkendt${q.decided_name ? ` af ${q.decided_name}` : ''} den ${day(q.decided_at)}` : '' };
}
function invoiceModel(inv, lines, d, c = custOf(inv.customer_id)) {
  const BI = require('./billing'), ex = lib.vatExempt(), v = lib.vatRate() / 100, kr = lib.kr, disc = lines.some((l) => l.discount);
  const booked = inv.dinero_ref && /\d/.test(inv.dinero_ref) ? inv.dinero_ref : '';
  return { kind: 'Faktura', no: booked ? `Nr. ${booked}` : `Ref. ${inv.id}`, to: toLines(c), meta: [['Dato', day(inv.approved_at || inv.created_at)], ['Periode', inv.period], ['Betales senest', day(inv.due_date)]],
    watermark: inv.status === 'draft' ? 'Kladde' : '', cols: [{ t: 'Beskrivelse', w: disc ? 0.4 : 0.48 }, { t: 'Antal', w: 0.15, a: 'right' }, { t: 'Stykpris', w: 0.17, a: 'right' }, ...(disc ? [{ t: 'Rabat', w: 0.1, a: 'right' }] : []), { t: 'Beløb', w: disc ? 0.18 : 0.2, a: 'right' }],
    rows: banded(lines.filter((l) => !l.removed).map((l) => ({ cells: [l.description, `${n(l.qty)} ${l.unit || ''}`.trim(), kr(l.unit_price), ...(disc ? [l.discount ? BI.discountLabel(l) : ''] : []), kr(BI.net(l))] }))),
    sums: ex ? [['I alt', kr(inv.total), true]] : [['Subtotal', kr(inv.total)], [`Moms ${n(v * 100)} %`, kr(inv.total * v)], ['I alt', kr(inv.total * (1 + v)), true]],
    notes: [ex && EXEMPT], pay: CO.info().bank, text: d.invoice_text };
}
const quotePdf = (q) => { const d = design(); return render(quoteModel(q, require('./quotes').lines(q.id), d), d); };
const invoicePdf = (inv) => { const d = design(); return render(invoiceModel(inv, db.prepare('SELECT * FROM invoice_lines WHERE invoice_id=? AND removed=0').all(inv.id), d), d); };
// Eksempel til indstillingerne med ugemte valg fra formularen
function sample(kind, b) {
  const d = clean(b), today = new Date().toISOString().slice(0, 10), later = new Date(Date.now() + 30 * 864e5).toISOString().slice(0, 10);
  const c = { name: 'Eksempel ApS', contact_name: 'Kundens kontaktperson', address: 'Eksempelvej 1, 1234 Eksempelby', cvr: '12345678' };
  if (kind === 'invoice') {
    const lines = [{ description: 'Drift og overvågning, 12 enheder', qty: 1, unit: 'mdr.', unit_price: 1495 }, { description: 'Support: ny printer på kontoret', qty: 1.5, unit: 'timer', unit_price: 850 }, { description: 'Accesspoint', qty: 2, unit: 'stk.', unit_price: 1395, discount: 10, discount_type: 'pct' }];
    return render(invoiceModel({ id: 1001, period: today.slice(0, 7), status: 'approved', total: lines.reduce((a, l) => a + require('./billing').net(l), 0), approved_at: today, due_date: later }, lines, d, c), d);
  }
  const L = (o) => ({ kind: 'once', qty: 1, period_months: 1, ...o });
  return render(quoteModel({ id: 1001, sample: true, status: 'draft', title: 'Nyt netværk til kontoret', created_at: today, valid_until: later, notes: 'Vi har samlet et forslag, der dækker hele kontoret med stabilt trådløst netværk.' },
    [L({ description: 'Accesspoint', qty: 3, unit_price: 1395 }), L({ description: 'UI Care til accesspoint', qty: 3, unit_price: 195, parent_id: 1 }), L({ description: 'Switch med 24 porte og PoE', unit_price: 3995 }), L({ kind: 'hours', description: 'Montering og opsætning', qty: 6, unit_price: 850 }), L({ kind: 'sub', description: 'Drift og overvågning', unit_price: 495 })], d, c), d);
}
const send = (res, buf, name) => res.set({ 'Content-Type': 'application/pdf', 'Content-Disposition': `inline; filename="${name}"`, 'Cache-Control': 'private, no-store' }).send(buf);

module.exports = { STYLES, FONTS, SIDES, SIZES, design, clean, save, termsOf, lockTerms, quotePdf, invoicePdf, sample, send };
