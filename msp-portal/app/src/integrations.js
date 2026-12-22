// Oversigten over integrationer (Indstillinger → Integrationer): grupper, korte beskrivelser, status og afsnit på den enkelte side.
// Felterne selv står i config.js. En ny integration skal have en linje i GROUPS og i status(); mangler den i GROUPS, lægges den under "Andet".
const C = require('./config');
const { fmtDate } = require('./lib');

// gruppe → [nøgle, bogstaver i ikonet, kort beskrivelse]
const GROUPS = {
  'Netværk og dokumentation': [['unifi', 'UF', 'Henter enheder, status og oppetid fra jeres UniFi-konsoller.'], ['omada', 'OM', 'Henter enheder, status og alarmer fra TP-Link Omada.'], ['netbox', 'NB', 'Holder kunder, enheder og IP-net ens i NetBox og portalen.']],
  'Overvågning og beskeder': [['zabbix', 'ZX', 'Gør problemer i Zabbix til alarmer og sager.'], ['orion', 'OR', 'Gør alarmer i Orion til alarmer og sager.'], ['notify', 'SM', 'SMS og push ved kritiske sager, også uden for kontortid.'], ['hook', 'WH', 'Besked i Teams, Slack eller Discord, når en enhed går ned.']],
  'Økonomi': [['numina', 'NU', 'Sender fakturaer til Numina og henter betalinger.'], ['dinero', 'DI', 'Sender fakturaer til Dinero og henter betalinger.']],
  'Mail, kalender og AI': [['mail', '@', 'Sender mails fra sager og henter kundernes svar.'], ['calsync', 'KA', 'Lægger ferie og vagter i Outlook eller Google Kalender.'], ['ai', 'AI', 'Svarer kunderne i chatten.']],
};
// Overskrifter på siden: feltet, afsnittet begynder ved, evt. med [vælger, værdi], hvis det kun gælder ét valg
const SECTIONS = {
  sync_interval_minutes: ['Hentning'], dinero_account: ['Fakturaer'], numina_account: ['Fakturaer og kunder'], m365_tenant: ['Microsoft 365', 'calsync_provider', 'm365'], google_sa_json: ['Google Workspace', 'calsync_provider', 'google'],
  calsync_team: ['Synkronisering'], smtp_host: ['Afsendelse (SMTP)'], imap_host: ['Modtagelse (IMAP)'], mail_case_addrs: ['Sager og henvendelser'],
  zabbix_min_severity: ['Alarmer og kunder'], zabbix_insecure: ['Hentning'], orion_property: ['Alarmer og kunder'], orion_insecure: ['Hentning'], netbox_tag: ['Synkronisering'],
  notify_oncall: ['Modtagere'], notify_sms_provider: ['SMS'], gatewayapi_token: ['GatewayAPI', 'notify_sms_provider', 'gatewayapi'], notify_sms_url: ['Egen SMS-adresse', 'notify_sms_provider', 'url'], ntfy_url: ['Push (ntfy og Pushover)'],
};
// Felterne delt i afsnit: [{ title, when: [vælger, værdi] | null, fields }]
function sections(k) {
  const out = [{ title: '', when: null, fields: [] }];
  for (const f of C.INTEG[k].fields) {
    const s = SECTIONS[f[0]];
    if (s) out.push({ title: s[0], when: s[1] ? [s[1], s[2]] : null, fields: [] });
    out.at(-1).fields.push(f);
  }
  return out.filter((s) => s.fields.length);
}

// Status: [farve, tekst]. Tom farve = ikke i brug, warn/bad = kræver opmærksomhed
function status(k, state = {}) {
  const on = (key) => C.cfg(key) === '1', has = (...keys) => keys.every((x) => C.cfg(x)), run = (bad) => (bad ? ['bad', 'fejl'] : ['ok', 'aktiv']), OFF = ['', 'slået fra'], NONE = ['', 'ikke sat op'];
  switch (k) {
    case 'unifi': return has('unifi_api_key') ? ['ok', 'forbundet'] : ['warn', 'demo-data'];
    case 'ai': return C.cfg('ai_enabled') === '0' ? OFF : has('anthropic_api_key') ? ['ok', 'aktiv'] : ['warn', 'demo-svar'];
    case 'numina': return !has('numina_api_key') ? NONE : !on('numina_use') ? OFF : state.numina?.errors?.length ? ['bad', 'fejl'] : ['ok', 'sat op'];
    case 'dinero': return has('dinero_client_id', 'dinero_client_secret', 'dinero_api_key', 'dinero_org_id') ? ['ok', 'API'] : ['', 'CSV-eksport'];
    case 'omada': return has('omada_url', 'omada_id') && (has('omada_api_key') || has('omada_client_id', 'omada_client_secret')) ? ['ok', 'sat op'] : NONE;
    case 'hook': return has('alert_webhook_url') ? ['ok', 'sat op'] : NONE;
    case 'notify': return !on('notify_enabled') ? OFF : (has('notify_sms_provider') && C.cfg('notify_sms_provider') !== 'none') || has('ntfy_url') || has('pushover_token') ? ['ok', C.cfg('notify_when') === 'always' ? 'altid' : 'uden for kontortid'] : ['warn', 'ingen kanal'];
    case 'calsync': return !on('calsync_enabled') ? OFF : state.calsync?.ok === false ? ['bad', 'fejl'] : ['ok', C.cfg('calsync_provider') === 'google' ? 'Google' : 'Microsoft 365'];
    case 'zabbix': case 'orion': return !on(k + '_enabled') ? OFF : run(state[k]?.ok === false);
    case 'netbox': return !on('netbox_enabled') ? OFF : run(state.netbox?.ok === false || state.netbox?.errors?.length);
    case 'mail': return !on('mail_enabled') ? OFF : !has('smtp_host') ? ['warn', 'mangler SMTP'] : ['ok', has('imap_host') ? 'sender og modtager' : 'sender'];
    default: return NONE;
  }
}
// Seneste kørsel for dem, der henter eller synkroniserer
function states() {
  const ext = require('./extalerts').state();
  return { zabbix: ext.zabbix, orion: ext.orion, netbox: require('./netbox').state(), calsync: require('./calsync').state(), numina: require('./numina').state() };
}
function card(k, info, st) {
  const [css, label] = status(k, st), use = css === '' ? 'off' : css === 'ok' ? 'on' : 'warn';
  return { k, name: C.INTEG[k].name, icon: info[1], short: info[2], css, label, use, last: use !== 'off' && st[k]?.at ? fmtDate(st[k].at) : '', fields: C.INTEG[k].fields.map((f) => f[1]).join(', ') };
}
function overview() {
  const st = states(), known = new Set(Object.values(GROUPS).flat().map((i) => i[0])), rest = Object.keys(C.INTEG).filter((k) => !known.has(k)).map((k) => [k, C.INTEG[k].name.slice(0, 2), '']);
  const rank = { warn: 0, on: 0, off: 1 }; // dem i brug først
  return Object.entries(rest.length ? { ...GROUPS, Andet: rest } : GROUPS).map(([title, l]) => ({ title, cards: l.filter((i) => C.INTEG[i[0]]).map((i) => card(i[0], i, st)).sort((a, b) => rank[a.use] - rank[b.use]) }));
}
const one = (k) => overview().flatMap((g) => g.cards).find((c) => c.k === k);

module.exports = { overview, one, sections, states };
