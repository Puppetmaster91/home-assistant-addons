// Gentagende opgaver: faste kontroller (fx kvartalsvis firmwareopdatering eller månedligt backup-tjek), der opretter
// en sag automatisk et antal dage før forfaldsdatoen. En opgave gælder én kunde eller alle aktive kunder (evt. med en bestemt pakke).
// Tjeklisten bliver til opgaver på et projekt og til en liste i beskrivelsen på andre sagstyper.
const { db, audit } = require('./db');
const lib = require('./lib');

db.exec(`
CREATE TABLE IF NOT EXISTS recurring_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER REFERENCES customers(id) ON DELETE CASCADE,  -- NULL = alle aktive kunder (evt. filtreret på pakke)
  package TEXT, title TEXT NOT NULL, body TEXT, checklist TEXT,
  kind TEXT NOT NULL DEFAULT 'incident', priority TEXT NOT NULL DEFAULT 'normal', assigned_to INTEGER REFERENCES users(id),
  every INTEGER NOT NULL DEFAULT 3, unit TEXT NOT NULL DEFAULT 'month', next_on TEXT NOT NULL, lead_days INTEGER NOT NULL DEFAULT 7,
  active INTEGER NOT NULL DEFAULT 1, last_on TEXT, last_count INTEGER, created_by INTEGER REFERENCES users(id), created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_recurring_next ON recurring_tasks(active, next_on);
`);
{ const tc = db.prepare('PRAGMA table_info(tickets)').all().map((c) => c.name);
  if (!tc.includes('recurring_id')) db.exec('ALTER TABLE tickets ADD COLUMN recurring_id INTEGER'); }

const UNITS = { day: ['dag', 'dage'], week: ['uge', 'uger'], month: ['måned', 'måneder'], year: ['år', 'år'] };
const KINDS = { incident: 'Incident (opgave)', change: 'Change', project: 'Projekt med tjekliste' };
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: process.env.TZ || 'Europe/Copenhagen' });
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const validDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !isNaN(Date.parse(s));
function step(d, r) {
  const n = Math.max(1, r.every || 1);
  if (r.unit === 'day') return addDays(d, n);
  if (r.unit === 'week') return addDays(d, 7 * n);
  return require('./renewals').addMonths(d, r.unit === 'year' ? 12 * n : n);
}
const fmt = (d) => d.split('-').reverse().join('.');
const everyText = (r) => (r.every === 1 ? (r.unit === 'month' ? 'Hver måned' : r.unit === 'year' ? 'Hvert år' : `Hver ${UNITS[r.unit][0]}`) : r.unit === 'month' && r.every === 3 ? 'Kvartalsvis' : r.unit === 'month' && r.every === 6 ? 'Halvårligt' : `Hver ${r.every}. ${UNITS[r.unit][0]}`);
const items = (r) => String(r.checklist || '').split(/\r?\n/).map((x) => x.replace(/^\s*[-*•☐]\s*/, '').trim().slice(0, 200)).filter(Boolean);

const clean = (v, n) => String(v ?? '').trim().slice(0, n) || null;
function fields(b) {
  return { customer_id: Number(b.customer_id) || null, package: b.customer_id ? null : lib.PACKAGES[b.package] ? b.package : null,
    title: clean(b.title, 120), body: clean(b.body, 4000), checklist: clean(b.checklist, 4000),
    kind: KINDS[b.kind] ? b.kind : 'incident', priority: lib.PRIORITIES[b.priority] ? b.priority : 'normal', assigned_to: Number(b.assigned_to) || null,
    every: Math.min(60, Math.max(1, Math.round(Number(b.every) || 1))), unit: UNITS[b.unit] ? b.unit : 'month',
    next_on: validDate(b.next_on) ? b.next_on : null, lead_days: Math.min(90, Math.max(0, Math.round(Number(b.lead_days) || 0))), active: b.active === undefined || b.active ? 1 : 0 };
}

const targets = (r) => (r.customer_id ? db.prepare('SELECT * FROM customers WHERE id=?').all(r.customer_id)
  : db.prepare(`SELECT * FROM customers WHERE active=1${r.package ? ' AND package=?' : ''} ORDER BY name`).all(...(r.package ? [r.package] : [])));

// Opretter sagerne for én forekomst (forfaldsdatoen `due`) og returnerer antallet
function create(r, due, userId = null) {
  const { createTicket } = require('./routes/tickets');
  const list = items(r);
  let n = 0;
  for (const c of targets(r)) {
    const fields = { recurring_id: r.id, ...(r.assigned_to ? { assigned_to: r.assigned_to } : {}) };
    if (r.kind === 'project') Object.assign(fields, { start_date: r.lead_days ? addDays(due, -r.lead_days) : due, due_date: due });
    if (r.kind === 'change') Object.assign(fields, { planned_start: require('./cases').toIso(`${due}T08:00`), planned_end: require('./cases').toIso(`${due}T16:00`), change_type: 'standard', needs_approval: 0, risk: 'low' });
    if (r.kind === 'incident') fields.sla_excluded = 1; // planlagt arbejde tæller ikke i SLA
    const body = [`Gentagende opgave (${everyText(r).toLowerCase()}), forfalder ${fmt(due)}.`, r.body || '', r.kind !== 'project' && list.length ? 'Tjekliste:\n' + list.map((x) => '☐ ' + x).join('\n') : ''].filter(Boolean).join('\n\n');
    const id = createTicket({ customerId: c.id, subject: `${r.title} (${fmt(due)})`, body, priority: r.priority, userId, source: 'recurring', kind: r.kind, fields });
    if (r.kind === 'project') { const ins = db.prepare('INSERT INTO project_tasks(ticket_id,title,sort,due_date,assigned_to) VALUES (?,?,?,?,?)'); list.forEach((x, i) => ins.run(id, x, i, due, r.assigned_to || null)); }
    n++;
  }
  db.prepare('UPDATE recurring_tasks SET last_on=?, last_count=? WHERE id=?').run(due, n, r.id);
  return n;
}

// Opretter sager for de opgaver, hvis forfaldsdato minus forvarsel er nået, og rykker datoen frem.
// Er portalen nede i en periode, laves kun én forekomst, og datoen springer frem til næste fremtidige.
function run() {
  const t = today(); let made = 0;
  for (const r of db.prepare('SELECT * FROM recurring_tasks WHERE active=1').all()) {
    if (addDays(r.next_on, -r.lead_days) > t) continue;
    let next = step(r.next_on, r);
    while (addDays(next, -r.lead_days) <= t && next <= t) next = step(next, r);
    db.prepare('UPDATE recurring_tasks SET next_on=? WHERE id=?').run(next, r.id); // før oprettelsen, så en fejl ikke giver dubletter hvert minut
    try { const n = create(r, r.next_on); made += n; audit(null, 'recurring.created', r.customer_id, `${r.title}: ${n} ${n === 1 ? 'sag' : 'sager'}`); }
    catch (e) { console.error('Gentagende opgave fejlede:', r.title, e.message); }
  }
  return made;
}
let lastMin = 0;
function tick() { if (Date.now() - lastMin < 5 * 60e3) return; lastMin = Date.now(); try { run(); } catch (e) { console.error('Gentagende opgaver:', e.message); } }

const list = (where = '1=1', ...args) => db.prepare(`SELECT r.*, c.name cname, u.name aname FROM recurring_tasks r LEFT JOIN customers c ON c.id=r.customer_id LEFT JOIN users u ON u.id=r.assigned_to WHERE ${where} ORDER BY r.active DESC, r.next_on`).all(...args)
  .map((r) => ({ ...r, everyText: everyText(r), createOn: addDays(r.next_on, -r.lead_days), open: db.prepare(`SELECT COUNT(*) n FROM tickets WHERE recurring_id=? AND status NOT IN ${require('./cases').closedSql}`).get(r.id).n }));

module.exports = { UNITS, KINDS, fields, create, run, tick, list, step, everyText, items, targets };
