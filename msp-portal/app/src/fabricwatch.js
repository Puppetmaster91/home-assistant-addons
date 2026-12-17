// Holder øje med nye UniFi-consoles og consoles, som ingen af portalens nøgler kan nå.
// Ubiquiti har intet API, der viser fabrics eller siger til, når en ny fabric kommer til. Men en nøgle fra
// UniFi Independent kan se alle consoles, også dem i en fabric, og får 401/403, når den prøver at nå en console
// i en fabric. Så en console, ingen nøgle kan hente data fra, er sandsynligvis i en fabric, der mangler en nøgle.
const { db } = require('./db');
const { cfg } = require('./config');

db.exec(`CREATE TABLE IF NOT EXISTS unifi_consoles (
  host_id TEXT PRIMARY KEY, name TEXT, model TEXT, ip TEXT, seen_by TEXT,
  first_seen TEXT NOT NULL DEFAULT (datetime('now')), last_seen TEXT NOT NULL DEFAULT (datetime('now')),
  access TEXT NOT NULL DEFAULT 'unknown', reached_by TEXT, probe_status INTEGER, checked_at TEXT,
  baseline INTEGER NOT NULL DEFAULT 0, notified_access TEXT, notified_new INTEGER NOT NULL DEFAULT 0, dismissed INTEGER NOT NULL DEFAULT 0)`);

const API = () => process.env.UNIFI_API_BASE || 'https://api.ui.com';
const PROBE_EVERY = 6 * 3600e3, PROBE_MAX = 10; // pr. runde
const hostName = (h) => h?.reportedState?.name || h?.reportedState?.hostname || h?.hostname || h?.id;
const hostIp = (h) => h?.ipAddress || h?.reportedState?.ip || '';
const hostModel = (h) => h?.reportedState?.hardware?.shortname || h?.reportedState?.hardware?.name || h?.hardware?.shortname || h?.type || '';

// Spørg consolen via Cloud Connector, om nøglen må nå den. 2xx = adgang, 401/403 = ingen adgang (fabric).
async function probe(hostId, key) {
  try {
    const r = await fetch(`${API()}/v1/connector/consoles/${encodeURIComponent(hostId)}/network/integration/v1/info`,
      { headers: { 'X-API-Key': key, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
    return r.status;
  } catch (e) { return 0; }
}

// Kaldes efter hver hentning fra UniFi (snap = alt, nøglerne kunne se)
async function analyze(snap, keys) {
  if (!snap?.sources?.length) return { new: [], blocked: [] };
  const first = !db.prepare('SELECT 1 FROM unifi_consoles LIMIT 1').get();
  const all = new Map(); // hostId -> { h, seenBy:Set, reachedBy }
  for (const sx of snap.sources) {
    if (sx.errors?.length && !sx.hosts?.length) continue;
    const withData = new Set([...(sx.groups || []).filter((g) => (g.devices || []).length).map((g) => g.hostId),
      ...(Array.isArray(sx.sites) ? sx.sites.map((s) => s.hostId || s.host_id) : [])]);
    for (const h of sx.hosts || []) {
      const e = all.get(h.id) || { h, seenBy: new Set(), reachedBy: null };
      e.seenBy.add(sx.label);
      // En fabric-nøgle ser kun sin egen fabric, så kan den se consolen, er der adgang
      if (!e.reachedBy && (withData.has(h.id) || sx.src !== 'g')) e.reachedBy = sx.label;
      all.set(h.id, e);
    }
  }
  const get = db.prepare('SELECT * FROM unifi_consoles WHERE host_id=?');
  const up = db.prepare(`INSERT INTO unifi_consoles(host_id,name,model,ip,seen_by,baseline) VALUES (?,?,?,?,?,?)
    ON CONFLICT(host_id) DO UPDATE SET name=excluded.name, model=excluded.model, ip=excluded.ip, seen_by=excluded.seen_by, last_seen=datetime('now')`);
  const setAcc = db.prepare("UPDATE unifi_consoles SET access=?, reached_by=?, probe_status=?, checked_at=datetime('now') WHERE host_id=?");
  const gkey = keys.find((k) => k.src === 'g')?.key;
  let probes = 0;
  for (const [id, e] of all) {
    up.run(id, hostName(e.h), hostModel(e.h), hostIp(e.h), [...e.seenBy].join(', '), first ? 1 : 0);
    const row = get.get(id);
    if (e.reachedBy) { setAcc.run('ok', e.reachedBy, null, id); continue; }
    // Ingen data fra nogen nøgle: spørg consolen (højst hver 6. time pr. console)
    if (!gkey || (row.checked_at && Date.now() - Date.parse(row.checked_at.replace(' ', 'T') + 'Z') < PROBE_EVERY && row.access !== 'unknown') || probes >= PROBE_MAX) continue;
    probes++;
    const st = await probe(id, gkey);
    const acc = st >= 200 && st < 300 ? 'ok' : (st === 401 || st === 403) ? 'blocked' : 'unknown';
    setAcc.run(acc, acc === 'ok' ? 'UniFi Independent' : null, st, id);
    if (row.access !== acc) db.prepare('UPDATE unifi_consoles SET dismissed=0 WHERE host_id=?').run(id);
  }
  // Besked om det nye
  const fresh = db.prepare("SELECT * FROM unifi_consoles WHERE baseline=0 AND notified_new=0").all();
  const blocked = db.prepare("SELECT * FROM unifi_consoles WHERE access='blocked' AND (notified_access IS NULL OR notified_access<>'blocked')").all();
  db.prepare("UPDATE unifi_consoles SET notified_access=access WHERE access IN ('ok','blocked')").run();
  db.prepare('UPDATE unifi_consoles SET notified_new=1 WHERE baseline=0 AND notified_new=0').run();
  if (fresh.length || blocked.length) await tell(fresh, blocked).catch((e) => console.error('Fabric-besked:', e.message));
  return { new: fresh, blocked };
}

async function tell(fresh, blocked) {
  const L = [];
  const isBlocked = new Set(blocked.map((b) => b.host_id));
  for (const c of fresh) L.push(`Ny UniFi-console: ${c.name}${c.model ? ' (' + c.model + ')' : ''}${isBlocked.has(c.host_id) ? '. Ingen nøgle kan nå den, så den er sandsynligvis i en ny fabric.' : '. Den er ikke knyttet til en kunde endnu.'}`);
  for (const c of blocked) if (!fresh.some((f) => f.host_id === c.host_id)) L.push(`Ingen nøgle kan nå UniFi-consolen ${c.name}. Den er sandsynligvis flyttet til en fabric, der mangler en nøgle.`);
  if (!L.length) return;
  const text = L.join('\n'), url = cfg('alert_webhook_url');
  if (url) fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, content: text }), signal: AbortSignal.timeout(10000) }).catch(() => {});
  const mail = require('./mail');
  if (!mail.on()) return;
  const rbac = require('./rbac'), U = require('./users');
  const to = db.prepare("SELECT * FROM users WHERE role!='customer' AND deleted_at IS NULL").all().filter((u) => U.canLogin(u) && rbac.resolve(u).areas.has('director')).map((u) => u.email);
  await mail.send({ to, subject: blocked.length ? 'UniFi: console uden adgang (ny fabric?)' : 'UniFi: ny console', text: text + '\n\nSe dem under UniFi-sites i portalen. En console i en fabric kræver en API-nøgle, der er oprettet i den fabric. Den lægges på kunden under Rediger.' });
}

const list = () => db.prepare("SELECT * FROM unifi_consoles WHERE access='blocked' AND dismissed=0 ORDER BY first_seen DESC").all();
const recent = () => db.prepare("SELECT * FROM unifi_consoles WHERE baseline=0 AND first_seen>=datetime('now','-14 days') ORDER BY first_seen DESC").all();
const dismiss = (id) => db.prepare('UPDATE unifi_consoles SET dismissed=1 WHERE host_id=?').run(id);

module.exports = { analyze, list, recent, dismiss, probe };
