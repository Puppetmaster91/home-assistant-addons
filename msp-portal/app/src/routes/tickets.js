// Sager: incident, change og projekt i ét system. URL'erne er stadig /tickets.
const router = require('express').Router();
const { db, audit } = require('../db');
const lib = require('../lib');
const K = require('../cases');
const { requireRole, requirePerm, is, requireLogin, flash } = require('../auth');
const mail = () => require('../mail');
const bg = (pr) => Promise.resolve(pr).catch((e) => console.error('Mail:', e.message)); // mails må aldrig blokere eller vælte en side

const txt = (v, n = 20000) => (v == null || v === '' ? null : String(v).slice(0, n));
const num = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? null : Number(v));
const A = require('../attachments');
const sysMsg = (id, userId, body, internal = 0) => db.prepare('INSERT INTO ticket_messages(ticket_id,user_id,body,internal) VALUES (?,?,?,?)').run(id, userId, body, internal);

function kindFields(kind, b) {
  if (kind === 'change') return {
    change_type: K.CHANGE_TYPES[b.change_type] ? b.change_type : 'normal', risk: K.RISKS[b.risk] ? b.risk : 'low',
    impact: txt(b.impact), plan: txt(b.plan), rollback: txt(b.rollback),
    planned_start: K.toIso(b.planned_start), planned_end: K.toIso(b.planned_end),
    needs_approval: b.change_type === 'standard' ? 0 : b.needs_approval ? 1 : 0,
  };
  if (kind === 'problem') return { root_cause: txt(b.root_cause), workaround: txt(b.workaround) };
  if (kind === 'project') return { start_date: txt(b.start_date, 10), due_date: txt(b.due_date, 10), budget_hours: num(b.budget_hours), budget_amount: num(b.budget_amount) };
  return {};
}

function createTicket({ customerId, subject, body, priority, userId, source, kind = 'incident', fields = {}, relatedId = null }) {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(customerId);
  if (!K.KINDS[kind]) kind = 'incident';
  let due = { response_due: null, resolve_due: null };
  if (kind === 'incident' && c.no_sla) fields = { sla_excluded: 1, ...fields };
  else if (kind === 'incident') {
    due = require('../sla').dues(c, lib.PRIORITIES[priority] ? priority : 'normal');
  }
  const row = { customer_id: customerId, subject, priority: lib.PRIORITIES[priority] ? priority : 'normal', created_by: userId, source: source || 'portal',
    kind, status: K.FIRST[kind], related_id: relatedId, ...due, ...fields };
  const cols = Object.keys(row);
  const id = db.prepare(`INSERT INTO tickets(${cols.join(',')}) VALUES (${cols.map((k) => '@' + k).join(',')})`).run(row).lastInsertRowid;
  if (body) sysMsg(id, userId, require('../vault').scrub(customerId, body));
  audit(userId, `${kind}.created`, customerId, `${K.ref({ id, kind })} ${subject}`);
  return id;
}

function canSee(user, t) {
  return is(user, 'director') || is(user, 'support') || (user.role === 'customer' && user.customer_id === t.customer_id && t.kind !== 'problem'); // problemer er interne
}
const getT = (id) => db.prepare('SELECT t.*, c.name cname, c.package FROM tickets t JOIN customers c ON c.id=t.customer_id WHERE t.id=?').get(id);

// ---------- Liste ----------
router.get('/tickets', requireRole('director', 'support'), (req, res) => {
  const kind = K.KINDS[req.query.kind] ? req.query.kind : '';
  const status = ['active', 'closed', 'all'].includes(req.query.status) ? req.query.status : 'active';
  const w = ['1=1'];
  if (kind) w.push('t.kind=@kind');
  if (status === 'active') w.push(`t.status NOT IN ${K.closedSql}`);
  if (status === 'closed') w.push(`t.status IN ${K.closedSql}`);
  if (req.query.mine) w.push('t.assigned_to=@uid');
  if (req.query.q) w.push("(t.subject LIKE @q OR c.name LIKE @q OR CAST(t.id AS TEXT)=@qid)");
  const tickets = db.prepare(`SELECT t.*, c.name cname, c.package, u.name aname FROM tickets t JOIN customers c ON c.id=t.customer_id LEFT JOIN users u ON u.id=t.assigned_to
    WHERE ${w.join(' AND ')} ORDER BY CASE WHEN t.status IN ${K.closedSql} THEN 1 ELSE 0 END, CASE t.priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, COALESCE(t.planned_start, t.due_date, t.created_at)`)
    .all({ kind, uid: req.user.id, q: `%${req.query.q || ''}%`, qid: String(K.parseRef(req.query.q) || String(req.query.q || '').replace(/^\D+-?/, '')) })
    .map((t) => ({ ...t, sla: lib.slaState(t), ps: t.kind === 'project' ? K.projectStats(t) : null }));
  const counts = Object.fromEntries(Object.keys(K.KINDS).map((k) => [k, db.prepare(`SELECT COUNT(*) n FROM tickets WHERE kind=? AND status NOT IN ${K.closedSql}`).get(k).n]));
  res.render('tickets', { title: 'Sager', tickets, kind, status, counts, f: { q: req.query.q || '', mine: !!req.query.mine }, customers: db.prepare('SELECT id,name FROM customers ORDER BY name').all() });
});

// ---------- SLA-overblik ----------
router.get('/sla', requireRole('director', 'support'), (req, res) => {
  const SLA = require('../sla');
  const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : new Date().toISOString().slice(0, 7);
  const open = SLA.open();
  res.render('sla', { title: 'SLA', ...SLA.overview(month), open, risk: open.filter((t) => t.sla === 'warning' || t.sla === 'breached') });
});

// ---------- Opret ----------
router.post('/tickets', requireLogin, A.upload, (req, res) => {
  const isCust = req.user.role === 'customer';
  const customerId = isCust ? req.user.customer_id : Number(req.body.customer_id);
  if (!customerId || !req.body.subject) { A.discard(req.files); flash(req, 'error', 'Udfyld kunde og titel.'); return res.redirect(req.get('referer') || '/'); }
  const kind = isCust ? 'incident' : K.KINDS[req.body.kind] ? req.body.kind : 'incident';
  req.body.body = require('../vault').scrub(customerId, req.body.body); // aldrig kunders adgangskoder i sager og mails
  const id = createTicket({ customerId, subject: req.body.subject, body: req.body.body, priority: req.body.priority, userId: req.user.id, source: req.body.source, kind, fields: isCust ? {} : kindFields(kind, req.body), relatedId: num(req.body.related_id) });
  if (req.files?.length) {
    const first = db.prepare('SELECT id FROM ticket_messages WHERE ticket_id=? ORDER BY id LIMIT 1').get(id)?.id || sysMsg(id, req.user.id, '').lastInsertRowid;
    A.save(req.files, { ticketId: id, messageId: first, userId: req.user.id });
  }
  let pmeErr = null;
  if (kind === 'change' && req.body.pme && req.body.planned_start && req.body.planned_end) {
    try { K.saveMaintenance({ customerId, ticketId: id, title: req.body.subject, startsLocal: req.body.planned_start, endsLocal: req.body.planned_end, deviceIds: req.body.pme_devices, userId: req.user.id }); }
    catch (e) { pmeErr = e.message; }
  }
  if (isCust) {
    bg(mail().notifyCustomer(id, `Tak, vi har modtaget din sag "${req.body.subject}" og vender tilbage hurtigst muligt.`));
    bg(mail().notifyStaff(id, req.body.body || req.body.subject, req.user.name));
  } else if (req.body.notify) {
    const K2 = K.KINDS[kind];
    bg(mail().notifyCustomer(id, `${req.body.body || ''}`.trim() || `Vi har oprettet ${K2.label.toLowerCase()} "${req.body.subject}".`, { intro: `Vi har oprettet en ${K2.label.toLowerCase()} hos jer: ${req.body.subject}` }));
  }
  if (pmeErr) flash(req, 'error', `Sagen er oprettet, men vedligeholdsvinduet blev ikke: ${pmeErr}`);
  else flash(req, 'ok', `${K.KINDS[kind].label} ${K.ref({ id, kind })} er oprettet.`);
  res.redirect(isCust ? `/portal/tickets/${id}` : `/tickets/${id}`);
});

// Opret en change eller et projekt ud fra en eksisterende sag
router.post('/tickets/:id/spawn', requireRole('director', 'support'), (req, res) => {
  const t = getT(req.params.id); if (!t) return res.status(404).end();
  const kind = K.KINDS[req.body.kind] ? req.body.kind : 'change';
  const id = createTicket({ customerId: t.customer_id, subject: t.subject, body: `Oprettet ud fra ${K.ref(t)}.`, priority: t.priority, userId: req.user.id, source: 'staff', kind, relatedId: t.id });
  sysMsg(t.id, req.user.id, `${K.KINDS[kind].label} ${K.ref({ id, kind })} er oprettet ud fra denne sag.`, 1);
  flash(req, 'ok', `${K.ref({ id, kind })} er oprettet. Udfyld detaljerne.`);
  res.redirect(`/tickets/${id}`);
});

// ---------- Vis ----------
router.get('/tickets/:id', requireRole('director', 'support'), (req, res) => {
  const t = getT(req.params.id);
  if (!t) return res.status(404).render('error', { title: 'Ikke fundet', message: 'Sagen findes ikke.' });
  const msgs = db.prepare('SELECT m.*, u.name uname, u.role FROM ticket_messages m LEFT JOIN users u ON u.id=m.user_id WHERE ticket_id=? ORDER BY created_at').all(t.id);
  const supporters = [...require('../rbac').usersWith({ area: 'support' }), ...require('../rbac').usersWith({ area: 'director' })].filter((u, i, a) => a.findIndex((x) => x.id === u.id) === i).filter((u) => require('../users').canLogin(u) || u.id === t.assigned_to);
  const times = db.prepare('SELECT t.*, u.name uname FROM time_entries t LEFT JOIN users u ON u.id=t.user_id WHERE ticket_id=? ORDER BY date').all(t.id);
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(t.customer_id);
  const related = db.prepare('SELECT * FROM tickets WHERE id=? OR related_id=?').all(t.related_id || -1, t.id).filter((x) => x.id !== t.id);
  const tasks = db.prepare('SELECT p.*, u.name uname FROM project_tasks p LEFT JOIN users u ON u.id=p.assigned_to WHERE ticket_id=? ORDER BY done, sort, id').all(t.id);
  const maint = db.prepare('SELECT * FROM maintenance WHERE ticket_id=? ORDER BY starts_at').all(t.id);
  const devices = db.prepare('SELECT id, name, model, product_line FROM devices WHERE customer_id=? ORDER BY name').all(t.customer_id);
  require('../alarms'); // sikrer kolonnen alerts.ticket_id
  const alarms = db.prepare('SELECT a.*, d.name dname, d.model dmodel, d.ip dip, d.status dstatus, cd.name causename FROM alerts a LEFT JOIN devices d ON d.id=a.device_id LEFT JOIN devices cd ON cd.id=a.cause_device_id WHERE a.ticket_id=? ORDER BY a.created_at').all(t.id);
  res.render('ticket', { tpl: require('../templates').forTicket(t, req.user), att: A.forTicket(t.id), kbHits: require('../kb').suggest(t.subject, t.customer_id), alarms, title: `${K.ref(t)} ${t.subject}`, t: { ...t, sla: lib.slaState(t) }, msgs, supporters, times, c, related, tasks, maint, devices,
    ps: t.kind === 'project' ? K.projectStats(t) : null, myGrant: lib.activeGrant(req.user, t.customer_id), canNet: lib.canAccessNetwork(req.user, t.customer_id) });
});

router.post('/tickets/:id/reply', requireLogin, A.upload, (req, res) => {
  const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(req.params.id);
  const files = req.files || [];
  let body = String(req.body.body || '').trim();
  if (!t || !canSee(req.user, t)) { A.discard(files); return res.status(403).end(); }
  body = require('../vault').scrub(t.customer_id, body);
  if (!body && !files.length) { flash(req, 'error', 'Skriv et svar eller vedhæft en fil.'); return res.redirect(req.user.role === 'customer' ? `/portal/tickets/${t.id}` : `/tickets/${t.id}`); }
  const internal = req.user.role !== 'customer' && req.body.internal ? 1 : 0;
  const mid = sysMsg(t.id, req.user.id, body, internal).lastInsertRowid;
  A.save(files, { ticketId: t.id, messageId: mid, internal, userId: req.user.id });
  const note = files.length ? `${body ? '\n\n' : ''}[${files.length === 1 ? 'Vedhæftet fil' : files.length + ' vedhæftede filer'} – se dem på sagen i portalen]` : '';
  if (req.user.role === 'customer') bg(mail().notifyStaff(t.id, body + note, req.user.name));
  else if (!internal) bg(mail().notifyCustomer(t.id, body + note, { intro: `${req.user.name} har svaret:` }));
  if (req.user.role !== 'customer' && !internal && !t.first_response_at) db.prepare("UPDATE tickets SET first_response_at=datetime('now') WHERE id=?").run(t.id);
  // Skriver kunden på en afsluttet incident, åbnes den igen (samme regel som for mails)
  if (req.user.role === 'customer' && t.kind === 'incident' && K.isClosed(t)) {
    db.prepare("UPDATE tickets SET status='open', resolved_at=NULL, closed_at=NULL, close_code=NULL, close_note=NULL WHERE id=?").run(t.id);
    sysMsg(t.id, req.user.id, 'Sagen er åbnet igen af kunden.', 1);
    audit(req.user.id, 'incident.reopened', t.customer_id, K.ref(t), req.ip);
    flash(req, 'ok', 'Sagen er åbnet igen. Vi vender tilbage hurtigst muligt.');
  }
  if (req.user.role === 'customer' && t.status === 'waiting') db.prepare("UPDATE tickets SET status='open' WHERE id=?").run(t.id);
  res.redirect(req.user.role === 'customer' ? `/portal/tickets/${t.id}` : `/tickets/${t.id}`);
});

// ---------- Opdater ----------
router.post('/tickets/:id/update', requireRole('director', 'support'), (req, res) => {
  const t = db.prepare('SELECT * FROM tickets WHERE id=?').get(req.params.id);
  if (!t) return res.status(404).end();
  const kind = K.kindOf(t), b = req.body;
  const status = K.STATUS[kind][b.status] ? b.status : t.status;
  // En change, der kræver godkendelse, kan ikke sættes til udførsel før kunden har godkendt
  if (kind === 'change' && t.needs_approval && !t.approved_at && ['approved', 'in_progress', 'completed'].includes(status) && t.change_type !== 'standard') {
    flash(req, 'error', 'Changen skal godkendes af kunden først. Send den til godkendelse, eller registrér en godkendelse givet på anden vis.');
    return res.redirect(`/tickets/${t.id}`);
  }
  const f = { status, priority: lib.PRIORITIES[b.priority] ? b.priority : t.priority, assigned_to: num(b.assigned_to), subject: txt(b.subject, 200) || t.subject, ...(b.details ? kindFields(kind, b) : {}) };
  if (b.details && kind === 'change' && f.change_type === 'standard') f.needs_approval = 0;
  const wasClosed = K.isClosed(t), nowClosed = K.CLOSED.has(status);
  // Lukkekode og lukketekst: skal udfyldes, når sagen lukkes fra statusformularen (detaljeformularerne sender dem ikke)
  if (nowClosed && (!wasClosed || 'close_code' in b)) {
    const code = txt(String(b.close_code || '').trim(), 100), note = txt(String(b.close_note || '').trim(), 4000);
    const codes = K.closeCodes(kind);
    if (!code || !note || (!codes.includes(code) && code !== t.close_code)) {
      flash(req, 'error', 'Vælg en lukkekode og skriv en lukketekst, før sagen lukkes.');
      return res.redirect(`/tickets/${t.id}`);
    }
    f.close_code = code; f.close_note = note;
  } else if (!nowClosed) { f.close_code = null; f.close_note = null; }
  f.closed_at = nowClosed ? t.closed_at || lib.sqlNow() : null;
  if (kind === 'incident') f.resolved_at = status === 'resolved' ? t.resolved_at || lib.sqlNow() : null;
  db.prepare(`UPDATE tickets SET ${Object.keys(f).map((k) => `${k}=@${k}`).join(',')} WHERE id=@id`).run({ ...f, id: t.id });
  if (kind === 'incident' && status !== 'open' && !t.first_response_at) db.prepare("UPDATE tickets SET first_response_at=datetime('now') WHERE id=?").run(t.id);
  const news = []; // det, kunden får mail om
  if (kind === 'incident' && f.priority !== t.priority && !nowClosed) news.push(`Prioritet: ${lib.PRIORITIES[t.priority]} → ${lib.PRIORITIES[f.priority]}`);
  if (status !== t.status) {
    sysMsg(t.id, req.user.id, `Status: ${K.STATUS[kind][t.status] || t.status} → ${K.STATUS[kind][status]}${f.close_code ? `\nLukkekode: ${f.close_code}\n${f.close_note}` : ''}`, 1);
    // Kunden får besked om de statusskift, der betyder noget for dem
    const say = { open: wasClosed ? 'Sagen er åbnet igen, og vi arbejder videre med den.' : null, active: 'Vi er gået i gang med projektet.', on_hold: 'Projektet er sat på pause.',
      cancelled: 'Sagen er annulleret.', resolved: 'Vi har markeret sagen som løst. Svar på denne mail, hvis problemet ikke er væk, så åbner vi den igen.', waiting: 'Vi venter på svar fra jer for at komme videre. Svar gerne på denne mail.',
      in_progress: kind === 'change' ? 'Vi går i gang med ændringen nu.' : 'Vi er gået i gang med sagen.', completed: 'Ændringen er gennemført.', failed: 'Ændringen gik ikke som planlagt og er rullet tilbage. Vi vender tilbage med en ny plan.', done: 'Projektet er afsluttet. Tak for samarbejdet.' }[status];
    if (say) news.push(`Status: ${K.STATUS[kind][status]}\n\n${say}${f.close_note ? `\n\nLøsning:\n${f.close_note}` : ''}`);
  } else if (nowClosed && f.close_code && (f.close_code !== t.close_code || f.close_note !== t.close_note)) {
    sysMsg(t.id, req.user.id, `Lukning rettet\nLukkekode: ${f.close_code}\n${f.close_note}`, 1);
  }
  const min = (s) => String(s || '').slice(0, 16);
  if (b.details && !nowClosed && kind === 'change' && status !== 'draft' && f.planned_start && f.planned_end && (min(f.planned_start) !== min(t.planned_start) || min(f.planned_end) !== min(t.planned_end)))
    news.push(`Nyt tidspunkt for ændringen: ${lib.fmtDate(f.planned_start)} til ${lib.fmtDate(f.planned_end)}`);
  if (b.details && !nowClosed && kind === 'project' && f.due_date && f.due_date !== t.due_date) news.push(`Ny deadline for projektet: ${lib.fmtDate(f.due_date)}`);
  if (news.length && kind !== 'problem' && b.silent !== '1') bg(mail().notifyCustomer(t.id, news.join('\n\n'), { intro: 'Der er nyt i jeres sag.' }));
  // Et løst problem lukker de åbne incidents, der hører til det
  if (kind === 'problem' && status === 'resolved' && t.status !== 'resolved') require('../alarms').resolveProblem(t.id, req.user.id);
  audit(req.user.id, `${kind}.updated`, t.customer_id, `${K.ref(t)} → ${status}${f.close_code ? ` (${f.close_code})` : ''}`, req.ip);
  if (nowClosed && !wasClosed) db.prepare("UPDATE access_grants SET status='revoked', revoked_at=datetime('now'), revoked_by=? WHERE ticket_id=? AND status='active'").run(req.user.id, t.id);
  res.redirect(`/tickets/${t.id}`);
});

// ---------- Change: godkendelse ----------
router.post('/tickets/:id/request-approval', requireRole('director', 'support'), (req, res) => {
  const t = getT(req.params.id);
  if (!t || t.kind !== 'change') return res.status(404).end();
  db.prepare("UPDATE tickets SET status='awaiting_approval', approval=NULL, approved_at=NULL, approved_by=NULL, approved_name=NULL WHERE id=?").run(t.id);
  sysMsg(t.id, req.user.id, `Vi beder om jeres godkendelse af denne ændring${t.planned_start ? `, planlagt ${lib.fmtDate(t.planned_start)} til ${lib.fmtDate(t.planned_end)}` : ''}. Godkend eller afvis den her i portalen.`);
  audit(req.user.id, 'change.approval_requested', t.customer_id, K.ref(t), req.ip);
  bg(mail().notifyCustomer(t.id, [
    `Vi beder om jeres godkendelse af en ændring: ${t.subject}`,
    t.planned_start ? `Hvornår: ${lib.fmtDate(t.planned_start)} til ${lib.fmtDate(t.planned_end)}` : '',
    t.impact ? `Det mærker I: ${t.impact}` : '', `Risiko: ${(K.RISKS[t.risk] || '–').toLowerCase()}`,
    'Godkend eller afvis ændringen i portalen (linket nedenfor). Svarer I på mailen, kommer svaret i sagen, men godkendelsen skal gives i portalen.',
  ].filter(Boolean).join('\n\n'), { must: true }));
  flash(req, 'ok', 'Changen er sendt til godkendelse. Kunden kan godkende den i portalen.');
  res.redirect(`/tickets/${t.id}`);
});

router.post('/tickets/:id/approve', requireLogin, (req, res) => {
  const t = getT(req.params.id);
  if (!t || t.kind !== 'change' || !canSee(req.user, t)) return res.status(404).end();
  const isCust = req.user.role === 'customer';
  if (isCust && t.status !== 'awaiting_approval') { flash(req, 'error', 'Changen afventer ikke godkendelse.'); return res.redirect(`/portal/tickets/${t.id}`); }
  if (!isCust && !is(req.user, 'director', 'support')) return res.status(403).end();
  const ok = req.body.decision !== 'reject';
  const name = isCust ? req.user.name : txt(req.body.approved_name, 120) || 'kunden';
  const how = isCust ? 'i portalen' : (txt(req.body.how, 60) || 'telefonisk') + `, registreret af ${req.user.name}`;
  db.prepare("UPDATE tickets SET status=?, approval=?, approved_by=?, approved_name=?, approved_at=datetime('now'), approval_note=? WHERE id=?")
    .run(ok ? 'approved' : 'rejected', ok ? 'approved' : 'rejected', isCust ? req.user.id : null, name, txt(req.body.note, 2000), t.id);
  if (!ok) db.prepare('UPDATE tickets SET close_code=?, close_note=?, closed_at=COALESCE(closed_at, datetime(\'now\')) WHERE id=?').run('Afvist', `Afvist af ${name}.${req.body.note ? ' ' + txt(req.body.note, 2000) : ''}`, t.id);
  sysMsg(t.id, req.user.id, `${ok ? 'Godkendt' : 'Afvist'} af ${name} (${how}).${req.body.note ? '\n' + req.body.note : ''}`);
  audit(req.user.id, ok ? 'change.approved' : 'change.rejected', t.customer_id, `${K.ref(t)} af ${name}`, req.ip);
  if (isCust) bg(mail().notifyStaff(t.id, `Ændringen er ${ok ? 'godkendt' : 'afvist'}.${req.body.note ? '\n\n' + req.body.note : ''}`, name));
  else bg(mail().notifyCustomer(t.id, `Ændringen er ${ok ? 'godkendt' : 'afvist'} af ${name} (${txt(req.body.how, 60) || 'telefonisk'}).`, { intro: 'Der er nyt i jeres sag.' }));
  flash(req, 'ok', ok ? 'Tak. Ændringen er godkendt.' : 'Ændringen er afvist.');
  res.redirect(isCust ? `/portal/tickets/${t.id}` : `/tickets/${t.id}`);
});

// ---------- Projekt: opgaver ----------
router.post('/tickets/:id/tasks', requireRole('director', 'support'), (req, res) => {
  const t = getT(req.params.id);
  if (t && req.body.title) {
    const max = db.prepare('SELECT COALESCE(MAX(sort),0) m FROM project_tasks WHERE ticket_id=?').get(t.id).m;
    db.prepare('INSERT INTO project_tasks(ticket_id,title,assigned_to,due_date,sort) VALUES (?,?,?,?,?)').run(t.id, txt(req.body.title, 300), num(req.body.assigned_to), txt(req.body.due_date, 10), max + 1);
  }
  res.redirect(`/tickets/${req.params.id}#opgaver`);
});
router.post('/tasks/:tid/toggle', requireRole('director', 'support'), (req, res) => {
  const k = db.prepare('SELECT * FROM project_tasks WHERE id=?').get(req.params.tid);
  if (k) db.prepare("UPDATE project_tasks SET done=?, done_at=CASE WHEN ?=1 THEN datetime('now') ELSE NULL END WHERE id=?").run(k.done ? 0 : 1, k.done ? 0 : 1, k.id);
  res.redirect(`/tickets/${k ? k.ticket_id : ''}#opgaver`);
});
router.post('/tasks/:tid/delete', requireRole('director', 'support'), (req, res) => {
  const k = db.prepare('SELECT * FROM project_tasks WHERE id=?').get(req.params.tid);
  if (k) db.prepare('DELETE FROM project_tasks WHERE id=?').run(k.id);
  res.redirect(`/tickets/${k ? k.ticket_id : ''}#opgaver`);
});

// ---------- Planlagt vedligehold (PME) ----------
router.post('/customers/:id/maintenance', requireRole('director', 'support'), (req, res) => {
  const b = req.body, cid = Number(req.params.id);
  const t = b.ticket_id ? db.prepare('SELECT * FROM tickets WHERE id=? AND customer_id=?').get(b.ticket_id, cid) : null;
  try {
    K.saveMaintenance({ customerId: cid, ticketId: t?.id, title: txt(b.title, 200) || (t ? t.subject : 'Planlagt vedligehold'), startsLocal: b.starts, endsLocal: b.ends, deviceIds: b.devices, userId: req.user.id });
    audit(req.user.id, 'maintenance.created', cid, `${b.starts} → ${b.ends}`, req.ip);
    if (t) {
      const w = `${lib.fmtDate(K.toIso(b.starts))} til ${lib.fmtDate(K.toIso(b.ends))}`;
      sysMsg(t.id, req.user.id, `Vedligeholdsvindue: ${w}. Udfald i vinduet tæller ikke i oppetiden.`);
      if (t.kind !== 'problem') bg(mail().notifyCustomer(t.id, `Vi har planlagt vedligehold: ${w}. Udstyr kan være kortvarigt utilgængeligt i den tid.`, { intro: 'Der er nyt i jeres sag.' }));
    }
    flash(req, 'ok', 'Vedligeholdsvinduet er oprettet. Udfald i vinduet tæller ikke i oppetiden, og der sendes ingen alarmer.');
  } catch (e) { flash(req, 'error', e.message); }
  res.redirect(b.back || `/customers/${cid}?tab=maint`);
});
// Ret et eksisterende vindue: navn, tidspunkt og hvilket udstyr der er med
router.post('/maintenance/:id', requireRole('director', 'support'), (req, res) => {
  const b = req.body, m = db.prepare('SELECT * FROM maintenance WHERE id=?').get(req.params.id);
  if (!m) return res.status(404).render('error', { title: 'Ikke fundet', message: 'Vedligeholdsvinduet findes ikke.' });
  const back = `/customers/${m.customer_id}?tab=maint`;
  const devs = db.prepare('SELECT id, name FROM devices WHERE customer_id=?').all(m.customer_id);
  const name = new Map(devs.map((d) => [d.id, d.name]));
  // Kun kundens egne enheder kan komme med
  const ids = [].concat(b.devices || []).map(Number).filter((id) => name.has(id));
  const before = m.device_ids ? m.device_ids.split(',').filter(Boolean).map(Number) : null;
  try {
    K.saveMaintenance({ id: m.id, customerId: m.customer_id, title: txt(b.title, 200) || m.title, startsLocal: b.starts, endsLocal: b.ends, deviceIds: ids });
    const after = ids.length ? ids : null, list = (a) => a.map((id) => name.get(id) || '#' + id).join(', ');
    const ch = [];
    if ((txt(b.title, 200) || m.title) !== m.title) ch.push(`navn: ${m.title} → ${txt(b.title, 200)}`);
    const s = K.toIso(b.starts), e = K.toIso(b.ends);
    if (s !== m.starts_at || e !== m.ends_at) ch.push(`tid: ${lib.fmtDate(s)} til ${lib.fmtDate(e)}`);
    if (!before && after) ch.push(`udstyr: kun ${list(after)} (før alt udstyr)`);
    else if (before && !after) ch.push('udstyr: alt udstyr');
    else if (before && after) {
      const add = after.filter((x) => !before.includes(x)), rem = before.filter((x) => !after.includes(x));
      if (add.length) ch.push(`tilføjet: ${list(add)}`);
      if (rem.length) ch.push(`fjernet: ${list(rem)}`);
    }
    audit(req.user.id, 'maintenance.updated', m.customer_id, `${m.title}${ch.length ? ': ' + ch.join('; ') : ''}`, req.ip);
    if (m.ticket_id && ch.length) sysMsg(m.ticket_id, req.user.id, `Vedligeholdsvinduet er rettet (${ch.join('; ')}).`, 1);
    flash(req, 'ok', ch.length ? 'Vedligeholdsvinduet er gemt, og oppetiden er regnet om.' : 'Ingen ændringer.');
  } catch (err) { flash(req, 'error', err.message); return res.redirect(`${back}&ed=${m.id}`); }
  res.redirect(back);
});
router.post('/maintenance/:id/end',requireRole('director', 'support'), (req, res) => {
  const m = K.endMaintenance(req.params.id);
  if (m) { audit(req.user.id, 'maintenance.ended', m.customer_id, m.title, req.ip); flash(req, 'ok', 'Vedligeholdet er afsluttet. Enhederne overvåges normalt igen.'); }
  res.redirect(req.body.back || (m ? `/customers/${m.customer_id}?tab=maint` : '/alarms'));
});

// ---------- Alarmer og PME ----------
router.get('/alarms', requireRole('director', 'support'), (req, res) => {
  const now = new Date().toISOString();
  const alerts = db.prepare(`SELECT a.*, c.name cname, d.name dname, d.model, u.name ackname FROM alerts a JOIN customers c ON c.id=a.customer_id LEFT JOIN devices d ON d.id=a.device_id LEFT JOIN users u ON u.id=a.acknowledged_by
    WHERE a.resolved_at IS NULL ORDER BY a.acknowledged_by IS NOT NULL, a.created_at DESC`).all();
  const offline = db.prepare("SELECT d.*, c.name cname FROM devices d JOIN customers c ON c.id=d.customer_id WHERE d.status!='online' AND d.source NOT IN ('manual','netbox') ORDER BY d.last_seen").all()
    .map((d) => ({ ...d, pme: K.activeMaintenance(d.customer_id, d.id) }));
  const inPme = K.devicesInMaintenance();
  const upcoming = db.prepare('SELECT m.*, c.name cname FROM maintenance m JOIN customers c ON c.id=m.customer_id WHERE m.starts_at>? AND m.starts_at<? ORDER BY m.starts_at').all(now, new Date(Date.now() + 14 * 864e5).toISOString());
  const changes = db.prepare(`SELECT t.*, c.name cname FROM tickets t JOIN customers c ON c.id=t.customer_id WHERE t.kind='change' AND t.status NOT IN ${K.closedSql} AND t.planned_start IS NOT NULL AND t.planned_end>=? ORDER BY t.planned_start LIMIT 20`).all(now);
  const recent = db.prepare("SELECT a.*, c.name cname FROM alerts a JOIN customers c ON c.id=a.customer_id WHERE a.resolved_at IS NOT NULL ORDER BY a.resolved_at DESC LIMIT 15").all();
  res.render('alarms', { title: 'Alarmer og PME', alerts, offline, inPme, upcoming, changes, recent });
});

router.post('/maintenance/:id/delete', requireRole('director', 'support'), (req, res) => {
  const m = K.deleteMaintenance(req.params.id);
  if (m) { audit(req.user.id, 'maintenance.deleted', m.customer_id, m.title, req.ip); flash(req, 'ok', 'Vedligeholdsvinduet er slettet, og oppetiden er regnet om.'); }
  res.redirect(req.body.back || (m ? `/customers/${m.customer_id}?tab=maint` : '/customers'));
});

module.exports = router;
module.exports.createTicket = createTicket;
