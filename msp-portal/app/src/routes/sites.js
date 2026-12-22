// UniFi-sites: alt hvad API-nøglerne kan se, så sites kan gøres til kunder.
const router = require('express').Router();
const { db, audit } = require('../db');
const unifi = require('../unifi');
const PKG = require('../packages');
const { requireRole, requirePerm, is, flash } = require('../auth');

function findRow(rows, src, hostId, siteId) {
  const same = (r) => r.hostId === hostId && (!siteId || (r.siteId || '') === siteId);
  return rows.find((r) => r.src === src && same(r)) || rows.find(same) || null;
}

router.get('/sites', requireRole('director', 'support'), async (req, res) => {
  let data = { rows: [], errors: [], sources: [] };
  try { data = await unifi.listSites({ fresh: !!req.query.fresh }); } catch (e) { data.errors.push(e.message); }
  const q = (req.query.q || '').toLowerCase(), f = req.query.f || '';
  const rows = data.rows.filter((r) => (!q || [r.name, r.hostName, r.ip, r.customer?.name].join(' ').toLowerCase().includes(q))
    && (f !== 'free' || !r.customer) && (f !== 'linked' || r.customer));
  const customers = db.prepare("SELECT id, name, unifi_host_id FROM customers WHERE vendor='unifi' ORDER BY name").all();
  const FW = require('../fabricwatch');
  res.render('sites', { title: 'UniFi-sites', blocked: FW.list(), newConsoles: FW.recent(), ...data, all: data.rows, rows, customers, f: { q: req.query.q || '', f } });
});

router.get('/sites/:src/:hostId', requireRole('director', 'support'), async (req, res) => {
  const { src, hostId } = req.params, siteId = req.query.site || '';
  let site = null, live = null, error = null;
  try { site = findRow((await unifi.listSites()).rows, src, hostId, siteId); } catch (e) { error = e.message; }
  if (!site && !error) return res.status(404).render('error', { title: 'Ikke fundet', message: 'Sitet findes ikke (længere) for nogen af nøglerne.' });
  try { live = await unifi.hostDevices(src, hostId, { live: !!req.query.live }); } catch (e) { error = e.message; }
  const customers = db.prepare("SELECT id, name, unifi_host_id FROM customers WHERE vendor='unifi' ORDER BY name").all();
  res.render('site', { title: site ? site.name : 'Site', site: site || { src, hostId, siteId, name: hostId }, live, error, customers, consoleUrl: `https://unifi.ui.com/consoles/${encodeURIComponent(hostId)}/network/default/dashboard` });
});

// Kopiér nøgle-indstillingerne fra den kilde sitet blev fundet med
function keyFields(src) {
  if (src === 'g') return { ukey_mode: 'global', fabric_name: null, unifi_api_key: null };
  const from = db.prepare('SELECT fabric_name, name, unifi_api_key FROM customers WHERE id=?').get(Number(String(src).slice(1)));
  if (!from) throw new Error('Nøglen findes ikke længere.');
  return { ukey_mode: 'fabric', fabric_name: from.fabric_name || from.name, unifi_api_key: from.unifi_api_key };
}

async function afterLink(req, id) {
  // Demo-enheder giver ingen mening, når kunden har rigtige data
  db.prepare("DELETE FROM devices WHERE customer_id=? AND source='mock'").run(id);
  unifi.clearSiteCache();
  try { await unifi.sync(); } catch (e) { console.error('Synk efter kobling fejlede:', e.message); }
  return db.prepare('SELECT COUNT(*) n FROM devices WHERE customer_id=?').get(id).n;
}

router.post('/sites/create', requireRole('director'), async (req, res) => {
  const b = req.body;
  try {
    if (!b.hostId || !unifi.sourceBySrc(b.src)) throw new Error('Sitet blev ikke fundet.');
    const name = (b.name || '').trim() || 'Ny kunde';
    const f = { name, vendor: 'unifi', package: PKG.get(b.package) ? b.package : PKG.defaultKey(), network_size: 'small', distance_km: 0, unifi_host_id: b.hostId, unifi_site_id: b.siteId || null, ...keyFields(b.src) };
    const cols = Object.keys(f);
    const id = db.prepare(`INSERT INTO customers(${cols.join(',')}) VALUES (${cols.map((k) => '@' + k).join(',')})`).run(f).lastInsertRowid;
    require('../numina').touch(id);
    require('../custcode').fill();
    audit(req.user.id, 'customer.created_from_site', id, `${name} · host ${b.hostId}`, req.ip);
    const n = await afterLink(req, id);
    flash(req, 'ok', `Kunden "${name}" er oprettet og har hentet ${n} enhed${n === 1 ? '' : 'er'}. Udfyld kontaktoplysninger og pakke.`);
    res.redirect(`/customers/${id}/edit`);
  } catch (e) { flash(req, 'error', e.message); res.redirect('/sites'); }
});

router.post('/sites/link', requireRole('director'), async (req, res) => {
  const b = req.body;
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(b.customer_id);
  try {
    if (!c) throw new Error('Vælg en kunde.');
    if (!b.hostId || !unifi.sourceBySrc(b.src)) throw new Error('Sitet blev ikke fundet.');
    const k = keyFields(b.src);
    db.prepare('UPDATE customers SET vendor=\'unifi\', unifi_host_id=?, unifi_site_id=?, ukey_mode=?, fabric_name=COALESCE(?, fabric_name), unifi_api_key=COALESCE(?, unifi_api_key) WHERE id=?')
      .run(b.hostId, b.siteId || null, k.ukey_mode, k.fabric_name, k.unifi_api_key, c.id);
    audit(req.user.id, 'customer.linked_site', c.id, `host ${b.hostId}`, req.ip);
    const n = await afterLink(req, c.id);
    flash(req, 'ok', `${c.name} er knyttet til sitet og har ${n} enhed${n === 1 ? '' : 'er'}.`);
    res.redirect(`/customers/${c.id}?tab=devices`);
  } catch (e) { flash(req, 'error', e.message); res.redirect('/sites'); }
});

router.post('/sites/unlink/:id', requireRole('director'), (req, res) => {
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(req.params.id);
  if (c) {
    db.prepare('UPDATE customers SET unifi_host_id=NULL, unifi_site_id=NULL WHERE id=?').run(c.id);
    db.prepare("DELETE FROM devices WHERE customer_id=? AND source='unifi'").run(c.id);
    audit(req.user.id, 'customer.unlinked_site', c.id, null, req.ip);
    unifi.clearSiteCache();
    flash(req, 'ok', `${c.name} er ikke længere knyttet til et site.`);
  }
  res.redirect('/sites');
});

router.post('/sites/refresh', requireRole('director', 'support'), async (req, res) => {
  unifi.clearSiteCache();
  try { await unifi.sync(); flash(req, 'ok', 'Sites og enheder er hentet igen.'); } catch (e) { flash(req, 'error', 'Fejl: ' + e.message); }
  res.redirect('/sites');
});

// Skjul en console uden adgang (kommer igen, hvis adgangen ændrer sig)
router.post('/sites/console/:id/dismiss', requireRole('director', 'support'), (req, res) => {
  require('../fabricwatch').dismiss(String(req.params.id));
  res.redirect('/sites');
});

module.exports = router;
