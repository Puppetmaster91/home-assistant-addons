// Alarmer laver incidents, og PME lukker dem. Er enheden oppe igen i et stykke tid, lukkes sagen automatisk.
// Går en enhed op og ned flere gange inden for en periode, laves en problemsag til at finde årsagen,
// og incidents for enheden lukkes ikke automatisk, men knyttes til problemet.
// En åben alarm uden sag får en incident (eller lægges på den åbne alarm-incident for samme enhed).
// Kommer udstyret i planlagt vedligehold (PME), lukkes alarmen og incidenten, og den tæller ikke i SLA.
// Sidder enheden bag en anden enhed, der også er nede (fx kameraer bag en switch), laves der ingen egen sag:
// alarmen lægges på sagen for den øverste enhed, der er nede, og enhederne listes dér (se topology.js).
const { db, audit, getSettings } = require('./db');
const K = require('./cases');
const T = require('./topology');

const acols = db.prepare('PRAGMA table_info(alerts)').all().map((c) => c.name);
if (!acols.includes('ticket_id')) db.exec('ALTER TABLE alerts ADD COLUMN ticket_id INTEGER');
if (!acols.includes('cause_device_id')) db.exec('ALTER TABLE alerts ADD COLUMN cause_device_id INTEGER'); // enheden, der tog denne med sig ned
const tcols = db.prepare('PRAGMA table_info(tickets)').all().map((c) => c.name);
if (!tcols.includes('sla_excluded')) db.exec('ALTER TABLE tickets ADD COLUMN sla_excluded INTEGER NOT NULL DEFAULT 0');

const msg = (id, body) => db.prepare('INSERT INTO ticket_messages(ticket_id,user_id,body,internal) VALUES (?,?,?,1)').run(id, null, body);
const isOpen = (t) => t && !K.isClosed(t);
const local = (sql) => (sql ? new Date(String(sql).replace(' ', 'T') + (String(sql).includes('Z') ? '' : 'Z')).toLocaleString('da-DK', { timeZone: process.env.TZ || 'Europe/Copenhagen', dateStyle: 'short', timeStyle: 'short' }) : '');
function opts() {
  const s = getSettings(), n = (k, d, lo, hi) => Math.min(hi, Math.max(lo, Number(s[k]) || d));
  return { autoclose: s.autoclose_enabled !== '0', wait: n('autoclose_minutes', 15, 1, 1440), flaps: n('flap_count', 3, 2, 50), hours: n('flap_hours', 24, 1, 720), problems: s.problem_enabled !== '0' };
}
const openProblem = (deviceId) => db.prepare(`SELECT * FROM tickets WHERE kind='problem' AND problem_device_id=? AND status NOT IN ${K.closedSql} ORDER BY id DESC LIMIT 1`).get(deviceId);

function incidentFor(a) {
  // Åben incident for samme enhed fra en tidligere alarm?
  const prev = a.device_id && db.prepare(`SELECT t.* FROM alerts x JOIN tickets t ON t.id=x.ticket_id WHERE x.device_id=? AND x.id!=? ORDER BY x.id DESC LIMIT 1`).get(a.device_id, a.id);
  const pr = a.device_id && openProblem(a.device_id);
  if (pr) msg(pr.id, `Nyt udfald ${local(a.created_at)}: ${a.message}.`);
  if (isOpen(prev)) { msg(prev.id, `Ny alarm: ${a.message}.`); return prev.id; }
  const d = a.device_id && db.prepare('SELECT * FROM devices WHERE id=?').get(a.device_id);
  const prio = d && ['gateway', 'nvr', 'controller'].includes(d.type) ? 'critical' : 'high';
  const { createTicket } = require('./routes/tickets');
  const id = createTicket({ customerId: a.customer_id, subject: `Alarm: ${a.message}`, priority: prio, userId: null, source: 'alarm',
    body: `Oprettet automatisk fra en alarm${a.created_at ? ' ' + new Date(a.created_at.replace(' ', 'T') + 'Z').toLocaleString('da-DK', { timeZone: process.env.TZ || 'Europe/Copenhagen', dateStyle: 'short', timeStyle: 'short' }) : ''}.\n${a.message}${d ? `\nEnhed: ${d.name}${d.model ? ' (' + d.model + ')' : ''}${d.ip ? ', ' + d.ip : ''}` : ''}\n\nSættes udstyret i PME, lukkes alarmen og sagen automatisk.${opts().autoclose ? ` Er enheden online igen i ${opts().wait} minutter, lukkes sagen også automatisk.` : ''}` });
  if (pr) link(id, pr);
  return id;
}

function closeForPme(a, m) {
  db.prepare("UPDATE alerts SET maint=1, resolved_at=COALESCE(resolved_at, datetime('now')) WHERE id=?").run(a.id);
  return closeTicket(a.ticket_id, m);
}
function closeTicket(ticketId, m) {
  const t = ticketId && db.prepare('SELECT * FROM tickets WHERE id=?').get(ticketId);
  if (!isOpen(t)) return false;
  // Lukkes kun, hvis alle sagens alarmer er løst
  if (db.prepare('SELECT 1 FROM alerts WHERE ticket_id=? AND resolved_at IS NULL').get(t.id)) return false;
  db.prepare("UPDATE tickets SET status='resolved', resolved_at=datetime('now'), closed_at=datetime('now'), sla_excluded=1, close_code=?, close_note=? WHERE id=?").run(K.AUTO_CLOSE.pme, `Udstyret var i planlagt vedligehold (${m.title || 'vedligehold'}).`, t.id);
  msg(t.id, `Lukket automatisk: udstyret er i planlagt vedligehold (PME: ${m.title || 'vedligehold'}, ${K.toLocal(m.starts_at).replace('T', ' ')} til ${K.toLocal(m.ends_at).replace('T', ' ')}). Tæller ikke i SLA.`);
  audit(null, 'incident.closed_pme', t.customer_id, `${K.ref(t)} ${t.subject}`);
  return true;
}

const devLine = (d) => `${d.name}${d.model ? ' (' + d.model + ')' : ''}${d.ip ? ', ' + d.ip : ''}`;
const MORE = / \(\+\d+ enhed(?:er)? bag\)$/;
// Skriv de underliggende enheder på sagen (én besked pr. sag pr. gennemløb) og ret emnet til "+N enheder bag"
function listBehind(tid, root, devs) {
  const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(tid);
  if (!t) return;
  msg(tid, `${devs.length === 1 ? 'En enhed' : devs.length + ' enheder'} bag ${root.name} er også offline. De har ikke fået hver sin sag, men hører til denne:\n`
    + devs.map((x) => `- ${devLine(x.d)}${x.via.length ? ' · via ' + x.via.map((v) => v.name).join(' → ') : ''}`).join('\n'));
  const n = db.prepare('SELECT COUNT(DISTINCT device_id) n FROM alerts WHERE ticket_id=? AND cause_device_id IS NOT NULL').get(tid).n;
  if (t.source === 'alarm' && /^Alarm: /.test(t.subject) && n) db.prepare('UPDATE tickets SET subject=? WHERE id=?').run(`${t.subject.replace(MORE, '')} (+${n} ${n === 1 ? 'enhed' : 'enheder'} bag)`, tid);
}

// En switch er gået ned, efter at enheder bag den fik egne sager (fx i en tidligere synkronisering):
// flyt de friske, urørte alarmsager over på switchens sag og luk dem
function absorb(tid, root, since) {
  const ids = new Set(T.descendants(root.id, root.customer_id).map((d) => d.id));
  if (!ids.size) return [];
  const moved = [];
  const cands = db.prepare(`SELECT DISTINCT t.* FROM alerts a JOIN tickets t ON t.id=a.ticket_id WHERE a.customer_id=? AND a.resolved_at IS NULL AND a.ticket_id!=?
    AND t.kind='incident' AND t.source='alarm' AND t.status='open' AND t.created_at >= datetime('now','-30 minutes')`).all(root.customer_id, tid);
  for (const t of cands) {
    const al = db.prepare('SELECT * FROM alerts WHERE ticket_id=?').all(t.id);
    // Kun enheder, der gik ned omkring samme tid (højst 10 minutter før), ikke enheder, der allerede var nede af en anden grund
    if (!al.every((a) => ids.has(a.device_id) && Date.parse(a.created_at.replace(' ', 'T') + 'Z') >= since - 10 * 60e3)) continue;
    if (db.prepare('SELECT 1 FROM ticket_messages WHERE ticket_id=? AND user_id IS NOT NULL').get(t.id)) continue; // nogen arbejder på den
    if (t.related_id || t.assigned_to) continue;
    db.prepare('UPDATE alerts SET ticket_id=?, cause_device_id=? WHERE ticket_id=?').run(tid, root.id, t.id);
    const target = db.prepare('SELECT * FROM tickets WHERE id=?').get(tid);
    db.prepare("UPDATE tickets SET status='resolved', resolved_at=datetime('now'), closed_at=datetime('now'), sla_excluded=1, related_id=?, close_code=?, close_note=? WHERE id=?")
      .run(tid, K.AUTO_CLOSE.merged, `Enheden sidder bag ${root.name}, som også gik ned. Udfaldet håndteres i ${K.ref(target)}.`, t.id);
    msg(t.id, `Lukket automatisk og samlet i ${K.ref(target)}: sagens enheder sidder bag ${root.name}, som også er gået ned.`);
    audit(null, 'incident.merged', t.customer_id, `${K.ref(t)} → ${K.ref(target)}`);
    for (const a of al) { const d = a.device_id && db.prepare('SELECT * FROM devices WHERE id=?').get(a.device_id); if (d) moved.push({ d, via: T.ancestors(d).filter((x) => x.id !== root.id && ids.has(x.id)).reverse() }); }
  }
  return moved;
}

// Køres efter hver synkronisering, når der laves PME, og hvert minut
function sweep() {
  let created = 0, closed = 0;
  const behind = new Map(); // sag -> { root, devs }
  const note = (tid, root, d) => { if (!behind.has(tid)) behind.set(tid, { root, devs: [] }); const b = behind.get(tid); if (!b.devs.some((x) => x.d.id === d.id)) { const up = T.ancestors(d), i = up.findIndex((x) => x.id === root.id); b.devs.push({ d, via: i > 0 ? up.slice(0, i).reverse() : [] }); } };
  // Enheder uden en nedlagt enhed over sig behandles først, så deres sag findes, når enhederne bag dem kommer
  const open = db.prepare('SELECT * FROM alerts WHERE resolved_at IS NULL ORDER BY id').all().map((a) => {
    const d = a.device_id && db.prepare('SELECT * FROM devices WHERE id=?').get(a.device_id);
    return { a, d, root: d ? T.rootCause(d) : null };
  }).sort((x, y) => (!!x.root - !!y.root) || x.a.id - y.a.id);
  for (const { a, d, root } of open) {
    const m = a.device_id ? K.activeMaintenance(a.customer_id, a.device_id) : null;
    if (m) { if (closeForPme(a, m)) closed++; continue; }
    if (a.ticket_id) continue;
    if (root) {
      // Enheden over er i PME: så er denne også nede på grund af vedligeholdet
      const rm = K.activeMaintenance(root.customer_id, root.id);
      if (rm) { db.prepare('UPDATE alerts SET cause_device_id=? WHERE id=?').run(root.id, a.id); closeForPme({ ...a, ticket_id: null }, rm); continue; }
      const ra = db.prepare('SELECT * FROM alerts WHERE device_id=? AND resolved_at IS NULL AND ticket_id IS NOT NULL ORDER BY id DESC LIMIT 1').get(root.id);
      const rt = ra && db.prepare('SELECT * FROM tickets WHERE id=?').get(ra.ticket_id);
      if (isOpen(rt)) {
        db.prepare('UPDATE alerts SET ticket_id=?, cause_device_id=? WHERE id=?').run(rt.id, root.id, a.id);
        note(rt.id, root, d);
        continue;
      }
    }
    const tid = incidentFor(a);
    db.prepare('UPDATE alerts SET ticket_id=? WHERE id=?').run(tid, a.id);
    created++;
    if (d) for (const x of absorb(tid, d, Date.parse(String(a.created_at).replace(' ', 'T') + 'Z'))) note(tid, d, x.d);
  }
  for (const [tid, b] of behind) listBehind(tid, b.root, b.devs);
  // Alarmer, som PME allerede har løst (fx når vinduet dækker alarmens tidspunkt): luk deres sag
  for (const a of db.prepare(`SELECT a.* FROM alerts a JOIN tickets t ON t.id=a.ticket_id WHERE a.maint=1 AND a.resolved_at IS NOT NULL AND t.status NOT IN ${K.closedSql}`).all()) {
    const m = a.device_id ? K.activeMaintenance(a.customer_id, a.device_id) || db.prepare('SELECT * FROM maintenance WHERE customer_id=? AND starts_at<=? AND ends_at>=?').all(a.customer_id, new Date(a.created_at.replace(' ', 'T') + 'Z').toISOString(), new Date(a.created_at.replace(' ', 'T') + 'Z').toISOString()).find((x) => K.covers(x, a.device_id)) : null;
    if (m && closeTicket(a.ticket_id, m)) closed++;
  }
  const problems = flapping();
  closed += autoclose();
  return { created, closed, problems };
}
// Enheden er online igen: skriv det på sagen
function recovered(deviceId) {
  const o = opts(), pr = openProblem(deviceId);
  for (const a of db.prepare("SELECT * FROM alerts WHERE device_id=? AND ticket_id IS NOT NULL AND resolved_at >= datetime('now','-1 minute')").all(deviceId)) {
    const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(a.ticket_id);
    if (!isOpen(t)) continue;
    if (a.cause_device_id) continue; // enheder bag en anden enhed: kun dén skriver på sagen
    const still = db.prepare('SELECT COUNT(*) n FROM alerts WHERE ticket_id=? AND resolved_at IS NULL').get(t.id).n;
    if (still) { msg(t.id, `${a.message.replace(/ er gået offline$/, '')} er online igen. ${still === 1 ? 'En enhed' : still + ' enheder'} på sagen er stadig offline, så sagen lukkes først, når de også er oppe.`); continue; }
    msg(t.id, pr ? `Enheden er online igen. Alarmen er løst. Sagen lukkes ikke automatisk, fordi enheden er knyttet til problemet ${K.ref(pr)}.`
      : o.autoclose && t.source === 'alarm' ? `Enheden er online igen. Alarmen er løst. Sagen lukkes automatisk, hvis enheden er online i ${o.wait} minutter.`
        : 'Enheden er online igen. Alarmen er løst. Luk sagen, når årsagen er fundet.');
  }
}

// Knyt en incident til et problem (lukkes så ikke automatisk)
function link(ticketId, pr) {
  const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(ticketId);
  if (!t || t.kind !== 'incident' || t.related_id === pr.id) return;
  db.prepare('UPDATE tickets SET related_id=? WHERE id=?').run(pr.id, t.id);
  if (!isOpen(t)) { msg(pr.id, `${K.ref(t)} (lukket) hører til samme enhed.`); return; }
  msg(t.id, `Knyttet til problemet ${K.ref(pr)}, fordi enheden er gået ned flere gange. Sagen lukkes ikke automatisk. Den lukkes, når problemet er løst.`);
  msg(pr.id, `${K.ref(t)} er knyttet til problemet.`);
}

// Går en enhed ned mindst N gange inden for X timer, laves der en problemsag
function flapping() {
  const o = opts(); let made = 0;
  if (!o.problems) return 0;
  const rows = db.prepare(`SELECT device_id, customer_id, COUNT(*) n FROM alerts WHERE device_id IS NOT NULL AND maint=0 AND cause_device_id IS NULL AND created_at >= datetime('now', ?) AND created_at > COALESCE((SELECT MAX(p.closed_at) FROM tickets p WHERE p.kind='problem' AND p.problem_device_id=alerts.device_id AND p.closed_at IS NOT NULL), '0') GROUP BY device_id HAVING n >= ?`).all(`-${o.hours} hours`, o.flaps);
  for (const r of rows) {
    let pr = openProblem(r.device_id);
    const list = db.prepare(`SELECT * FROM alerts WHERE device_id=? AND maint=0 AND cause_device_id IS NULL AND created_at >= datetime('now', ?) AND created_at > COALESCE((SELECT MAX(p.closed_at) FROM tickets p WHERE p.kind='problem' AND p.problem_device_id=alerts.device_id AND p.closed_at IS NOT NULL), '0') ORDER BY id`).all(r.device_id, `-${o.hours} hours`);
    if (!pr) {
      const d = db.prepare('SELECT * FROM devices WHERE id=?').get(r.device_id);
      const { createTicket } = require('./routes/tickets');
      const id = createTicket({ customerId: r.customer_id, kind: 'problem', priority: 'high', userId: null, source: 'alarm', fields: { problem_device_id: r.device_id },
        subject: `Ustabil enhed: ${d?.name || 'enhed ' + r.device_id}`,
        body: `Oprettet automatisk: ${d?.name || 'Enheden'}${d?.model ? ' (' + d.model + ')' : ''}${d?.ip ? ', ' + d.ip : ''} er gået ned ${r.n} gange inden for ${o.hours} timer.\n\n`
          + list.map((a) => `- ${local(a.created_at)}${a.resolved_at ? ' til ' + local(a.resolved_at) : ' (stadig nede)'}: ${a.message}`).join('\n')
          + `\n\nFind årsagen, fx strøm, kabel, PoE-budget, firmware, overophedning eller uplink. Skriv årsagen og en evt. midlertidig løsning på problemet. Incidents for enheden knyttes hertil og lukkes, når problemet er løst.` });
      pr = db.prepare('SELECT * FROM tickets WHERE id=?').get(id);
      audit(null, 'problem.created', r.customer_id, `${K.ref(pr)} ${pr.subject}`);
      made++;
    }
    for (const a of list) if (a.ticket_id) link(a.ticket_id, pr);
  }
  return made;
}

// Luk alarm-incidents, når alle alarmer er løst, og enheden har været oppe i ventetiden.
// Ikke hvis nogen har taget sagen (status ændret), kunden har skrevet, eller sagen er knyttet til et problem.
function autoclose() {
  const o = opts(); let n = 0;
  if (!o.autoclose) return 0;
  const cands = db.prepare(`SELECT t.* FROM tickets t WHERE t.kind='incident' AND t.source='alarm' AND t.status='open'
    AND EXISTS (SELECT 1 FROM alerts a WHERE a.ticket_id=t.id) AND NOT EXISTS (SELECT 1 FROM alerts a WHERE a.ticket_id=t.id AND a.resolved_at IS NULL)
    AND (SELECT MAX(resolved_at) FROM alerts a WHERE a.ticket_id=t.id) <= datetime('now', ?)`).all(`-${o.wait} minutes`);
  for (const t of cands) {
    const rel = t.related_id && db.prepare('SELECT * FROM tickets WHERE id=?').get(t.related_id);
    if (rel && rel.kind === 'problem' && isOpen(rel)) continue;
    if (db.prepare('SELECT 1 FROM ticket_messages WHERE ticket_id=? AND user_id IS NOT NULL').get(t.id)) continue; // nogen har skrevet på sagen
    const dev = db.prepare('SELECT device_id FROM alerts WHERE ticket_id=? AND device_id IS NOT NULL LIMIT 1').get(t.id)?.device_id;
    if (dev && openProblem(dev)) continue;
    db.prepare("UPDATE tickets SET status='resolved', resolved_at=COALESCE(resolved_at, datetime('now')), closed_at=datetime('now'), close_code=?, close_note=? WHERE id=?").run(K.AUTO_CLOSE.recovered, 'Enheden er online igen.', t.id);
    msg(t.id, `Lukket automatisk: enheden har været online igen i mindst ${o.wait} minutter. Sagen åbnes ikke igen, men et nyt udfald laver en ny sag. Går enheden ned ${o.flaps} gange inden for ${o.hours} timer, laves en problemsag.`);
    audit(null, 'incident.autoclosed', t.customer_id, `${K.ref(t)} ${t.subject}`);
    n++;
  }
  return n;
}

// Problemet er løst: luk de åbne incidents, der er knyttet til det
function resolveProblem(problemId, userId = null) {
  const pr = db.prepare('SELECT * FROM tickets WHERE id=?').get(problemId); if (!pr) return 0;
  let n = 0;
  for (const t of db.prepare(`SELECT * FROM tickets WHERE kind='incident' AND (related_id=? OR id=?) AND status NOT IN ${K.closedSql}`).all(pr.id, pr.related_id || -1)) {
    if (db.prepare('SELECT 1 FROM alerts WHERE ticket_id=? AND resolved_at IS NULL').get(t.id)) { msg(t.id, `Problemet ${K.ref(pr)} er løst, men sagen har stadig en aktiv alarm og er ikke lukket.`); continue; }
    db.prepare("UPDATE tickets SET status='resolved', resolved_at=COALESCE(resolved_at, datetime('now')), closed_at=datetime('now'), close_code=?, close_note=? WHERE id=?")
      .run(K.AUTO_CLOSE.problem, 'Årsagen til fejlen er fundet og fjernet.', t.id); // problemsagens egen tekst er intern
    db.prepare('INSERT INTO ticket_messages(ticket_id,user_id,body,internal) VALUES (?,?,?,1)').run(t.id, userId, `Lukket, fordi problemet ${K.ref(pr)} er løst.${pr.root_cause ? ' Årsag: ' + pr.root_cause : ''}`);
    // Kundens egne sager får besked; alarmsager lukkes i stilhed
    if (t.source !== 'alarm') require('./mail').notifyCustomer(t.id, 'Vi har markeret sagen som løst. Svar på denne mail, hvis problemet ikke er væk, så åbner vi den igen.\n\nLøsning:\nÅrsagen til fejlen er fundet og fjernet.', { intro: 'Status: Løst' }).catch((e) => console.error('Mail:', e.message));
    n++;
  }
  if (n) msg(pr.id, `${n === 1 ? 'Én knyttet incident' : n + ' knyttede incidents'} er lukket.`);
  return n;
}

module.exports = { sweep, recovered, flapping, autoclose, resolveProblem, opts };
