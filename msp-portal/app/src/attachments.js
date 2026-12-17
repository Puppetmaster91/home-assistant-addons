// Vedhæftede filer og billeder på sager (pr. besked) og i vidensbasen.
// Filerne ligger i /data/uploads/att med tilfældige navne og kommer med i backuppen.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const { db, DATA_DIR } = require('./db');

const DIR = path.join(DATA_DIR, 'uploads', 'att');
fs.mkdirSync(DIR, { recursive: true });
db.exec(`CREATE TABLE IF NOT EXISTS attachments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ticket_id INTEGER REFERENCES tickets(id) ON DELETE CASCADE, message_id INTEGER, kb_id INTEGER,
  original_name TEXT NOT NULL, stored_name TEXT NOT NULL, mime TEXT, size INTEGER NOT NULL DEFAULT 0,
  internal INTEGER NOT NULL DEFAULT 0, uploaded_by INTEGER, created_at TEXT DEFAULT (datetime('now')))`);
db.exec('CREATE INDEX IF NOT EXISTS idx_att_ticket ON attachments(ticket_id); CREATE INDEX IF NOT EXISTS idx_att_kb ON attachments(kb_id)');

const MAX_MB = () => Number(process.env.MAX_UPLOAD_MB || 50);
const MAX_FILES = 10;
const safeExt = (name) => path.extname(String(name || '')).toLowerCase().replace(/[^.a-z0-9]/g, '').slice(0, 10);
const newName = (orig) => crypto.randomBytes(16).toString('hex') + safeExt(orig);
// Filnavne fra browseren kommer som latin1 i multer; lav dem om til UTF-8 (æøå)
const fixName = (n) => { const s = String(n || 'fil'); try { const u = Buffer.from(s, 'latin1').toString('utf8'); return /\uFFFD/.test(u) ? s : u; } catch (e) { return s; } };
const cleanName = (n) => fixName(n).replace(/[\\/\r\n"<>]/g, '_').slice(0, 180) || 'fil';

const store = multer({
  storage: multer.diskStorage({ destination: DIR, filename: (req, f, cb) => cb(null, newName(f.originalname)) }),
  limits: { fileSize: MAX_MB() * 1024 * 1024, files: MAX_FILES },
});
// Middleware: tager imod "files" (flere). Fejl (for stor fil, for mange) bliver til en besked og tilbage.
const upload = (req, res, next) => store.array('files', MAX_FILES)(req, res, (e) => {
  if (!e) return next();
  for (const f of req.files || []) fs.rm(f.path, () => {});
  const msg = e.code === 'LIMIT_FILE_SIZE' ? `En af filerne er større end ${MAX_MB()} MB.` : e.code === 'LIMIT_FILE_COUNT' || e.code === 'LIMIT_UNEXPECTED_FILE' ? `Højst ${MAX_FILES} filer ad gangen.` : 'Filerne kunne ikke uploades.';
  req.session.flash = { type: 'error', msg };
  res.redirect(req.get('referer') || '/');
});

// Billeder genkendes på indholdet, ikke på filnavnet (så en .png med HTML i ikke vises i browseren)
function sniff(file) {
  let b = Buffer.alloc(0);
  try { const fd = fs.openSync(file, 'r'); b = Buffer.alloc(12); fs.readSync(fd, b, 0, 12, 0); fs.closeSync(fd); } catch (e) { return null; }
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.slice(0, 4).toString() === 'GIF8') return 'image/gif';
  if (b.slice(0, 4).toString() === 'RIFF' && b.slice(8, 12).toString() === 'WEBP') return 'image/webp';
  if (b.slice(0, 4).toString() === '%PDF') return 'application/pdf';
  return null;
}
const isImage = (a) => /^image\/(jpeg|png|gif|webp)$/.test(a?.mime || '');

const ins = db.prepare('INSERT INTO attachments(ticket_id,message_id,kb_id,original_name,stored_name,mime,size,internal,uploaded_by) VALUES (?,?,?,?,?,?,?,?,?)');
function save(files, { ticketId = null, messageId = null, kbId = null, internal = 0, userId = null } = {}) {
  const ids = [];
  for (const f of files || []) {
    if (!f.size) { fs.rm(f.path, () => {}); continue; }
    ids.push(ins.run(ticketId, messageId, kbId, cleanName(f.originalname), f.filename, sniff(f.path) || 'application/octet-stream', f.size, internal ? 1 : 0, userId).lastInsertRowid);
  }
  return ids;
}
// Fra en mail (mailparser): indholdet ligger i hukommelsen
function saveBuffers(list, { ticketId, messageId, userId = null }) {
  const saved = [], skipped = [];
  for (const a of list || []) {
    const name = cleanName(a.filename || 'vedhaeftning');
    if (saved.length >= MAX_FILES || !a.content?.length || a.content.length > MAX_MB() * 1024 * 1024) { skipped.push(name); continue; }
    const stored = newName(name), full = path.join(DIR, stored);
    fs.writeFileSync(full, a.content);
    ins.run(ticketId, messageId, null, name, stored, sniff(full) || 'application/octet-stream', a.content.length, 0, userId);
    saved.push(name);
  }
  return { saved, skipped };
}

const discard = (files) => { for (const f of files || []) fs.rm(f.path, () => {}); };
const get = (id) => db.prepare('SELECT * FROM attachments WHERE id=?').get(id);
const fullPath = (a) => path.join(DIR, path.basename(a.stored_name));
function remove(a) { db.prepare('DELETE FROM attachments WHERE id=?').run(a.id); fs.rm(fullPath(a), () => {}); }
// Pr. besked: { messageId: [vedhæftninger] }. Kunder ser ikke filer fra interne noter.
function forTicket(ticketId, { customer = false } = {}) {
  const rows = db.prepare(`SELECT a.*, u.name uname FROM attachments a LEFT JOIN users u ON u.id=a.uploaded_by WHERE a.ticket_id=? ${customer ? 'AND a.internal=0' : ''} ORDER BY a.id`).all(ticketId);
  const by = {}; for (const r of rows) (by[r.message_id || 0] ||= []).push(r);
  return by;
}
const forKb = (kbId) => db.prepare('SELECT * FROM attachments WHERE kb_id=? ORDER BY id').all(kbId);
function removeKb(kbId) { for (const a of forKb(kbId)) remove(a); }

// Hvem må se filen? Samme regler som sagen eller artiklen.
function canSee(user, a) {
  if (!user || !a) return false;
  const { is } = require('./auth');
  const staffCase = is(user, 'director') || is(user, 'support');
  if (a.ticket_id) {
    if (user.role === 'customer') {
      const t = db.prepare('SELECT customer_id, kind FROM tickets WHERE id=?').get(a.ticket_id);
      return !!t && t.customer_id === user.customer_id && t.kind !== 'problem' && !a.internal;
    }
    return staffCase;
  }
  if (a.kb_id) {
    const k = db.prepare('SELECT visibility, customer_id FROM kb_articles WHERE id=?').get(a.kb_id);
    if (!k) return false;
    if (user.role === 'customer') return k.visibility === 'customer' && (!k.customer_id || k.customer_id === user.customer_id);
    return staffCase || is(user, 'sales');
  }
  return false;
}
function canDelete(user, a) {
  if (!user || !a || user.role === 'customer') return false;
  const { is } = require('./auth');
  return is(user, 'director') || is(user, 'support');
}
const human = (n) => (n >= 1048576 ? (n / 1048576).toLocaleString('da-DK', { maximumFractionDigits: 1 }) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' kB');

module.exports = { discard, upload, save, saveBuffers, get, fullPath, remove, forTicket, forKb, removeKb, canSee, canDelete, isImage, human, MAX_FILES, MAX_MB };
