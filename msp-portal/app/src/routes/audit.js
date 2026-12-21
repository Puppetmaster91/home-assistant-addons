// Aktivitetslog: hvem har gjort hvad, med filtre, sider og CSV. Kræver rettigheden audit.
const router = require('express').Router();
const { db, audit } = require('../db');
const { requirePerm, may } = require('../auth');
const { fmtDate } = require('../lib');
const L = require('../auditlog');

const PER = 100, MAX = 50000;
const qs = (f, extra = {}) => new URLSearchParams(Object.entries({ ...f, ...extra }).filter(([, v]) => v !== '' && v != null)).toString();

router.get('/audit', requirePerm('audit'), (req, res) => {
  const f = L.filters(req.query), pay = may(req.user, 'payroll'), total = L.count(f, pay), pages = Math.max(1, Math.ceil(total / PER));
  const page = Math.min(pages, Math.max(1, Math.floor(Number(req.query.page)) || 1));
  res.render('audit', { title: 'Aktivitetslog', f, qs, total, pages, page, AREAS: L.AREAS, rows: L.search(f, { pay, limit: PER, offset: (page - 1) * PER }),
    people: L.people(), customers: db.prepare('SELECT id, name FROM customers ORDER BY name COLLATE NOCASE').all() });
});

// Felter, der starter som en formel, får en apostrof foran, så Excel ikke regner på dem
const cell = (v) => { const s = String(v ?? '').replace(/\r?\n/g, ' '); return '"' + (/^[=+\-@\t]/.test(s) ? "'" + s : s).replace(/"/g, '""') + '"'; };
router.get('/audit.csv', requirePerm('audit'), (req, res) => {
  const f = L.filters(req.query), rows = L.search(f, { pay: may(req.user, 'payroll'), limit: MAX });
  audit(req.user.id, 'audit.exported', null, `${rows.length} linjer`, req.ip);
  res.set('Content-Type', 'text/csv; charset=utf-8').set('Content-Disposition', 'attachment; filename="aktivitetslog.csv"');
  res.send('\ufeff' + [['Tid', 'Bruger', 'Handling', 'Vedrører', 'Kunde', 'Detaljer', 'IP'], ...rows.map((r) => [fmtDate(r.ts), r.uname || 'System', r.label, r.tname, r.cname, r.details, r.ip])].map((l) => l.map(cell).join(';')).join('\r\n'));
});

module.exports = router;
