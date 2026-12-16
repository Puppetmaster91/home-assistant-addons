// Alarmer laver incidents, og PME lukker dem.
// En åben alarm uden sag får en incident (eller lægges på den åbne alarm-incident for samme enhed).
// Kommer udstyret i planlagt vedligehold (PME), lukkes alarmen og incidenten, og den tæller ikke i SLA.
const { db, audit } = require('./db');
const K = require('./cases');

const acols = db.prepare('PRAGMA table_info(alerts)').all().map((c) => c.name);
if (!acols.includes('ticket_id')) db.exec('ALTER TABLE alerts ADD COLUMN ticket_id INTEGER');
const tcols = db.prepare('PRAGMA table_info(tickets)').all().map((c) => c.name);
if (!tcols.includes('sla_excluded')) db.exec('ALTER TABLE tickets ADD COLUMN sla_excluded INTEGER NOT NULL DEFAULT 0');

const msg = (id, body) => db.prepare('INSERT INTO ticket_messages(ticket_id,user_id,body,internal) VALUES (?,?,?,1)').run(id, null, body);
const isOpen = (t) => t && !K.isClosed(t);

function incidentFor(a) {
  // Åben incident for samme enhed fra en tidligere alarm?
  const prev = a.device_id && db.prepare(`SELECT t.* FROM alerts x JOIN tickets t ON t.id=x.ticket_id WHERE x.device_id=? AND x.id!=? ORDER BY x.id DESC LIMIT 1`).get(a.device_id, a.id);
  if (isOpen(prev)) { msg(prev.id, `Ny alarm: ${a.message}.`); return prev.id; }
  const d = a.device_id && db.prepare('SELECT * FROM devices WHERE id=?').get(a.device_id);
  const prio = d && ['gateway', 'nvr', 'controller'].includes(d.type) ? 'critical' : 'high';
  const { createTicket } = require('./routes/tickets');
  const id = createTicket({ customerId: a.customer_id, subject: `Alarm: ${a.message}`, priority: prio, userId: null, source: 'alarm',
    body: `Oprettet automatisk fra en alarm${a.created_at ? ' ' + new Date(a.created_at.replace(' ', 'T') + 'Z').toLocaleString('da-DK', { timeZone: process.env.TZ || 'Europe/Copenhagen', dateStyle: 'short', timeStyle: 'short' }) : ''}.\n${a.message}${d ? `\nEnhed: ${d.name}${d.model ? ' (' + d.model + ')' : ''}${d.ip ? ', ' + d.ip : ''}` : ''}\n\nSættes udstyret i PME, lukkes alarmen og sagen automatisk.` });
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
  db.prepare("UPDATE tickets SET status='resolved', resolved_at=datetime('now'), closed_at=datetime('now'), sla_excluded=1 WHERE id=?").run(t.id);
  msg(t.id, `Lukket automatisk: udstyret er i planlagt vedligehold (PME: ${m.title || 'vedligehold'}, ${K.toLocal(m.starts_at).replace('T', ' ')} til ${K.toLocal(m.ends_at).replace('T', ' ')}). Tæller ikke i SLA.`);
  audit(null, 'incident.closed_pme', t.customer_id, `${K.ref(t)} ${t.subject}`);
  return true;
}

// Køres efter hver synkronisering, når der laves PME, og hvert minut
function sweep() {
  let created = 0, closed = 0;
  for (const a of db.prepare('SELECT * FROM alerts WHERE resolved_at IS NULL ORDER BY id').all()) {
    const m = a.device_id ? K.activeMaintenance(a.customer_id, a.device_id) : null;
    if (m) { if (closeForPme(a, m)) closed++; continue; }
    if (!a.ticket_id) {
      const tid = incidentFor(a);
      db.prepare('UPDATE alerts SET ticket_id=? WHERE id=?').run(tid, a.id);
      created++;
    }
  }
  // Alarmer, som PME allerede har løst (fx når vinduet dækker alarmens tidspunkt): luk deres sag
  for (const a of db.prepare(`SELECT a.* FROM alerts a JOIN tickets t ON t.id=a.ticket_id WHERE a.maint=1 AND a.resolved_at IS NOT NULL AND t.status NOT IN ${K.closedSql}`).all()) {
    const m = a.device_id ? K.activeMaintenance(a.customer_id, a.device_id) || db.prepare('SELECT * FROM maintenance WHERE customer_id=? AND starts_at<=? AND ends_at>=?').all(a.customer_id, new Date(a.created_at.replace(' ', 'T') + 'Z').toISOString(), new Date(a.created_at.replace(' ', 'T') + 'Z').toISOString()).find((x) => K.covers(x, a.device_id)) : null;
    if (m && closeTicket(a.ticket_id, m)) closed++;
  }
  return { created, closed };
}
// Enheden er online igen: skriv det på sagen (sagen lukkes ikke automatisk, så I kan nå at se på årsagen)
function recovered(deviceId) {
  for (const a of db.prepare("SELECT * FROM alerts WHERE device_id=? AND ticket_id IS NOT NULL AND resolved_at >= datetime('now','-1 minute')").all(deviceId)) {
    const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(a.ticket_id);
    if (isOpen(t)) msg(t.id, `Enheden er online igen. Alarmen er løst. Luk sagen, når årsagen er fundet.`);
  }
}
module.exports = { sweep, recovered };
