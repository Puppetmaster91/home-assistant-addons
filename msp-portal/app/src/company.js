// Firmaoplysninger (settings company_*): vises på fakturaer, tilbud, rapporter og hjemmesidens bund. Rettes under Indstillinger → Firma.
const fs = require('fs');
const path = require('path');
const { getSettings, setSetting } = require('./db');
const { MEDIA } = require('./website');

const digits = (v) => v.replace(/[\s.-]/g, '');
// [nøgle, label, tjek]: tjek returnerer den rensede værdi eller null ved fejl
const FIELDS = {
  company_name: ['Firmanavn', (v) => v || null],
  company_cvr: ['CVR-nummer', (v) => { const d = digits(v).replace(/^DK/i, ''); return !v ? '' : /^\d{8}$/.test(d) ? d : null; }],
  company_address: ['Adresse', (v) => v],
  company_zip: ['Postnummer', (v) => v.slice(0, 12)],
  company_city: ['By', (v) => v],
  company_phone: ['Telefon', (v) => v.slice(0, 40)],
  company_email: ['E-mail', (v) => (!v || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) ? v : null)],
  company_web: ['Hjemmeside', (v) => v],
  company_bank: ['Bank', (v) => v],
  company_bank_reg: ['Reg.nr.', (v) => { const d = digits(v); return !v ? '' : /^\d{4}$/.test(d) ? d : null; }],
  company_bank_account: ['Kontonummer', (v) => { const d = digits(v); return !v ? '' : /^\d{4,10}$/.test(d) ? d : null; }],
};
// Gemmer de gyldige felter og returnerer navnene på dem, der blev afvist
function save(b) {
  const bad = [];
  for (const [k, [label, check]] of Object.entries(FIELDS)) {
    if (!(k in b)) continue;
    const v = check(String(b[k] || '').trim().slice(0, 200));
    if (v === null) bad.push(label); else setSetting(k, v);
  }
  return bad;
}
// Linjer til visning: adresse, CVR og kontakt
function info(s = getSettings()) {
  const city = [s.company_zip, s.company_city].filter(Boolean).join(' ');
  return { name: s.company_name || '', cvr: s.company_cvr || '', address: [s.company_address, city].filter(Boolean).join(', '),
    contact: [s.company_phone, s.company_email, s.company_web].filter(Boolean).join(' · '),
    bank: s.company_bank_reg && s.company_bank_account ? `${s.company_bank ? s.company_bank + ', ' : ''}reg.nr. ${s.company_bank_reg}, kontonr. ${s.company_bank_account}` : '',
    logo: s.company_logo || '' };
}
const lines = (s) => { const i = info(s); return [i.address, i.cvr && `CVR ${i.cvr}`, i.contact].filter(Boolean); };
// Fuld sti til logoet (PNG/JPG), hvis filen findes
const logoFile = (s) => { const f = info(s).logo && path.join(MEDIA, path.basename(info(s).logo)); return f && fs.existsSync(f) ? f : null; };

module.exports = { FIELDS, save, info, lines, logoFile };
