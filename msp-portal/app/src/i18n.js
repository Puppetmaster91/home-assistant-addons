// Sprog: portalen er skrevet på dansk. Vælger en bruger engelsk, oversættes den færdige
// HTML på vej ud: tekster mellem tags og udvalgte attributter slås op i en ordbog
// (src/i18n/en.txt, én linje pr. tekst: dansk => engelsk). {0}, {1} … er pladsholdere
// for værdier, der indsættes i teksten. Brugerdata oversættes kun, hvis hele teksten
// tilfældigvis er en kendt portaltekst.
const fs = require('fs');
const path = require('path');

const LANGS = { da: 'Dansk', en: 'English' };
const norm = (s) => s.replace(/\s+/g, ' ').trim();
const decode = (s) => s.replace(/&(#39|#34|quot|amp|lt|gt|nbsp|#x27);/g, (m, e) => ({ '#39': "'", '#34': '"', quot: '"', amp: '&', lt: '<', gt: '>', nbsp: ' ', '#x27': "'" })[e]);
const escText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s) => escText(s).replace(/"/g, '&#34;');
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Faste mønstre (ugedage, måneder) ud over ordbogen
const WD = { Søn: 'Sun', Man: 'Mon', Tir: 'Tue', Ons: 'Wed', Tor: 'Thu', Fre: 'Fri', Lør: 'Sat' };
const WDL = { søndag: 'Sunday', mandag: 'Monday', tirsdag: 'Tuesday', onsdag: 'Wednesday', torsdag: 'Thursday', fredag: 'Friday', lørdag: 'Saturday' };
const MON = { jan: 'Jan', feb: 'Feb', mar: 'Mar', apr: 'Apr', maj: 'May', jun: 'Jun', jul: 'Jul', aug: 'Aug', sep: 'Sep', okt: 'Oct', nov: 'Nov', dec: 'Dec' };
const MONL = { januar: 'January', februar: 'February', marts: 'March', april: 'April', maj: 'May', juni: 'June', juli: 'July', august: 'August', september: 'September', oktober: 'October', november: 'November', december: 'December' };
const WORDS = { ...WD, ...WDL, ...MON, ...MONL };

let dict = null, pats = null;
function load() {
  dict = new Map(); pats = [];
  const f = path.join(__dirname, 'i18n', 'en.txt');
  const lines = fs.readFileSync(f, 'utf8').split('\n');
  // Tekster om Dinero findes også med Numina (samme sætning, andet regnskabsprogram); egne linjer med Numina vinder
  for (const line of [...lines.filter((l) => /Dinero/.test(l) && !/Numina/.test(l)).map((l) => l.replace(/Dinero/g, 'Numina')), ...lines]) {
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf(' => '); if (i < 1) continue;
    const da = norm(decode(line.slice(0, i))), en = line.slice(i + 4).trim();
    if (!/\{\d\}/.test(da)) { dict.set(da, en); continue; }
    const parts = da.split(/\{(\d)\}/); const order = [];
    let re = '^';
    parts.forEach((p, k) => { if (k % 2) { order.push(Number(p)); re += '(.*?)'; } else re += reEsc(p); });
    const lits = parts.filter((_, k) => k % 2 === 0).filter(Boolean).sort((a, b) => b.length - a.length);
    pats.push({ re: new RegExp(re + '$', 's'), order, en, key: lits[0] || '', weight: lits.join('').length, weak: lits.join('').replace(/[^\p{L}]/gu, '').length < 10 });
  }
  pats.sort((a, b) => b.weight - a.weight);
}

// Oversæt én tekst (allerede afkodet og uden ekstra mellemrum). Returnerer null ved ukendt tekst.
function tr(s, depth = 0) {
  if (!dict) load();
  if (!s || !/\p{L}/u.test(s)) return null;
  const hit = dict.get(s);
  if (hit !== undefined) return hit;
  if (depth > 2) return null;
  for (const p of pats) {
    if (p.key && !s.includes(p.key)) continue;
    const m = p.re.exec(s); if (!m) continue;
    // Korte, generiske mønstre (fx "{0} til {1}") må kun bruges, når værdierne er tal eller kendte tekster
    const caps = p.order.map((n, k) => m[k + 1]); const trs = caps.map((v) => (v.trim() ? tr(norm(v), depth + 1) : null));
    if (p.weak && caps.some((v) => v.trim() && !dict.has(norm(v)) && !/^[\d\s.,:/%–+-]*\d[\d\s.,:/%–+-]*(\s?\p{L}{1,4}\.?)?$/u.test(v))) continue;
    const vals = {};
    p.order.forEach((n, k) => { vals[n] = trs[k] ?? wordsOnly(caps[k], true); });
    return p.en.replace(/\{(\d)\}/g, (_, n) => vals[n] ?? '');
  }
  // Tekst sat sammen af flere dele, fx "Afventer · 3 dage siden"
  if (s.includes(' · ')) { const parts = s.split(' · '); const t = parts.map((x) => tr(x, depth + 1)); if (t.some((x) => x != null)) return t.map((x, k) => x ?? parts[k]).join(' · '); }
  if (s.includes(', ')) { const parts = s.split(', '); const t = parts.map((x) => tr(x, depth + 1)); if (t.every((x) => x != null)) return t.join(', '); }
  if (s.includes(': ')) { const i = s.indexOf(': '); const a = tr(s.slice(0, i), depth + 1), b = tr(s.slice(i + 2), depth + 1); if (a != null || b != null) return (a ?? s.slice(0, i)) + ': ' + (b ?? s.slice(i + 2)); }
  const pre = s.match(/^([·(\-–,]\s*|\s+)(.*)$/s); if (pre) { const t = tr(pre[2], depth + 1); if (t != null) return pre[1] + t; }
  const post = s.match(/^(.*?)([.:,)]|\s*·|\s*\([^)]*\d[^)]*\))$/s); if (post && post[1]) { const t = tr(post[1], depth + 1); if (t != null) return t + post[2]; }
  if (s.length > 30) return null;
  const w = wordsOnly(s);
  return w !== s ? w : null;
}
// Ugedage og måneder i fx "Man 15/12" eller "december 2026"
function wordsOnly(s, force) {
  return s.replace(/(^|[\s(])(\p{L}+)(?=$|[\s.,)])/gu, (m, a, w) => (WORDS[w] && (force || /\d/.test(s) || s.trim() === w) ? a + WORDS[w] : m));
}

function trText(raw) {
  const d = decode(raw); const n = norm(d);
  if (!n) return raw;
  const t = tr(n); if (t == null) return raw;
  const lead = d.match(/^\s*/)[0], trail = d.match(/\s*$/)[0];
  return lead + escText(t) + trail;
}
// Tekst i JavaScript-strenge ('…' og "…"), fx confirm('Slet kunden?')
function trJs(code) {
  return code.replace(/(['"])((?:(?!\1)[^\\\n]|\\.){2,200})\1/g, (m, q, body) => {
    if (!/^\p{Lu}|\s/u.test(body)) return m;
    const t = dict.get(norm(body.replace(/\\(.)/g, '$1'))); if (t === undefined) return m;
    return q + t.replace(/\\/g, '\\\\').replace(new RegExp(q, 'g'), '\\' + q) + q;
  });
}
const ATTRS = /(\s(?:placeholder|title|aria-label|alt|data-confirm|data-label|label)=")([^"]*)(")/g;
function trTag(tag) {
  if (/^<\/|^<!/.test(tag)) return tag;
  let t = tag.replace(ATTRS, (m, a, v, b) => { const x = tr(norm(decode(v))); return x == null ? m : a + escAttr(x) + b; });
  // Knapper: value på submit/button
  if (/^<input\b/i.test(t) && /\stype="(submit|button)"/i.test(t)) t = t.replace(/(\svalue=")([^"]*)(")/, (m, a, v, b) => { const x = tr(norm(decode(v))); return x == null ? m : a + escAttr(x) + b; });
  t = t.replace(/(\son(?:click|submit|change)=")([^"]*)(")/g, (m, a, v, b) => a + escAttr(trJs(decode(v))) + b);
  return t.replace(/^<html\b([^>]*)\blang="da"/i, '<html$1lang="en"');
}

function translateHtml(html) {
  if (!dict) load();
  let out = '', skip = null;
  const re = /<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>|<textarea\b[^>]*>[\s\S]*?<\/textarea>|<!--[\s\S]*?-->|<[^>]*>|[^<]+/gi;
  let m;
  while ((m = re.exec(html))) {
    const s = m[0];
    if (s[0] !== '<') { out += skip ? s : trText(s); continue; }
    if (/^<script/i.test(s)) {
      const i = s.indexOf('>') + 1, j = s.lastIndexOf('</');
      out += trTag(s.slice(0, i)) + (/application\/(ld\+)?json/.test(s.slice(0, i)) ? s.slice(i, j) : trJs(s.slice(i, j))) + s.slice(j); continue;
    }
    if (/^<textarea/i.test(s)) { const i = s.indexOf('>') + 1; out += trTag(s.slice(0, i)) + s.slice(i); continue; }
    if (/^<(style|!--)/i.test(s)) { out += s; continue; }
    // Indhold, brugeren selv har skrevet (fx hjemmesidens tekster), markeres med translate="no"
    if (!skip && (/^<pre\b/i.test(s) || /\stranslate="no"/i.test(s)) && !s.endsWith('/>')) skip = s.match(/^<(\w+)/)[1].toLowerCase();
    else if (skip && s.toLowerCase().startsWith('</' + skip)) skip = null;
    out += trTag(s);
  }
  return out;
}

// Middleware: vælg sprog og oversæt HTML-svar
function middleware(getDefault, saveUser) {
  return (req, res, next) => {
    const q = req.query.lang;
    if (q && LANGS[q]) { if (req.session) req.session.lang = q; if (req.user && req.user.lang !== q) { saveUser(req.user.id, q); req.user.lang = q; } }
    const lang = (req.user?.lang && LANGS[req.user.lang] ? req.user.lang : null) || req.session?.lang || getDefault() || 'da';
    req.lang = res.locals.lang = LANGS[lang] ? lang : 'da';
    res.locals.LANGS = LANGS;
    res.locals.t = (s) => (req.lang === 'en' ? tr(norm(s)) ?? s : s);
    if (req.lang !== 'en') return next();
    const send = res.send.bind(res);
    res.send = (body) => {
      if (typeof body === 'string') {
        const ct = res.get('Content-Type');
        if (!ct || /html/.test(ct)) {
          if (!ct && !/^\s*</.test(body)) body = tr(norm(body)) ?? body; // korte tekstsvar, fx CSRF-fejl
          else body = translateHtml(body);
        }
      }
      return send(body);
    };
    next();
  };
}

module.exports = { LANGS, tr: (s) => tr(norm(s)), translateHtml, middleware, reload: load };
