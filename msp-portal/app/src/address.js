// Kundens adresse i felter: street, zip, city, region og country (ISO-kode). customers.address er den samlede tekst, som vises
// og bruges på dokumenter, til kørsel og i NetBox. Er felterne tomme (ældre kunder og webshop), deles den samlede tekst op ved læsning.
const { db } = require('./db');

const KEYS = ['street', 'zip', 'city', 'region', 'country'];
for (const k of KEYS) if (!db.prepare('PRAGMA table_info(customers)').all().some((c) => c.name === k)) db.exec(`ALTER TABLE customers ADD COLUMN ${k} TEXT`);
// Kundetype: 1 = privatperson (har intet CVR), 0 = erhverv
if (!db.prepare('PRAGMA table_info(customers)').all().some((c) => c.name === 'person')) db.exec('ALTER TABLE customers ADD COLUMN person INTEGER NOT NULL DEFAULT 0');

const CODES = 'DK SE NO FI IS FO GL DE NL BE LU FR GB IE ES PT IT AT CH LI PL CZ SK HU SI HR RO BG GR CY MT EE LV LT UA RS BA ME MK AL MD TR US CA MX BR AR CL AU NZ JP KR CN HK TW SG TH VN MY ID PH IN AE SA IL EG MA ZA KE NG'.split(' ');
const names = {};
const countryName = (code, lang = 'da') => (names[lang] ??= new Intl.DisplayNames([lang], { type: 'region' })).of(code);
const countries = (lang = 'da') => { const [dk, ...rest] = CODES.map((c) => [c, countryName(c, lang)]); return [dk, ...rest.sort((a, b) => a[1].localeCompare(b[1], lang))]; };

const t = (v, max = 200) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max) || null;
// "Vej 1, 2. tv, 4000 Roskilde" → felter. Kan den ikke deles, står det hele i street
function parse(text) {
  const s = String(text || '').replace(/\s*[\r\n]+\s*/g, ', ').replace(/,?\s*(Danmark|Denmark)\s*$/i, '').trim();
  const m = s.match(/^(?:(.*?)[,\s]+)?(?:DK[- ]?)?(\d{4})\s+([^\d,]+)$/i);
  return { street: t(m ? m[1] : s), zip: m ? m[2] : null, city: m ? t(m[3]) : null, region: null, country: 'DK' };
}
// Formularen sætter altid landet, så uden land er adressen endnu ikke delt
const of = (c) => (c.country ? Object.fromEntries(KEYS.map((k) => [k, c[k] || null])) : parse(c.address));
// Regionen hører kun til postadressen uden for Danmark
function format(a) {
  const abroad = a.country && a.country !== 'DK';
  return [a.street, [a.zip, a.city].filter(Boolean).join(' '), abroad && a.region, abroad && countryName(a.country)].filter(Boolean).join(', ') || null;
}
// Felterne fra kundeformularen plus den samlede tekst
function fromForm(b) {
  const a = { street: t(b.street), zip: t(b.zip, 20), city: t(b.city, 100), region: t(b.region, 100), country: CODES.includes(b.country) ? b.country : 'DK' };
  return { ...a, address: format(a) };
}
module.exports = { KEYS, countries, countryName, parse, of, format, fromForm };
