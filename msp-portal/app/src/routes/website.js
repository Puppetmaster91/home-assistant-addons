// Redigering af hjemmesiden: kræver rettigheden "website"
const router = require('express').Router();
const crypto = require('crypto');
const multer = require('multer');
const { db, audit } = require('../db');
const { requirePerm, flash } = require('../auth');
const W = require('../website');

const R = requirePerm('website');
const EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif' };
const upload = multer({
  storage: multer.diskStorage({ destination: W.MEDIA, filename: (req, f, cb) => cb(null, crypto.randomBytes(16).toString('hex') + EXT[f.mimetype]) }),
  fileFilter: (req, f, cb) => cb(null, !!EXT[f.mimetype]), // SVG og andet afvises
  limits: { fileSize: 8 * 1024 * 1024, files: 5 },
});
const up = (req, res, next) => upload.any()(req, res, (e) => { if (e) { flash(req, 'error', e.code === 'LIMIT_FILE_SIZE' ? 'Billedet er større end 8 MB.' : 'Billedet kunne ikke uploades.'); return res.redirect(req.get('referer') || '/website'); } next(); });
const page = (id) => db.prepare('SELECT * FROM site_pages WHERE id=?').get(id);
const touch = (pid) => db.prepare("UPDATE site_pages SET updated_at=datetime('now') WHERE id=?").run(pid);
const uniqueSlug = (s, id) => { let base = W.slugify(s), x = base, n = 2; while (db.prepare('SELECT 1 FROM site_pages WHERE slug=? AND id!=?').get(x, id || 0)) x = `${base}-${n++}`; return x; };

router.get('/website', R, (req, res) => {
  const list = W.pages().map((p) => ({ ...p, n: db.prepare('SELECT COUNT(*) n FROM site_blocks WHERE page_id=?').get(p.id).n }));
  res.render('website', { title: 'Hjemmeside', list, W });
});
router.post('/website/pages', R, (req, res) => {
  const title = String(req.body.title || '').trim().slice(0, 80);
  if (!title) { flash(req, 'error', 'Giv siden en titel.'); return res.redirect('/website'); }
  const sort = (db.prepare('SELECT MAX(sort) m FROM site_pages').get().m || 0) + 1;
  const id = db.prepare('INSERT INTO site_pages(slug,title,nav_title,sort,published) VALUES (?,?,?,?,0)').run(uniqueSlug(title), title, title, sort).lastInsertRowid;
  db.prepare('INSERT INTO site_blocks(page_id,pos,type,data) VALUES (?,1,?,?)').run(id, 'text', JSON.stringify({ title, body: '' }));
  audit(req.user.id, 'website.page_created', null, title, req.ip);
  flash(req, 'ok', `Siden ${title} er oprettet. Den er ikke udgivet endnu.`);
  res.redirect('/website/' + id);
});
router.post('/website/logo', R, up, (req, res) => {
  const f = (req.files || []).find((x) => x.fieldname === 'logo');
  const v = req.body.remove ? null : f ? f.filename : undefined;
  if (v !== undefined) db.prepare('INSERT INTO settings(key,value) VALUES (\'site_logo\',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(v || '');
  flash(req, 'ok', v === undefined ? 'Vælg et billede.' : v ? 'Logoet er gemt.' : 'Logoet er fjernet.');
  res.redirect('/website');
});

router.get('/website/:id', R, (req, res) => {
  const p = page(req.params.id); if (!p) return res.redirect('/website');
  res.render('website_page', { title: 'Hjemmeside: ' + p.title, p, blocks: W.blocks(p.id), W, openBlock: Number(req.query.b) || null });
});
router.post('/website/:id', R, (req, res) => {
  const p = page(req.params.id); if (!p) return res.redirect('/website');
  const b = req.body, title = String(b.title || '').trim().slice(0, 80) || p.title;
  db.prepare('UPDATE site_pages SET title=?, nav_title=?, slug=?, in_nav=?, published=?, description=? WHERE id=?')
    .run(title, String(b.nav_title || '').trim().slice(0, 40) || title, p.is_home ? p.slug : uniqueSlug(b.slug || title, p.id), b.in_nav ? 1 : 0, p.is_home || b.published ? 1 : 0, String(b.description || '').slice(0, 300) || null, p.id);
  touch(p.id);
  audit(req.user.id, 'website.page_updated', null, title, req.ip);
  flash(req, 'ok', 'Siden er gemt.');
  res.redirect('/website/' + p.id);
});
router.post('/website/:id/move', R, (req, res) => {
  const list = W.pages().filter((x) => !x.is_home), i = list.findIndex((x) => String(x.id) === req.params.id), j = i + (req.body.dir === 'up' ? -1 : 1);
  if (i >= 0 && list[j]) { [list[i], list[j]] = [list[j], list[i]]; list.forEach((x, k) => db.prepare('UPDATE site_pages SET sort=? WHERE id=?').run(k + 1, x.id)); }
  res.redirect('/website');
});
router.post('/website/:id/delete', R, (req, res) => {
  const p = page(req.params.id);
  if (!p || p.is_home) { flash(req, 'error', 'Forsiden kan ikke slettes.'); return res.redirect('/website'); }
  db.prepare('DELETE FROM site_pages WHERE id=?').run(p.id);
  audit(req.user.id, 'website.page_deleted', null, p.title, req.ip);
  flash(req, 'ok', `Siden ${p.title} er slettet.`);
  res.redirect('/website');
});

// ---------- Blokke ----------
router.post('/website/:id/blocks', R, (req, res) => {
  const p = page(req.params.id); if (!p || !W.BLOCKS[req.body.type]) return res.redirect('/website');
  const pos = (db.prepare('SELECT MAX(pos) m FROM site_blocks WHERE page_id=?').get(p.id).m || 0) + 1;
  const id = db.prepare('INSERT INTO site_blocks(page_id,pos,type,data) VALUES (?,?,?,?)').run(p.id, pos, req.body.type, JSON.stringify(req.body.type === 'textimage' ? { side: 'right' } : {})).lastInsertRowid;
  touch(p.id);
  res.redirect(`/website/${p.id}?b=${id}#blk${id}`);
});
const block = (id) => db.prepare('SELECT * FROM site_blocks WHERE id=?').get(id);
router.post('/website/blocks/:bid', R, up, (req, res) => {
  const bl = block(req.params.bid); if (!bl) return res.redirect('/website');
  const def = W.BLOCKS[bl.type], old = JSON.parse(bl.data || '{}'), d = {};
  for (const [k, , t] of def.fields) {
    if (t === 'image') {
      const f = (req.files || []).find((x) => x.fieldname === k);
      d[k] = req.body[k + '_remove'] ? null : f ? f.filename : old[k] || null;
    } else if (t === 'bool') d[k] = req.body[k] ? 1 : 0;
    else if (t === 'side') d[k] = req.body[k] === 'left' ? 'left' : 'right';
    else d[k] = String(req.body[k] ?? '').slice(0, t === 'area' ? 20000 : 300);
  }
  db.prepare('UPDATE site_blocks SET data=? WHERE id=?').run(JSON.stringify(d), bl.id);
  touch(bl.page_id);
  audit(req.user.id, 'website.block_updated', null, `${page(bl.page_id).title}: ${def.name}`, req.ip);
  flash(req, 'ok', `${def.name} er gemt.`);
  res.redirect(`/website/${bl.page_id}?b=${bl.id}#blk${bl.id}`);
});
router.post('/website/blocks/:bid/move', R, (req, res) => {
  const bl = block(req.params.bid); if (!bl) return res.redirect('/website');
  const list = W.blocks(bl.page_id), i = list.findIndex((x) => x.id === bl.id), j = i + (req.body.dir === 'up' ? -1 : 1);
  if (list[j]) { [list[i], list[j]] = [list[j], list[i]]; list.forEach((x, k) => db.prepare('UPDATE site_blocks SET pos=? WHERE id=?').run(k + 1, x.id)); touch(bl.page_id); }
  res.redirect(`/website/${bl.page_id}#blk${bl.id}`);
});
router.post('/website/blocks/:bid/delete', R, (req, res) => {
  const bl = block(req.params.bid); if (!bl) return res.redirect('/website');
  db.prepare('DELETE FROM site_blocks WHERE id=?').run(bl.id);
  touch(bl.page_id);
  flash(req, 'ok', `${W.BLOCKS[bl.type].name} er fjernet fra siden.`);
  res.redirect(`/website/${bl.page_id}`);
});

module.exports = router;
