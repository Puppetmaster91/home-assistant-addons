// Vedhæftede filer: vis, hent og slet. Adgangen følger sagen eller vidensbase-artiklen.
const router = require('express').Router();
const fs = require('fs');
const A = require('../attachments');
const { audit } = require('../db');
const { requireLogin } = require('../auth');

router.get('/files/:id', requireLogin, (req, res) => {
  const a = A.get(Number(req.params.id));
  if (!A.canSee(req.user, a) || !fs.existsSync(A.fullPath(a))) return res.status(404).type('text/plain').send('Filen findes ikke.');
  const inline = A.isImage(a) && !req.query.dl;
  res.set('X-Content-Type-Options', 'nosniff').set('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox")
    .set('Cache-Control', 'private, max-age=3600');
  if (inline) { res.type(a.mime); return res.sendFile(A.fullPath(a), { headers: { 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(a.original_name)}` } }); }
  res.download(A.fullPath(a), a.original_name, { headers: { 'Content-Type': a.mime === 'application/pdf' ? 'application/pdf' : 'application/octet-stream' } });
});

router.post('/files/:id/delete', requireLogin, (req, res) => {
  const a = A.get(Number(req.params.id));
  if (!a || !A.canSee(req.user, a) || !A.canDelete(req.user, a)) return res.status(403).end();
  A.remove(a);
  audit(req.user.id, 'file.deleted', null, a.original_name, req.ip);
  req.session.flash = { type: 'ok', msg: `${a.original_name} er slettet.` };
  res.redirect(req.get('referer') || (a.ticket_id ? `/tickets/${a.ticket_id}` : `/kb/${a.kb_id}`));
});

module.exports = router;
