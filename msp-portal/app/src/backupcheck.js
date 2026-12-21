// Kører i egen tråd (se backup.js): åbner databasen fra en backup, kontrollerer den og tæller indholdet,
// så portalen ikke står stille imens. Må ikke indlæse db.js, for den åbner den rigtige database.
const { parentPort, workerData } = require('worker_threads');
const Database = require('better-sqlite3');

try {
  const d = new Database(workerData.file, { fileMustExist: true });
  const bad = d.pragma('integrity_check(5)').map((r) => r.integrity_check).filter((x) => x !== 'ok');
  if (bad.length) throw new Error('Databasen er beskadiget: ' + bad[0]);
  const n = (t) => d.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n;
  const counts = { customers: n('customers'), tickets: n('tickets'), invoices: n('invoices'), users: n('users') };
  if (!counts.users) throw new Error('Databasen er tom.');
  const names = (sql, dir) => d.prepare(sql).pluck().all().filter(Boolean).map((x) => dir + x);
  const files = [...names('SELECT stored_name FROM documents', 'uploads/'), ...names('SELECT preview_name FROM documents', 'uploads/'),
    ...names('SELECT stored_name FROM attachments', 'uploads/att/'), ...names('SELECT stored_name FROM user_documents', 'user-docs/')];
  d.close();
  parentPort.postMessage({ counts, files });
} catch (e) { parentPort.postMessage({ error: e.message }); }
