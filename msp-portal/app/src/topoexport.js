// Eksport af topologitegningen (fanen Topologi under kunden) som PDF (pdfkit) og Visio (.vsdx, bygget her uden ekstra pakker).
// Tegningen sender kun placeringen af de knuder, der er synlige (sammenklappede grene er skjult); navne, status og
// forbindelser læses fra databasen via topology.graph(), så eksporten altid viser portalens egne data.
const zlib = require('zlib');

const W = 176, H = 56; // samme kassestørrelse som i tegningen (views/partials/topo.ejs)
const TYPE = { gateway: 'Gateway', firewall: 'Firewall', switch: 'Switch', ap: 'Access point', server: 'Server', nas: 'NAS', printer: 'Printer', camera: 'Kamera', ups: 'UPS', phone: 'Telefon',
  nvr: 'NVR', doorbell: 'Dørklokke', sensor: 'Sensor', chime: 'Chime', viewer: 'Viewport', light: 'Lys', other: 'Enhed' };
const COLOR = { online: '#1a7f37', offline: '#cf222e', pme: '#b7791f', unknown: '#8b94a7', inet: '#1f6feb' };

// Synlige knuder med placering og kanterne mellem dem. hidden: { id: antal skjulte under knuden }
// routes: { barnets id: [[x, y], …] } som tegnet i browseren (knæk og samleskinner); ellers et almindeligt knæk
function scene(g, pos, hidden = {}, routes = {}) {
  const all = [{ ...g.inet, type: 'inet', status: 'inet' }, ...g.nodes];
  const items = [];
  for (const n of all) {
    const p = pos[String(n.id)];
    if (!Array.isArray(p) || !p.every((x) => Number.isFinite(Number(x)))) continue;
    items.push({ ...n, x: Number(p[0]), y: Number(p[1]), hidden: Number(hidden[String(n.id)]) || 0 });
  }
  const byId = new Map(items.map((n) => [String(n.id), n]));
  const okRoute = (r) => Array.isArray(r) && r.length >= 2 && r.length <= 12 && r.every((p) => Array.isArray(p) && p.length === 2 && p.every((v) => Number.isFinite(Number(v))));
  const edges = items.filter((n) => n.parent != null && byId.has(String(n.parent))).map((n) => {
    const r = routes[String(n.id)];
    return { from: byId.get(String(n.parent)), to: n, label: n.link || null, pts: okRoute(r) ? r.map((p) => [Number(p[0]), Number(p[1])]) : null };
  });
  const minX = Math.min(...items.map((n) => n.x)), minY = Math.min(...items.map((n) => n.y));
  for (const n of items) { n.x -= minX; n.y -= minY; }
  for (const e of edges) e.pts = e.pts ? e.pts.map(([x, y]) => [x - minX, y - minY]) : elbow(e.from, e.to);
  const width = Math.max(...items.map((n) => n.x)) + W, height = Math.max(...items.map((n) => n.y)) + H;
  return { items, edges, width, height };
}
const color = (n) => (n.type === 'inet' ? COLOR.inet : n.pme ? COLOR.pme : COLOR[n.status] || COLOR.unknown);
const sub = (n) => (n.type === 'inet' ? n.ip || '' : [n.ip, n.model].filter(Boolean).join(' · '));
const title = (n) => n.name + (n.hidden ? `  (+${n.hidden})` : '');
// Knæk-linje fra forælderens bund til barnets top
function elbow(a, b) {
  const x1 = a.x + W / 2, y1 = a.y + H, x2 = b.x + W / 2, y2 = b.y;
  const my = y2 > y1 ? y1 + Math.min(32, (y2 - y1) / 2) : (y1 + y2) / 2;
  return [[x1, y1], [x1, my], [x2, my], [x2, y2]];
}

// ---------- PDF ----------
function pdf(g, pos, hidden, routes, head) {
  const PDFDocument = require('pdfkit');
  const s = scene(g, pos, hidden, routes);
  if (!s.items.length) throw new Error('Tegningen er tom.');
  const M = 36, top = 46;
  const pw = Math.max(842, s.width + 2 * M), ph = Math.max(595, s.height + top + 2 * M);
  const k = Math.min(1, 14000 / pw, 14000 / ph); // PDF-sider kan højst være 200 tommer
  const doc = new PDFDocument({ size: [pw * k, ph * k], margin: 0, info: { Title: head, Creator: 'MSP-portal' } });
  const bufs = []; doc.on('data', (b) => bufs.push(b));
  const done = new Promise((r) => doc.on('end', () => r(Buffer.concat(bufs))));
  const txt = (t) => String(t || '').replace(/↔/g, '-').replace(/[^\x20-\x7e\xa0-\xff]/g, '');
  doc.scale(k);
  doc.font('Helvetica-Bold').fontSize(14).fillColor('#1d2433').text(txt(head), M, M - 10);
  doc.font('Helvetica').fontSize(8).fillColor('#6b7385').text(new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC', M, M + 8);
  const ox = M, oy = M + top;
  for (const e of s.edges) {
    const pts = e.pts, end = pts[pts.length - 1];
    doc.moveTo(ox + pts[0][0], oy + pts[0][1]); for (const p of pts.slice(1)) doc.lineTo(ox + p[0], oy + p[1]);
    doc.lineWidth(1.2).strokeColor(e.to.status === 'offline' ? COLOR.offline : '#9aa4b5');
    if (e.to.status === 'offline') doc.dash(4, { space: 3 }); doc.stroke(); doc.undash();
    if (e.label) doc.font('Helvetica').fontSize(7).fillColor('#6b7385').text(txt(e.label), ox + end[0] + 4, oy + end[1] - 11, { lineBreak: false });
  }
  for (const n of s.items) {
    const x = ox + n.x, y = oy + n.y;
    doc.roundedRect(x, y, W, H, 6).lineWidth(1).fillAndStroke('#ffffff', n.type === 'inet' ? COLOR.inet : '#cfd6e2');
    doc.rect(x, y + 6, 4, H - 12).fill(color(n));
    doc.font('Helvetica').fontSize(7).fillColor('#6b7385').text(txt(n.type === 'inet' ? '' : TYPE[n.type] || n.type), x + 12, y + 7, { width: W - 18, lineBreak: false, ellipsis: true });
    doc.font('Helvetica-Bold').fontSize(9.5).fillColor('#1d2433').text(txt(title(n)), x + 12, y + 18, { width: W - 18, lineBreak: false, ellipsis: true });
    doc.font('Helvetica').fontSize(7.5).fillColor('#6b7385').text(txt(sub(n)), x + 12, y + 33, { width: W - 18, lineBreak: false, ellipsis: true });
  }
  doc.end();
  return done;
}

// ---------- Visio (.vsdx) ----------
const esc = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const NS = 'xmlns="http://schemas.microsoft.com/office/visio/2012/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xml:space="preserve"';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const cell = (n, v, f, u) => `<Cell N="${n}" V="${esc(v)}"${f ? ` F="${esc(f)}"` : ''}${u ? ` U="${u}"` : ''}/>`;
const num = (v) => Number(v.toFixed(6));

function vsdx(g, pos, hidden, head) {
  const s = scene(g, pos, hidden);
  if (!s.items.length) throw new Error('Tegningen er tom.');
  const IN = 96, M = 0.5; // 96 px pr. tomme, ½ tomme margen
  const PW = num(s.width / IN + 2 * M), PH = num(s.height / IN + 2 * M);
  const X = (px) => num(px / IN + M), Y = (px) => num(PH - (px / IN + M)); // Visio: y opad
  const shapes = [], connects = [], sid = new Map();
  let id = 1;
  for (const n of s.items) {
    const me = id++; sid.set(String(n.id), me);
    const w = num(W / IN), h = num(H / IN);
    const props = [['Type', n.type === 'inet' ? 'Internet' : TYPE[n.type] || n.type], ['IP', n.ip], ['MAC', n.mac], ['Model', n.model], ['Producent', n.vendor], ['Serienummer', n.serial], ['Status', n.status === 'inet' ? '' : n.status], ['Placering', n.location]]
      .filter(([, v]) => v).map(([k, v], i) => `<Row N="${k}">${cell('Label', k)}${cell('Value', v, null, 'STR')}${cell('Type', 0)}${cell('SortKey', String(i))}</Row>`).join('');
    shapes.push(`<Shape ID="${me}" NameU="${esc(n.name)}" Name="${esc(n.name)}" Type="Shape" LineStyle="0" FillStyle="0" TextStyle="0">`
      + cell('PinX', X(n.x + W / 2)) + cell('PinY', Y(n.y + H / 2)) + cell('Width', w) + cell('Height', h) + cell('LocPinX', num(w / 2), 'Width*0.5') + cell('LocPinY', num(h / 2), 'Height*0.5')
      + cell('LineColor', color(n)) + cell('LineWeight', 0.02) + cell('FillForegnd', '#FFFFFF') + cell('Rounding', 0.06) + cell('VerticalAlign', 1)
      + `<Section N="Character"><Row IX="0">${cell('Color', '#1D2433')}${cell('Size', 0.1111)}</Row></Section>`
      + (props ? `<Section N="Property">${props}</Section>` : '')
      + `<Section N="Geometry" IX="0">${cell('NoFill', 0)}${cell('NoLine', 0)}`
      + [[0, 0], [1, 0], [1, 1], [0, 1], [0, 0]].map(([gx, gy], i) => `<Row T="${i ? 'RelLineTo' : 'RelMoveTo'}" IX="${i + 1}">${cell('X', gx)}${cell('Y', gy)}</Row>`).join('')
      + `</Section><Text>${esc(title(n))}\n${esc(sub(n))}</Text></Shape>`);
  }
  for (const e of s.edges) {
    const me = id++, a = sid.get(String(e.from.id)), b = sid.get(String(e.to.id));
    const bx = X(e.from.x + W / 2), by = Y(e.from.y + H), ex = X(e.to.x + W / 2), ey = Y(e.to.y);
    const len = num(Math.hypot(ex - bx, ey - by)) || 0.01;
    shapes.push(`<Shape ID="${me}" NameU="Forbindelse.${me}" Name="Forbindelse.${me}" Type="Shape" LineStyle="0" FillStyle="0" TextStyle="0">`
      + cell('ObjType', 2) + cell('BeginX', bx, '_WALKGLUE(BegTrigger,EndTrigger,WalkPreference)') + cell('BeginY', by, '_WALKGLUE(BegTrigger,EndTrigger,WalkPreference)')
      + cell('EndX', ex, '_WALKGLUE(EndTrigger,BegTrigger,WalkPreference)') + cell('EndY', ey, '_WALKGLUE(EndTrigger,BegTrigger,WalkPreference)')
      + cell('BegTrigger', 2, `_XFTRIGGER(Sheet.${a}!EventXFMod)`) + cell('EndTrigger', 2, `_XFTRIGGER(Sheet.${b}!EventXFMod)`)
      + cell('PinX', num((bx + ex) / 2), '(BeginX+EndX)/2') + cell('PinY', num((by + ey) / 2), '(BeginY+EndY)/2')
      + cell('Width', len, 'SQRT((EndX-BeginX)^2+(EndY-BeginY)^2)') + cell('Height', 0) + cell('Angle', num(Math.atan2(ey - by, ex - bx)), 'ATAN2(EndY-BeginY,EndX-BeginX)')
      + cell('LocPinX', num(len / 2), 'Width*0.5') + cell('LocPinY', 0, 'Height*0.5')
      + cell('LineColor', e.to.status === 'offline' ? COLOR.offline : '#9AA4B5') + cell('LineWeight', 0.0139) + cell('LinePattern', e.to.status === 'offline' ? 2 : 1)
      + `<Section N="Character"><Row IX="0">${cell('Color', '#6B7385')}${cell('Size', 0.0833)}</Row></Section>`
      + `<Section N="Geometry" IX="0">${cell('NoFill', 1)}${cell('NoLine', 0)}<Row T="MoveTo" IX="1">${cell('X', 0, 'Width*0')}${cell('Y', 0, 'Height*0.5')}</Row><Row T="LineTo" IX="2">${cell('X', len, 'Width*1')}${cell('Y', 0, 'Height*0.5')}</Row></Section>`
      + (e.label ? `<Text>${esc(e.label)}</Text>` : '') + '</Shape>');
    connects.push(`<Connect FromSheet="${me}" FromCell="BeginX" FromPart="9" ToSheet="${a}" ToCell="PinX" ToPart="3"/><Connect FromSheet="${me}" FromCell="EndX" FromPart="12" ToSheet="${b}" ToCell="PinX" ToPart="3"/>`);
  }
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const rel = (rels) => `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.map(([i, t, tg]) => `<Relationship Id="${i}" Type="${t}" Target="${tg}"/>`).join('')}</Relationships>`;
  const files = {
    '[Content_Types].xml': `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>`
      + '<Override PartName="/visio/document.xml" ContentType="application/vnd.ms-visio.drawing.main+xml"/><Override PartName="/visio/pages/pages.xml" ContentType="application/vnd.ms-visio.pages+xml"/>'
      + '<Override PartName="/visio/pages/page1.xml" ContentType="application/vnd.ms-visio.page+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
      + '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>',
    '_rels/.rels': rel([['rId1', 'http://schemas.microsoft.com/visio/2010/relationships/document', 'visio/document.xml'], ['rId2', 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties', 'docProps/core.xml'],
      ['rId3', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties', 'docProps/app.xml']]),
    'docProps/core.xml': `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(head)}</dc:title><dc:creator>MSP-portal</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created></cp:coreProperties>`,
    'docProps/app.xml': `${XML}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Microsoft Visio</Application><Template></Template></Properties>`,
    'visio/_rels/document.xml.rels': rel([['rId1', 'http://schemas.microsoft.com/visio/2010/relationships/pages', 'pages/pages.xml']]),
    'visio/document.xml': `${XML}<VisioDocument ${NS}><DocumentSettings TopPage="0" DefaultTextStyle="0" DefaultLineStyle="0" DefaultFillStyle="0" DefaultGuideStyle="0"/>`
      + `<StyleSheets><StyleSheet ID="0" NameU="No Style" Name="No Style">${cell('EnableLineProps', 1)}${cell('EnableFillProps', 1)}${cell('EnableTextProps', 1)}${cell('HideForApply', 0)}`
      + `${cell('LineWeight', 0.01041666666666667)}${cell('LineColor', 0)}${cell('LinePattern', 1)}${cell('Rounding', 0)}${cell('FillForegnd', 1)}${cell('FillBkgnd', 0)}${cell('FillPattern', 1)}`
      + `${cell('VerticalAlign', 1)}${cell('LeftMargin', 0.1)}${cell('RightMargin', 0.1)}${cell('TopMargin', 0.05)}${cell('BottomMargin', 0.05)}`
      + `<Section N="Character"><Row IX="0">${cell('Color', 0)}${cell('Size', 0.1666666666666667)}</Row></Section><Section N="Paragraph"><Row IX="0">${cell('HorzAlign', 1)}</Row></Section></StyleSheet></StyleSheets></VisioDocument>`,
    'visio/pages/_rels/pages.xml.rels': rel([['rId1', 'http://schemas.microsoft.com/visio/2010/relationships/page', 'page1.xml']]),
    'visio/pages/pages.xml': `${XML}<Pages ${NS}><Page ID="0" NameU="Topologi" Name="Topologi"><PageSheet LineStyle="0" FillStyle="0" TextStyle="0">${cell('PageWidth', PW, null, 'IN')}${cell('PageHeight', PH, null, 'IN')}`
      + `${cell('PageScale', 1, null, 'IN_F')}${cell('DrawingScale', 1, null, 'IN_F')}${cell('DrawingSizeType', 3)}${cell('DrawingScaleType', 0)}</PageSheet><Rel r:id="rId1"/></Page></Pages>`,
    'visio/pages/page1.xml': `${XML}<PageContents ${NS}><Shapes>${shapes.join('')}</Shapes>${connects.length ? `<Connects>${connects.join('')}</Connects>` : ''}</PageContents>`,
  };
  return zip(files);
}

// Lille ZIP-skriver (deflate), nok til en Office-pakke
function zip(files) {
  const local = [], central = [];
  let off = 0;
  const d = new Date(), time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const [name, content] of Object.entries(files)) {
    const raw = Buffer.from(content, 'utf8'), comp = zlib.deflateRawSync(raw), crc = zlib.crc32(raw), nb = Buffer.from(name, 'utf8');
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8); h.writeUInt16LE(time, 10); h.writeUInt16LE(date, 12);
    h.writeUInt32LE(crc >>> 0, 14); h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(raw.length, 22); h.writeUInt16LE(nb.length, 26); h.writeUInt16LE(0, 28);
    local.push(h, nb, comp);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10); c.writeUInt16LE(time, 12); c.writeUInt16LE(date, 14);
    c.writeUInt32LE(crc >>> 0, 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(raw.length, 24); c.writeUInt16LE(nb.length, 28); c.writeUInt32LE(off, 42);
    central.push(c, nb);
    off += 30 + nb.length + comp.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(central.length / 2, 8); e.writeUInt16LE(central.length / 2, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...local, cd, e]);
}

module.exports = { pdf, vsdx, scene, W, H };
