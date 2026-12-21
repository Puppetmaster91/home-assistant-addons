// Løneksport: godkendte udbetalinger (overarbejde, feriefridage) og fravær i måneden som CSV til lønsystemet.
// Hver linje har medarbejdernummer, lønart, antal, sats og beløb. Lønarterne sættes under Lønudbetaling,
// så de passer til jeres lønsystem (Danløn, Dataløn, Salary, Proløn, Visma Løn …).
const { db, getSettings, setSetting } = require('./db');
const hr = require('./hr');
const OT = require('./overtime');
const M = require('./mileage');
require('./xpay'); // kolonnerne kind/days på payouts

// Lønart pr. linjetype. Tom lønart = linjen kommer ikke med.
const TYPES = {
  overtime: 'Overarbejde (timer inkl. tillæg)',
  feriefri: 'Udbetalte feriefridage (dage)',
  km: 'Kørselsgodtgørelse (km)',
  ferie: 'Ferie (dage)', feriefri_held: 'Afholdte feriefridage (dage)', afspadsering: 'Afspadsering (dage)',
  sygdom: 'Sygdom (dage)', barnsyg: 'Barns 1. sygedag (dage)', kursus: 'Kursus (dage)', fri: 'Fri uden løn (dage)', andet: 'Andet fravær (dage)',
};
const LEAVE_MAP = { ferie: 'ferie', feriefri: 'feriefri_held', afspadsering: 'afspadsering', sygdom: 'sygdom', barnsyg: 'barnsyg', kursus: 'kursus', fri: 'fri', andet: 'andet' };
const lart = (t) => getSettings()['lart_' + t] || '';
function saveLart(b) {
  for (const t of Object.keys(TYPES)) setSetting('lart_' + t, String(b['lart_' + t] || '').trim().slice(0, 20));
  setSetting('pay_format', b.pay_format === 'plain' ? 'plain' : 'header');
}

const monthRange = (m) => { const [y, mo] = m.split('-').map(Number); return { from: `${m}-01`, to: new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10) }; };

// Linjer til lønkørslen for måneden
function lines(month) {
  const { from, to } = monthRange(month);
  const out = [];
  const users = db.prepare("SELECT * FROM users WHERE role!='customer' AND deleted_at IS NULL AND (end_date IS NULL OR end_date>=?) AND (start_date IS NULL OR start_date<=?) ORDER BY name").all(from, to);
  const byId = new Map(users.map((u) => [u.id, u]));
  // Godkendte, ikke udbetalte udbetalinger (alle, uanset måned: de skal med i næste lønkørsel)
  for (const p of db.prepare("SELECT p.*, u.hourly_wage, u.monthly_salary FROM payouts p JOIN users u ON u.id=p.user_id WHERE p.status='approved' ORDER BY p.user_id, p.id").all()) {
    const u = byId.get(p.user_id) || db.prepare('SELECT * FROM users WHERE id=?').get(p.user_id);
    if (p.kind === 'feriefri') out.push({ u, type: 'feriefri', qty: p.days, rate: p.rate, amount: p.amount, text: p.note || 'Ubrugte feriefridage', payout: p.id });
    else { const rate = p.rate || OT.rateOf(p); out.push({ u, type: 'overtime', qty: p.hours, rate, amount: p.amount ?? (rate ? Math.round(p.hours * rate * 100) / 100 : null), text: p.note || 'Overarbejde', payout: p.id }); }
  }
  // Godkendt kørselsgodtgørelse, der ikke er udbetalt: én linje pr. medarbejder og sats
  for (const g of M.payable()) for (const p of g.parts) out.push({ u: byId.get(g.user_id) || db.prepare('SELECT * FROM users WHERE id=?').get(g.user_id), type: 'km', qty: p.km, rate: p.rate, amount: p.amount, text: `Kørselsgodtgørelse ${g.from} til ${g.to}`, trips: p.ids });
  // Godkendt fravær i måneden, talt i arbejdsdage
  for (const l of db.prepare("SELECT * FROM leave_requests WHERE status='approved' AND from_date<=? AND to_date>=? ORDER BY user_id, from_date").all(to, from)) {
    const u = byId.get(l.user_id); if (!u) continue;
    const a = l.from_date < from ? from : l.from_date, b = l.to_date > to ? to : l.to_date;
    const n = hr.leaveDays(u, a, b, l.half && l.from_date === l.to_date);
    if (n > 0) out.push({ u, type: LEAVE_MAP[l.type] || 'andet', qty: n, rate: null, amount: null, text: `${hr.LEAVE[l.type] || l.type} ${a}${b !== a ? ' til ' + b : ''}` });
  }
  return out.map((r) => ({ ...r, lart: lart(r.type) }));
}

const num = (n) => (n == null || n === '' ? '' : String(Math.round(Number(n) * 100) / 100).replace('.', ','));
function csv(rows, format = getSettings().pay_format || 'header') {
  const use = rows.filter((r) => r.lart);
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  if (format === 'plain') return use.map((r) => [r.u.employee_no || '', r.lart, num(r.qty), num(r.rate), num(r.amount)].join(';')).join('\r\n') + '\r\n';
  const head = ['Medarbejdernr.', 'Navn', 'Lønart', 'Tekst', 'Antal', 'Sats', 'Beløb'];
  return '\ufeff' + [head, ...use.map((r) => [r.u.employee_no || '', r.u.name, r.lart, r.text, num(r.qty), num(r.rate), num(r.amount)])].map((r) => r.map(q).join(';')).join('\r\n') + '\r\n';
}

module.exports = { TYPES, lines, csv, saveLart, lart, monthRange };
