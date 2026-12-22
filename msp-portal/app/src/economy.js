// Økonomisk overblik: tid og materialer, der ikke er faktureret (med klippekort regnet fra), forfaldne fakturaer
// med rykkertekst, og fortjeneste pr. kunde. Læser kun; fakturaerne laves i billing.js. Beløb er uden moms, undtagen i rykkere.
const { db, getSettings } = require('./db');
const lib = require('./lib');
const B = require('./billing');
const HC = require('./hourcards');
const MI = require('./mileage');
const COMPANY = require('./company');

db.exec(`CREATE TABLE IF NOT EXISTS invoice_reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  level INTEGER NOT NULL, via TEXT NOT NULL, to_addr TEXT, user_id INTEGER, created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_invrem ON invoice_reminders(invoice_id);`);

const r2 = (n) => Math.round(n * 100) / 100;
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: process.env.TZ || 'Europe/Copenhagen' });
const addDays = (d, n) => new Date(Date.parse(d + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const addMonth = (p, n) => { const [y, m] = p.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7); };
const lines = (id) => db.prepare('SELECT * FROM invoice_lines WHERE invoice_id=?').all(id);

// ---------- Ikke-faktureret ----------
// Glemt tid: ældre end LATE_DAYS, eller fra en tidligere måned, som kunden allerede har fået en faktura for
// Udskudt tid tæller først som glemt efter HOLD_DAYS
const LATE_DAYS = 45, HOLD_DAYS = 180;
const lateSql = "(t.date<@hold OR (t.deferred IS NULL AND (t.date<@old OR (t.date<@month AND EXISTS (SELECT 1 FROM invoices i WHERE i.customer_id=t.customer_id AND i.source IS NULL AND i.period>=substr(t.date,1,7))))))";
const lateArgs = () => { const d = today(); return { hold: addDays(d, -HOLD_DAYS), old: addDays(d, -LATE_DAYS), month: d.slice(0, 8) + '01' }; };
const FREE = lib.PKG.FREE_SQL;

// Kundens ufakturerede tid og materialer, regnet som i billing.generate: klippekort bruges først (ældste kort først).
// value er det beløb, der vil blive faktureret; cardValue er den del af klippekortenes pris, tiden bruger.
function pending(c, s = getSettings()) {
  const left = new Map();
  const cards = db.prepare('SELECT * FROM hour_cards WHERE customer_id=? ORDER BY bought_on, id').all(c.id);
  for (const h of cards) left.set(h.id, Math.max(0, Math.round(h.hours * 60) - HC.usedMin(h.id)));
  const times = db.prepare(`SELECT t.*, k.kind tkind, k.subject tsubject, k.created_at tcreated, u.name uname, ${lateSql} late FROM time_entries t
    LEFT JOIN tickets k ON k.id=t.ticket_id LEFT JOIN users u ON u.id=t.user_id WHERE t.customer_id=@cid AND t.billable=1 AND t.invoice_id IS NULL ORDER BY t.date`).all({ cid: c.id, ...lateArgs() })
    .map((t) => {
      let rest = t.minutes; const used = [];
      for (const h of cards) {
        if (rest <= 0) break;
        if (h.bought_on > t.date || (h.expires_on && h.expires_on < t.date)) continue;
        const m = Math.min(left.get(h.id), rest); if (m <= 0) continue;
        left.set(h.id, left.get(h.id) - m); rest -= m; used.push({ id: h.id, minutes: m });
      }
      return { ...t, late: !!t.late, used, covered: t.minutes - rest, value: r2(r2(rest / 60) * B.rateOf(t, c, s)) };
    });
  const mats = db.prepare('SELECT * FROM materials WHERE customer_id=? AND invoice_id IS NULL ORDER BY date').all(c.id).map((m) => ({ ...m, value: r2(m.qty * m.unit_price) }));
  // Godkendt kørsel, der faktureres kunden
  const trips = MI.unbilled(c.id, '9999-12-31').map((m) => ({ ...m, value: r2(m.km * MI.billRate()) }));
  return { times, mats, trips, left };
}
const sum = (a, f) => a.reduce((x, y) => x + f(y), 0);
// Det ufakturerede for én kunde lagt sammen
function summary(c, s = getSettings()) {
  const p = pending(c, s), late = p.times.filter((t) => t.late);
  const all = [...p.times, ...p.mats, ...p.trips];
  return { id: c.id, name: c.name, deferred: all.every((x) => x.deferred) ? (all.some((x) => x.deferred === 'manual') ? 'manual' : 'min') : null, minutes: sum(p.times, (t) => t.minutes), covered: sum(p.times, (t) => t.covered), timeValue: r2(sum(p.times, (t) => t.value)), mat: r2(sum(p.mats, (m) => m.value)), km: r2(sum(p.trips, (m) => m.km)), kmValue: r2(sum(p.trips, (m) => m.value)),
    deferredValue: r2(sum(all.filter((x) => x.deferred), (x) => x.value)), late, lateMinutes: sum(late, (t) => t.minutes), lateValue: r2(sum(late, (t) => t.value)) };
}
// Alle betalende kunder med noget ufaktureret, glemt tid øverst
function unbilled() {
  const s = getSettings();
  return db.prepare(`SELECT * FROM customers c WHERE package NOT IN ${FREE} AND (EXISTS (SELECT 1 FROM time_entries t WHERE t.customer_id=c.id AND t.billable=1 AND t.invoice_id IS NULL)
    OR EXISTS (SELECT 1 FROM materials m WHERE m.customer_id=c.id AND m.invoice_id IS NULL)
    OR EXISTS (SELECT 1 FROM mileage k WHERE k.customer_id=c.id AND ${MI.UNBILLED})) ORDER BY name`).all().map((c) => summary(c, s)).sort((a, b) => b.lateMinutes - a.lateMinutes || b.timeValue + b.mat + b.kmValue - a.timeValue - a.mat - a.kmValue);
}
// Til menuen: forfaldne fakturaer plus kunder med glemt tid
const badCount = () => overdue().length + db.prepare(`SELECT COUNT(DISTINCT t.customer_id) n FROM time_entries t JOIN customers c ON c.id=t.customer_id
  WHERE t.billable=1 AND t.invoice_id IS NULL AND c.package NOT IN ${FREE} AND ${lateSql}`).get(lateArgs()).n;

// ---------- Forfaldne fakturaer og rykkere ----------
// Forfalden ifølge Dinero, eller sendt med en forfaldsdato, der er passeret. Kladder i Dinero er ikke sendt til kunden.
const OVERDUE = "i.status='exported' AND lower(COALESCE(i.dinero_status,'')) NOT IN ('draft','credited','covered') AND (lower(COALESCE(i.dinero_status,''))='overdue' OR substr(i.due_date,1,10)<@d)";
const LEVELS = { 1: 'Venlig påmindelse', 2: 'Rykker', 3: 'Sidste rykker før inkasso' };
const reminders = (id) => db.prepare('SELECT r.*, u.name uname FROM invoice_reminders r LEFT JOIN users u ON u.id=r.user_id WHERE r.invoice_id=? ORDER BY r.id').all(id);
// Beløbet, kunden skal betale: Dineros eget tal, ellers fakturaens total med moms
const gross = (i, s = getSettings()) => i.dinero_total ?? r2(i.total * (1 + lib.vatRate(s) / 100));
function overdue(id = null) {
  const s = getSettings(), d = today();
  return db.prepare(`SELECT i.*, c.name cname, c.email cemail, c.contact_name FROM invoices i JOIN customers c ON c.id=i.customer_id WHERE ${OVERDUE}${id ? ' AND i.id=@id' : ''} ORDER BY i.due_date`).all(id ? { d, id } : { d })
    .map((i) => ({ ...i, due_date: i.due_date ? i.due_date.slice(0, 10) : null, gross: gross(i, s), rem: reminders(i.id) }))
    .map((i) => ({ ...i, days: i.due_date ? Math.max(0, Math.round((Date.parse(d) - Date.parse(i.due_date)) / 864e5)) : null, next: Math.min(3, Math.max(0, ...i.rem.map((r) => r.level)) + 1) }));
}
const dk = (d) => `${Number(d.slice(8))}.${Number(d.slice(5, 7))}.${d.slice(0, 4)}`;
// Færdig tekst på dansk (til kunden, uanset portalens sprog). Gebyr og renter lægges ikke på.
function reminderText(i, level, s = getSettings()) {
  const no = /\d/.test(i.dinero_ref || '') ? i.dinero_ref : `#${i.id}`, amount = lib.kr(i.gross), co = COMPANY.info(s);
  const due = i.due_date ? `, som forfaldt den ${dk(i.due_date)}` : '';
  const pay = co.bank ? `Beløbet kan overføres til ${co.bank}. Skriv fakturanummer ${no} ved betalingen.` : 'Brug betalingsoplysningerne på fakturaen.';
  const by = dk(addDays(today(), level === 1 ? 8 : 10));
  const body = {
    1: [`Vi kan ikke se, at faktura ${no} på ${amount}${due}, er betalt. Den er måske bare blevet overset.`, `Vi beder dig betale senest den ${by}. ${pay}`],
    2: [`Vi har tidligere skrevet om faktura ${no} på ${amount}${due}. Vi har stadig ikke registreret betalingen.`, `Vi beder dig betale senest den ${by}. ${pay}`, 'Er der noget galt med fakturaen, eller har du brug for en betalingsaftale, så kontakt os.'],
    3: [`Trods tidligere henvendelser er faktura ${no} på ${amount}${due}, stadig ikke betalt.`, `Betaler du ikke senest den ${by}, kan vi sende kravet til inkasso uden yderligere varsel. Det kan give ekstra omkostninger for dig.`, pay],
  }[level].map((t) => (due ? t : t.replace(`${amount}, `, `${amount} `)).replace('kr..', 'kr.'));
  return { subject: `${level === 1 ? 'Påmindelse' : level === 2 ? 'Rykker' : 'Sidste rykker'}: faktura ${no}`,
    body: [`Hej${i.contact_name ? ' ' + i.contact_name.split(' ')[0] : ''}`, ...body, 'Har du betalt inden for de seneste dage, kan du se bort fra denne besked.', `Venlig hilsen\n${[co.name, co.contact].filter(Boolean).join('\n')}`].join('\n\n') };
}
const logReminder = (id, level, via, to, userId) => db.prepare('INSERT INTO invoice_reminders(invoice_id,level,via,to_addr,user_id) VALUES (?,?,?,?,?)').run(id, level, via, to, userId);

// ---------- Fortjeneste pr. kunde ----------
// De seneste `months` hele måneder. Indtægten er det, kunden betaler for aftale og arbejde:
//  - fakturalinjer i perioden (kladder tæller med) og ufaktureret tid fra perioden
//  - faste abonnementer fordeles på de måneder, de dækker
//  - klippekort tæller, når timerne bruges (og resten, når kortet udløber), ikke når de købes
// Varer (materialer pr. stk.) og licenser står for sig, fordi indkøbsprisen ikke kendes.
const costRate = (s = getSettings()) => (Number(s.cost_rate) > 0 ? Number(s.cost_rate) : null);
// Kundens tal pr. måned (YYYY-MM → { work, goods, min, nb }) og perioder med en faktura
function ledger(c, s = getSettings()) {
  const by = new Map(), p = pending(c, s), free = lib.PKG.billing(c.package) === 'free';
  const at = (d) => { const k = d.slice(0, 7); if (!by.has(k)) by.set(k, { work: 0, goods: 0, min: 0, nb: 0 }); return by.get(k); };
  const cardPrice = new Map(), cards = db.prepare('SELECT * FROM hour_cards WHERE customer_id=?').all(c.id);
  for (const l of db.prepare('SELECT l.*, COALESCE(l.period, i.period) period FROM invoice_lines l JOIN invoices i ON i.id=l.invoice_id WHERE i.customer_id=?').all(c.id)) {
    const net = B.net(l);
    if (l.subscription_id) {
      const pm = Number((l.description.match(/\((\d+) mdr\.\)/) || [])[1]) || 1;
      for (let k = 0; k < pm; k++) at(addMonth(l.period, k)).work += net / pm;
    } else if (l.hour_card_id) { const h = cards.find((x) => x.id === l.hour_card_id); if (h) cardPrice.set(h.id, net / (h.hours * 60)); }
    else if (l.renewal_id || (l.material_id && l.unit !== 'timer')) at(l.period).goods += net;
    else at(l.period).work += net;
  }
  for (const h of cards) {
    if (!cardPrice.has(h.id)) cardPrice.set(h.id, h.price / (h.hours * 60));
    for (const u of db.prepare('SELECT u.minutes, t.date FROM hour_card_use u JOIN time_entries t ON t.id=u.time_entry_id WHERE u.card_id=?').all(h.id)) at(u.date).work += u.minutes * cardPrice.get(h.id);
    if (h.expires_on && h.expires_on < today()) at(h.expires_on).work += p.left.get(h.id) * cardPrice.get(h.id);
  }
  if (!free) {
    for (const t of p.times) at(t.date).work += t.value + sum(t.used, (u) => u.minutes * cardPrice.get(u.id));
    for (const m of p.mats) at(m.date)[m.unit === 'timer' ? 'work' : 'goods'] += m.value;
    for (const m of p.trips) at(m.date).work += m.value;
  }
  for (const t of db.prepare('SELECT substr(date,1,7) d, SUM(minutes) n, SUM(CASE WHEN billable=1 THEN 0 ELSE minutes END) nb FROM time_entries WHERE customer_id=? GROUP BY d').all(c.id)) { at(t.d).min += t.n; at(t.d).nb += t.nb; }
  return { by, periods: new Set(db.prepare('SELECT period FROM invoices WHERE customer_id=@c UNION SELECT l.period FROM invoice_lines l JOIN invoices i ON i.id=l.invoice_id WHERE i.customer_id=@c AND l.period IS NOT NULL').all({ c: c.id }).map((i) => i.period)) };
}
function profit(months = 12, customerId = null) {
  const s = getSettings(), cur = today().slice(0, 7), from = addMonth(cur, -months), to = addMonth(cur, -1), keys = Array.from({ length: months }, (_, k) => addMonth(from, k));
  const cost = costRate(s);
  const rows = [];
  for (const c of db.prepare(`SELECT * FROM customers${customerId ? ' WHERE id=?' : ''} ORDER BY name`).all(...(customerId ? [customerId] : []))) {
    if (lib.PKG.isOwn(c.package)) continue;
    const billing = lib.PKG.billing(c.package), L = ledger(c, s), ms = keys.map((k) => L.by.get(k)).filter(Boolean);
    const work = sum(ms, (m) => m.work), goods = sum(ms, (m) => m.goods), tm = { n: sum(ms, (m) => m.min), nb: sum(ms, (m) => m.nb) };
    if (!tm.n && Math.abs(work) < 0.005 && Math.abs(goods) < 0.005) continue;
    const hours = tm.n / 60, rate = lib.hourlyRate(c, s), perHour = hours ? work / hours : null;
    // Måneder, hvor driften burde være faktureret, men hvor der ingen faktura er
    const since = (c.created_at || '').slice(0, 7), until = c.active === 0 && c.ended_at ? c.ended_at.slice(0, 7) : to;
    const live = keys.filter((k) => k >= since && k <= until);
    const missing = billing === 'monthly' && lib.driftPrice(c) > 0 ? live.filter((k) => !L.periods.has(k)).length : 0;
    const result = cost ? work - hours * cost : null;
    const low = billing !== 'free' && perHour != null && perHour < rate - 0.5;
    rows.push({ id: c.id, name: c.name, package: c.package, billing, active: c.active !== 0, hours, nonBillable: tm.nb / 60, work: r2(work), goods: r2(goods), rate, perHour, cost: cost ? r2(hours * cost) : null, result: result == null ? null : r2(result),
      margin: result != null && work > 0 ? Math.round((result / work) * 100) : null, missing, state: billing === 'free' ? 'free' : result != null && result < 0 ? 'loss' : low ? 'low' : 'ok',
      // Så meget skal den faste månedspris op, før timerne er betalt til kundens timepris. Vises ikke, når der mangler fakturaer.
      raise: billing === 'monthly' && low && !missing && c.active !== 0 ? Math.ceil((hours * rate - work) / Math.max(1, live.length)) : null });
  }
  // Uden kostpris sorteres efter, hvor langt kunden ligger fra sin timepris
  const key = (r) => (r.state === 'free' ? 1e12 : r.result ?? (r.perHour == null ? 1e9 : r.work - r.hours * r.rate));
  rows.sort((a, b) => key(a) - key(b));
  return { rows, from, to, months, cost, total: { work: r2(sum(rows, (r) => r.work)), hours: sum(rows, (r) => r.hours), result: cost ? r2(sum(rows, (r) => r.result)) : null } };
}

// Alt om én kundes økonomi til fanen Fakturering på kunden (og det korte tal på overblikket med brief)
function customer(c, { brief = false } = {}) {
  const s = getSettings(), free = lib.PKG.billing(c.package) === 'free';
  const od = new Map(overdue().filter((i) => i.customer_id === c.id).map((i) => [i.id, i]));
  const invoices = db.prepare('SELECT * FROM invoices WHERE customer_id=? ORDER BY period DESC, id DESC').all(c.id)
    .map((i) => ({ ...i, gross: gross(i, s), overdue: od.has(i.id), sent: i.status === 'exported' && !/^(draft|credited|covered)$/i.test(i.dinero_status || ''), settled: /^(credited|covered)$/.test(i.dinero_status || '') }));
  const unpaid = invoices.filter((i) => i.sent), ready = invoices.filter((i) => i.status !== 'paid' && !i.sent && !i.settled);
  const out = { free, pend: free ? null : summary(c, s), unpaid: r2(sum(unpaid, (i) => i.gross)), unpaidN: unpaid.length, overdueN: od.size, overdueSum: r2(sum([...od.values()], (i) => i.gross)), ready: r2(sum(ready, (i) => i.total)), readyN: ready.length };
  if (out.pend) out.pend.total = r2(out.pend.timeValue + out.pend.mat + out.pend.kmValue);
  if (brief) return out;
  const { by } = ledger(c, s), cur = today().slice(0, 7), cost = costRate(s), E0 = { work: 0, goods: 0, min: 0, nb: 0 };
  const first = [...by.keys()].filter((k) => k <= cur).sort()[0];
  const years = [];
  for (let y = Number(cur.slice(0, 4)); first && y >= Number(first.slice(0, 4)); y--) {
    const ms = [...by].filter(([k]) => k.startsWith(String(y)) && k <= cur).map((x) => x[1]), work = sum(ms, (m) => m.work), hours = sum(ms, (m) => m.min) / 60;
    years.push({ y, now: y === Number(cur.slice(0, 4)), from: y === Number(first.slice(0, 4)) && first.slice(5) !== '01' ? first : null, work: r2(work), goods: r2(sum(ms, (m) => m.goods)), hours, perHour: hours ? work / hours : null, result: cost ? r2(work - hours * cost) : null });
  }
  // Ændring kun mellem to hele år; et påbegyndt år kan ikke sammenlignes
  // Importerede år uden timer: indtægten kendes, men ikke tiden, så fortjenesten kan ikke regnes ud
  const old = invoices.filter((i) => i.source).map((i) => i.period);
  for (const r of years) if (!r.hours && old.some((p) => p.startsWith(String(r.y)))) r.result = null;
  years.forEach((r, i) => { const p = years[i + 1]; r.change = p && !r.now && !p.from && p.work > 0 ? Math.round(((r.work - p.work) / p.work) * 100) : null; });
  const keys = Array.from({ length: 12 }, (_, k) => addMonth(cur, k - 12)), months = keys.map((k) => ({ k, ...(by.get(k) || E0) }));
  const row = profit(12, c.id).rows[0] || null;
  if (row && !row.hours && old.some((p) => keys.includes(p))) row.result = null;
  return { ...out, invoices, years, months, cost, trend: require('./hr').trend(months.map((m) => m.work)), row };
}

// ---------- Dagen i dag ----------
const localDay = (iso) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: process.env.TZ || 'Europe/Copenhagen' });
// Frister og sager, der skal ske noget med i dag. mine: kun egne og dem, ingen har taget.
function day(user, mine) {
  const K = require('./cases'), SLA = require('./sla'), d = today();
  const own = (t) => !mine || !t.assigned_to || t.assigned_to === user.id;
  const dl = SLA.open().filter((t) => own(t) && (t.sla === 'breached' || t.sla === 'warning' || (t.d.next && localDay(SLA.ms(t.d.next)) <= d)));
  const seen = new Set(dl.map((t) => t.id));
  const tasks = db.prepare(`SELECT p.*, u.name aname FROM project_tasks p LEFT JOIN users u ON u.id=p.assigned_to WHERE p.done=0 AND p.due_date<=? ORDER BY p.due_date`).all(d);
  const cases = db.prepare(`SELECT t.*, c.name cname, u.name aname FROM tickets t JOIN customers c ON c.id=t.customer_id LEFT JOIN users u ON u.id=t.assigned_to WHERE t.status NOT IN ${K.closedSql}`).all()
    .filter((t) => !seen.has(t.id)).map((t) => {
      const why = [], tk = tasks.filter((x) => x.ticket_id === t.id && (!mine || own(t) || x.assigned_to === user.id));
      const start = t.kind === 'change' && t.planned_start ? localDay(t.planned_start) : null;
      if (start && start < d) why.push(['bad', 'skulle være udført']);
      if (start === d) why.push(['warn', 'planlagt i dag']);
      if (t.kind === 'project' && t.due_date) { if (t.due_date < d) why.push(['bad', 'deadline overskredet']); else if (t.due_date === d) why.push(['warn', 'deadline i dag']); }
      if (tk.length) why.push([tk.some((x) => x.due_date < d) ? 'bad' : 'warn', tk.length === 1 ? '1 opgave forfalder' : `${tk.length} opgaver forfalder`]);
      if (localDay(SLA.ms(t.created_at)) === d) why.push(['info', 'ny i dag']);
      if (!t.assigned_to && t.kind === 'incident') why.push(['info', 'ikke tildelt']);
      if (t.assigned_to === user.id && ['in_progress', 'investigating', 'active'].includes(t.status)) why.push(['info', 'du er i gang']);
      return { ...t, why, keep: own(t) || tk.length };
    }).filter((t) => t.why.length && t.keep);
  const w = (t) => (t.why.some((x) => x[0] === 'bad') ? 0 : t.why.some((x) => x[0] === 'warn') ? 1 : 2), P = { critical: 0, high: 1, normal: 2, low: 3 };
  cases.sort((a, b) => w(a) - w(b) || P[a.priority] - P[b.priority] || a.id - b.id);
  const pme = db.prepare('SELECT m.*, c.name cname FROM maintenance m JOIN customers c ON c.id=m.customer_id WHERE m.ends_at>=? ORDER BY m.starts_at').all(new Date().toISOString()).filter((m) => localDay(m.starts_at) <= d);
  return { deadlines: dl, cases, pme };
}

module.exports = { today, LATE_DAYS, HOLD_DAYS, LEVELS, pending, unbilled, customer, badCount, overdue, reminders, reminderText, logReminder, profit, day };
