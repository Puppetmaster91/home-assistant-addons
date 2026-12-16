// Internetmåling mod kundens gateway, som PingPlotter: mtr kører fra serveren (Home Assistant)
// mod gatewayens offentlige IP og gemmer tab og svartid for hvert hop.
const { execFile } = require('child_process');
const { db } = require('./db');
const { cfg } = require('./config');

db.exec(`CREATE TABLE IF NOT EXISTS mtr_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  ts TEXT NOT NULL, target TEXT NOT NULL, tool TEXT,
  hops TEXT, loss REAL, avg REAL, best REAL, worst REAL, error TEXT
);
CREATE INDEX IF NOT EXISTS idx_mtr ON mtr_runs(customer_id, ts);`);

const target = (c) => (c.wan_ip || c.wan_ip_auto || '').trim();
// Kun IP-adresser og værtsnavne; aldrig noget der ligner et flag eller en shell-streng
const validTarget = (t) => /^[A-Za-z0-9][A-Za-z0-9.:-]{0,252}$/.test(t);

function run(cmd, args, timeout) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      if (err) { err.stderr = stderr; return reject(err); }
      resolve(stdout);
    });
  });
}

const round = (n) => (n == null || Number.isNaN(Number(n)) ? null : Math.round(Number(n) * 10) / 10);

// mtr --json giver report.hubs[]: { count, host, Loss%, Snt, Last, Avg, Best, Wrst, StDev }
async function measure(t, cycles) {
  try {
    const out = await run('mtr', ['--json', '-n', '-c', String(cycles), t], 20000 + cycles * 3000);
    const hubs = JSON.parse(out)?.report?.hubs || [];
    let hops = hubs.map((h) => {
      const dead = h.host === '???' || Number(h['Loss%']) >= 100;
      return { n: h.count, host: h.host, loss: round(h['Loss%']), sent: h.Snt, last: dead ? null : round(h.Last), avg: dead ? null : round(h.Avg), best: dead ? null : round(h.Best), worst: dead ? null : round(h.Wrst), sd: dead ? null : round(h.StDev) };
    });
    // En række "???" til sidst betyder, at målet ikke svarede. Vis kun én af dem.
    while (hops.length > 1 && hops[hops.length - 1].host === '???' && hops[hops.length - 2].host === '???') hops.splice(hops.length - 2, 1);
    return { tool: 'mtr', hops };
  } catch (e) {
    if (e.code !== 'ENOENT') throw new Error((e.stderr || e.message || '').toString().trim().split('\n').pop() || 'mtr fejlede');
  }
  // Uden mtr: kun ping til målet
  const out = await run('ping', ['-n', '-c', String(cycles), '-W', '2', t], 10000 + cycles * 2500).catch((e) => e.stdout || (e.code === 'ENOENT' ? Promise.reject(new Error('Hverken mtr eller ping findes på serveren.')) : ''));
  const loss = /([\d.]+)% packet loss/.exec(out)?.[1];
  const rtt = /= ([\d.]+)\/([\d.]+)\/([\d.]+)/.exec(out);
  return { tool: 'ping', hops: [{ n: 1, host: t, loss: loss != null ? Number(loss) : 100, sent: cycles, avg: rtt ? round(rtt[2]) : null, best: rtt ? round(rtt[1]) : null, worst: rtt ? round(rtt[3]) : null }] };
}

async function runFor(c, cycles = 10) {
  const t = target(c);
  if (!t) throw new Error('Kunden har ingen offentlig IP. Knyt kunden til et UniFi-site, eller skriv IP\'en under Rediger.');
  if (!validTarget(t)) throw new Error('IP-adressen eller værtsnavnet er ugyldigt.');
  const ts = new Date().toISOString();
  try {
    const { tool, hops } = await measure(t, cycles);
    const last = hops[hops.length - 1] || {};
    // Svarede målet ikke (sidste hop er ???), tæller det som 100 % tab til gatewayen
    const reached = last.host && last.host !== '???';
    const info = { loss: reached ? last.loss : 100, avg: reached ? last.avg : null, best: reached ? last.best : null, worst: reached ? last.worst : null };
    const id = db.prepare('INSERT INTO mtr_runs(customer_id,ts,target,tool,hops,loss,avg,best,worst) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(c.id, ts, t, tool, JSON.stringify(hops), info.loss, info.avg, info.best, info.worst).lastInsertRowid;
    return { id, ts, target: t, tool, hops, ...info };
  } catch (e) {
    db.prepare('INSERT INTO mtr_runs(customer_id,ts,target,error) VALUES (?,?,?,?)').run(c.id, ts, t, e.message.slice(0, 300));
    throw e;
  }
}

// Baggrundsjob: én kunde ad gangen, så serveren ikke belastes. Data ældre end 14 dage slettes.
let busy = false, lastRun = 0;
async function tick() {
  const every = Number(cfg('mtr_interval_minutes'));
  if (!every || every <= 0 || busy || Date.now() - lastRun < every * 60e3) return;
  busy = true; lastRun = Date.now();
  try {
    const list = db.prepare("SELECT * FROM customers WHERE COALESCE(mtr_enabled,1)=1 AND COALESCE(NULLIF(wan_ip,''), wan_ip_auto) IS NOT NULL").all();
    for (const c of list) { try { await runFor(c, 10); } catch (e) { /* gemt som fejl */ } }
    db.prepare('DELETE FROM mtr_runs WHERE ts < ?').run(new Date(Date.now() - 14 * 864e5).toISOString());
  } finally { busy = false; }
}

function history(customerId, hours) {
  return db.prepare('SELECT id, ts, loss, avg, best, worst, error FROM mtr_runs WHERE customer_id=? AND ts >= ? ORDER BY ts')
    .all(customerId, new Date(Date.now() - hours * 3600e3).toISOString());
}
function get(customerId, id) {
  const r = id ? db.prepare('SELECT * FROM mtr_runs WHERE customer_id=? AND id=?').get(customerId, id)
    : db.prepare('SELECT * FROM mtr_runs WHERE customer_id=? AND error IS NULL ORDER BY ts DESC LIMIT 1').get(customerId);
  return r ? { ...r, hops: JSON.parse(r.hops || '[]') } : null;
}

module.exports = { target, runFor, tick, history, get, validTarget };
