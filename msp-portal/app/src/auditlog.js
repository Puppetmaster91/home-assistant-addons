// Aktivitetsloggen: gør audit_log læsbar (danske navne på handlinger, områder) og søgbar for siden /audit og CSV-filen.
// Nye handlinger virker af sig selv: ukendte ord vises, som de er. Tilføj dem i WHAT/DID for et pænt navn.
const { db } = require('./db');

db.exec('CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(ts)');
db.function('lc', { deterministic: true }, (s) => (s == null ? null : String(s).toLowerCase())); // SQLite kan ikke selv æøå

// Områder i filteret: navn og handlingernes præfiks
const AREAS = {
  login: ['Login', ['login', '2fa', 'password', 'ical']],
  users: ['Brugere og roller', ['user', 'role', 'department', 'push']],
  settings: ['Indstillinger og backup', ['settings', 'backup', 'audit', 'website', 'package', 'service']],
  customers: ['Kunder og udstyr', ['customer', 'device', 'doc', 'scope', 'product', 'topology', 'renewal', 'contacts', 'report']],
  network: ['Netværksadgang', ['network', 'access', 'protect', 'mtr']],
  vault: ['Adgangskoder', ['vault']],
  cases: ['Sager og vidensbase', ['incident', 'change', 'project', 'problem', 'time', 'material', 'file', 'kb', 'recurring', 'maintenance', 'mail', 'template']],
  monitor: ['Overvågning', ['monitor', 'probe', 'status']],
  sales: ['Salg og fakturering', ['quote', 'billing', 'subscription', 'hourcard', 'shop', 'uistore', 'product']],
  hr: ['Personale', ['leave', 'overtime', 'payout', 'payroll', 'vacation', 'oncall', 'mileage', 'hr_request']],
};
const WHAT = {
  login: 'Login', '2fa': 'To-faktor', password: 'Adgangskode', ical: 'Kalenderlink', user: 'Bruger', push: 'Notifikationer i appen', role: 'Rolle', department: 'Afdeling', settings: 'Indstillinger', backup: 'Backup', audit: 'Aktivitetslog',
  website: 'Hjemmeside', package: 'Pakke', service: 'Ydelse', customer: 'Kunde', device: 'Enhed', doc: 'Dokument', scope: 'IP-scope', product: 'Produkt', topology: 'Topologi', renewal: 'Fornyelse', contacts: 'Henvendelser',
  report: 'Rapport', network: 'Netværk', access: 'Adgangsvindue', protect: 'Kamera', mtr: 'Internetmåling', vault: 'Adgangskoder', incident: 'Incident', change: 'Change', project: 'Projekt', problem: 'Problem',
  time: 'Tid', material: 'Materiale', file: 'Fil', kb: 'Vidensbase', recurring: 'Gentagende opgave', maintenance: 'PME', mail: 'Mail', template: 'Svarskabelon', monitor: 'Check', probe: 'Probe', status: 'Statusbesked', quote: 'Tilbud',
  billing: 'Fakturering', subscription: 'Abonnement', hourcard: 'Klippekort', shop: 'Webshop', uistore: 'UniFi-priser', product: 'Produkt', leave: 'Fravær', overtime: 'Overarbejde', payout: 'Udbetaling', payroll: 'Løn', vacation: 'Ferie', oncall: 'Vagt', mileage: 'Kørsel', hr_request: 'HR-anmodning',
};
const DID = {
  numina: 'sendt til Numina', pulled: 'hentet fra Numina', adopted: 'rettelser hentet fra Numina', mailed: 'sendt til kunden', contact_created: 'kunde oprettet i Numina', contact_updated: 'kunde opdateret i Numina', import_read: 'fil læst', imported: 'importeret', import_cleared: 'importliste tømt', import_undone: 'import fortrudt',
  fetched: 'hentet', created: 'oprettet', updated: 'rettet', deleted: 'slettet', delete: 'slettet', saved: 'gemt', failed: 'fejlede', denied: 'afvist', '2fa_failed': 'forkert to-faktor-kode', enabled: 'slået til', disabled: 'slået fra',
  changed: 'skiftet', reset: 'nulstillet', '2fa_reset': 'to-faktor nulstillet', approved: 'godkendt', rejected: 'afvist', cancelled: 'annulleret', granted: 'givet', revoked: 'lukket', expired: 'udløbet', opened: 'åbnet', closed: 'lukket',
  open_denied: 'afvist', locked: 'låst', unlocked: 'låst op', unlock_failed: 'forkert hovedadgangskode', confirmed: 'bekræftet', confirm_failed: 'bekræftelse fejlede', ip_denied: 'afvist fra ukendt netværk', networks_changed: 'godkendte netværk ændret',
  passphrase_changed: 'hovedadgangskode skiftet', setup: 'sat op', viewed: 'vist', copied: 'kopieret', notes_viewed: 'noter vist', notes_copied: 'noter kopieret', downloaded: 'hentet', tested: 'gendannelse testet', test_failed: 'test af gendannelse fejlede', exported: 'eksporteret', export: 'eksporteret',
  uploaded: 'uploadet', sent: 'sendt', received: 'modtaget', paused: 'sat på pause', resumed: 'genoptaget', run: 'kørt', ended: 'ophørt', reactivated: 'genaktiveret', linked_site: 'site tilknyttet', unlinked_site: 'site fjernet',
  created_from_site: 'oprettet fra site', sla_changed: 'SLA ændret', sla_on: 'SLA slået til', sla_off: 'SLA slået fra', parent: 'forbundet via', roles: 'roller ændret', password_set: 'adgangskode sat', sessions_ended: 'logget ud overalt',
  self_updated: 'egne oplysninger rettet', purged_auto: 'slettet automatisk', doc_uploaded: 'dokument uploadet', doc_deleted: 'dokument slettet', doc_hidden: 'dokument skjult', doc_shown: 'dokument vist', member_added: 'medlem tilføjet', member_removed: 'medlem fjernet',
  security: 'sikkerhed', integration: 'integration', reports: 'rapporter', renewals: 'udløbsadvarsler', caseno: 'sagsnumre', closecodes: 'lukkekoder', company: 'firmaoplysninger', documents: 'design af tilbud og fakturaer', alarmcases: 'alarmsager', backup: 'backup', vault: 'adgangskoder', days_off: 'fridage', mileage: 'kørselssatser', cost_rate: 'kostpris', reminder: 'rykker sendt',
  autoclosed: 'lukket automatisk', closed_pme: 'lukket (PME)', merged: 'lagt sammen', approval_requested: 'godkendelse udbedt', approval_granted: 'avance godkendt', approval_refused: 'avance afvist', margin: 'avance rettet', robot: 'prisrobot gemt', generated: 'kladder dannet', hidden: 'skjult', shown: 'vist', line: 'linje rettet', dinero: 'sendt til Dinero', reopened: 'genåbnet', billed: 'faktureret',
  accepted: 'godkendt af kunden', converted: 'lavet til kunde', status: 'status ændret', order: 'ny ordre', order_status: 'ordrestatus ændret', requested: 'anmodet', paid: 'udbetalt', extra_days: 'feriefridage udbetalt', registered: 'registreret',
  planned: 'planlagt', rotated: 'ny nøgle', renewed: 'fornyet', crit: 'kritisk', snapshot: 'billede hentet', snapshot_denied: 'afvist', layout_reset: 'placering nulstillet', link: 'link lavet', link_off: 'link slået fra', internal_deleted: 'intern tid slettet',
  transfer_requested: 'overførsel anmodet', transfer_approved: 'overførsel godkendt', transfer_rejected: 'overførsel afvist', page_created: 'side oprettet', page_updated: 'side rettet', page_deleted: 'side slettet', block_updated: 'indhold rettet',
};
const split = (a) => { const i = String(a).indexOf('.'); return i < 0 ? [String(a), ''] : [a.slice(0, i), a.slice(i + 1)]; };
function label(action) {
  if (action === 'login') return 'Login';
  const [w, d] = split(action);
  return (WHAT[w] || w) + (d ? ' · ' + (DID[d] || d.replace(/_/g, ' ')) : '');
}
const isBad = (a) => /(denied|failed|crit)$/.test(a) || a === 'user.locked';
// Det, der kun er set, hentet eller målt, er ikke en ændring
const isChange = (a) => !isBad(a) && !/^(login|network|protect|mtr|mail|report)(\.|$)/.test(a) && !/\.(notes_)?(viewed|copied|confirmed|unlocked|downloaded|tested|exported|export)$/.test(a);

const TZ = () => process.env.TZ || 'Europe/Copenhagen';
// Dansk dato (midnat) til loggens UTC-tid
function utc(date) {
  const z = new Date(date + 'T00:00:00Z'), seen = new Date(z.toLocaleString('sv-SE', { timeZone: TZ() }).replace(' ', 'T') + 'Z');
  return new Date(z - (seen - z)).toISOString().slice(0, 19).replace('T', ' ');
}
const nextDay = (d) => { const x = new Date(d + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); };
const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().startsWith(v);

const one = (v) => String((Array.isArray(v) ? v[v.length - 1] : v) ?? '').trim();
function filters(q) {
  const date = (v) => (isDate(one(v)) ? one(v) : '');
  return { q: one(q.q).slice(0, 100), area: Object.hasOwn(AREAS, one(q.area)) ? one(q.area) : '', vis: ['changes', 'bad'].includes(one(q.vis)) ? one(q.vis) : '',
    user: /^(\d+|system)$/.test(one(q.user)) ? one(q.user) : '', customer: /^\d+$/.test(one(q.customer)) ? one(q.customer) : '', from: date(q.from), to: date(q.to) };
}
const actions = () => db.prepare('SELECT DISTINCT action FROM audit_log').pluck().all();
const FROM = 'FROM audit_log a LEFT JOIN users u ON u.id=a.user_id LEFT JOIN customers c ON c.id=a.customer_id LEFT JOIN users x ON x.id=a.target_user_id';
function where(f, pay) {
  const w = [], p = [], inList = (l) => { w.push(l.length ? `a.action IN (${l.map(() => '?').join(',')})` : '0'); p.push(...l); };
  const all = f.area || f.vis || f.q ? actions() : [];
  if (f.area) inList(all.filter((a) => AREAS[f.area][1].includes(split(a)[0])));
  if (f.vis) inList(all.filter(f.vis === 'bad' ? isBad : isChange));
  if (f.user === 'system') w.push('a.user_id IS NULL');
  else if (f.user) { w.push('(a.user_id=? OR a.target_user_id=?)'); p.push(f.user, f.user); }
  if (f.customer) { w.push('a.customer_id=?'); p.push(f.customer); }
  if (f.from) { w.push('a.ts>=?'); p.push(utc(f.from)); }
  if (f.to) { w.push('a.ts<?'); p.push(utc(nextDay(f.to))); }
  // Alle ord skal findes i detaljer, navne, IP eller handlingens navn. Uden lønrettighed søges der ikke i udbetalingers beløb.
  for (const word of f.q.toLowerCase().split(/\s+/).filter(Boolean)) {
    const like = '%' + word.replace(/[\\%_]/g, '\\$&') + '%', acts = all.filter((a) => a.includes(word) || label(a).toLowerCase().includes(word));
    w.push(`(${pay ? '' : "(a.action NOT LIKE 'payout.%' AND "}lc(a.details) LIKE ? ESCAPE '\\'${pay ? '' : ')'} OR lc(u.name) LIKE ? ESCAPE '\\' OR lc(x.name) LIKE ? ESCAPE '\\' OR lc(c.name) LIKE ? ESCAPE '\\' OR a.ip LIKE ? ESCAPE '\\'${acts.length ? ` OR a.action IN (${acts.map(() => '?').join(',')})` : ''})`);
    p.push(like, like, like, like, like, ...acts);
  }
  return [w.length ? 'WHERE ' + w.join(' AND ') : '', p];
}
// Udbetalte beløb er løn og vises kun med rettigheden payroll
const details = (r, pay) => (!pay && /^payout\./.test(r.action) ? String(r.details || '').replace(/,?\s*-?[\d.,]+\s*kr\.?/g, '') : r.details || '');
function search(f, { pay = false, limit = 100, offset = 0 } = {}) {
  const [w, p] = where(f, pay);
  return db.prepare(`SELECT a.*, u.name uname, c.name cname, x.name tname ${FROM} ${w} ORDER BY a.ts DESC, a.id DESC LIMIT ? OFFSET ?`).all(...p, limit, offset)
    .map((r) => ({ ...r, details: details(r, pay), label: label(r.action), bad: isBad(r.action) }));
}
const count = (f, pay) => { const [w, p] = where(f, pay); return db.prepare(`SELECT COUNT(*) n ${FROM} ${w}`).get(...p).n; };
const people = () => db.prepare('SELECT id, name FROM users WHERE id IN (SELECT user_id FROM audit_log) ORDER BY name COLLATE NOCASE').all();

module.exports = { AREAS, label, isBad, isChange, filters, search, count, people, details };
