// Testhjælper til udvikling: en login-session mod en lokal portal.
// Brug: const { mk } = require('./tools/session'); const a = mk(); await a.login(email, pw); await a.post('/sti', { felt: 'x' });
const BASE = process.env.PORTAL_URL || 'http://localhost:8746';
function mk(base = BASE) {
  let cookie = '', csrf = '';
  const req = async (p, o = {}) => {
    const r = await fetch(base + p, { redirect: 'manual', ...o, headers: { cookie, ...(o.headers || {}) } });
    for (const c of r.headers.getSetCookie()) { const kv = c.split(';')[0], k = kv.split('=')[0]; cookie = cookie.split('; ').filter((x) => x && !x.startsWith(k + '=')).concat(kv).join('; '); }
    return r;
  };
  const grab = (t) => (t.match(/name="_csrf" value="([^"]+)"/) || [])[1];
  // Formular (urlencoded). Returnerer [status, location]
  const post = async (p, d = {}) => { const r = await req(p, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: csrf, ...d }) }); return [r.status, r.headers.get('location')]; };
  // Multipart med filer: files = [[navn, Buffer, mime]]. CSRF sendes i adressen, som i portalens egne formularer
  const upload = async (p, d = {}, files = []) => {
    const fd = new FormData(); for (const [k, v] of Object.entries(d)) fd.append(k, v); for (const [n, b, t] of files) fd.append('files', new Blob([b], { type: t }), n);
    const r = await req(p + (p.includes('?') ? '&' : '?') + '_csrf=' + csrf, { method: 'POST', body: fd }); return [r.status, r.headers.get('location')];
  };
  // Login roterer sessionen, så CSRF hentes igen bagefter
  const login = async (email, password) => { csrf = grab(await (await req('/login')).text()); await post('/login', { email, password }); csrf = grab(await (await req('/profile')).text()); };
  const text = async (p) => { const r = await req(p); return [r.status, (await r.text()).replace(/<script[\s\S]*?<\/script>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')]; };
  return { req, post, upload, login, text, csrf: () => csrf };
}
module.exports = { mk };
