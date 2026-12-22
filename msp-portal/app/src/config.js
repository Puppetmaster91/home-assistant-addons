// Integrationer: gemmes i databasen (settings med præfikset "integ."), så de kan rettes i portalen.
// Er et felt tomt i databasen, bruges værdien fra Home Assistant-konfigurationen / miljøvariablen.
const { db } = require('./db');

const INTEG = {
  unifi: { name: 'UniFi Site Manager API', help: 'Hentes på unifi.ui.com under Settings → API. Nøglen gælder for alle sites uden for en fabric. Kunder i en fabric får deres egen nøgle under kunden.',
    fields: [['unifi_api_key', 'API-nøgle', 'secret', 'UNIFI_API_KEY'], ['sync_interval_minutes', 'Synkronisering hvert (minutter)', 'number', 'SYNC_INTERVAL_MINUTES', '5'], ['mtr_interval_minutes', 'Internetmåling (MTR) mod gateways hvert (minutter, 0 = fra)', 'number', 'MTR_INTERVAL_MINUTES', '5']] },
  ai: { name: 'AI-support (Claude)', help: 'Nøglen hentes på platform.claude.com. Uden nøgle svarer AI-supporten med simple demo-svar. Slås AI fra, forsvinder chatten for kunderne.',
    fields: [['ai_enabled', 'AI-support slået til', 'bool', null, '1'], ['anthropic_api_key', 'Claude API-nøgle', 'secret', 'ANTHROPIC_API_KEY'], ['ai_model', 'Model', 'text', 'AI_MODEL', 'claude-opus-5-5']] },
  dinero: { name: 'Dinero', help: 'Dineros gratis plan har ikke API-adgang. Så eksporterer portalen fakturaer som CSV, som du importerer i Dinero. Med API-adgang (Dinero → Indstillinger → Integrationer → API-nøgle, og en Client ID og secret fra Dineros udviklerside) sendes fakturaerne direkte til Dinero med kunden som kontakt.',
    fields: [['dinero_client_id', 'Client ID', 'text', 'DINERO_CLIENT_ID'], ['dinero_client_secret', 'Client secret', 'secret', 'DINERO_CLIENT_SECRET'], ['dinero_api_key', 'API-nøgle', 'secret', 'DINERO_API_KEY'], ['dinero_org_id', 'Organisations-ID', 'text', 'DINERO_ORG_ID'],
      ['dinero_account', 'Salgskonto i Dinero', 'number', null, '1000'], ['dinero_book', 'Bogfør fakturaerne med det samme (ellers lægges de som kladder i Dinero)', 'bool', null, '0']] },
  numina: { name: 'Numina', help: 'Sender de godkendte fakturaer til Numina med kunden som kontakt og henter betalingsstatus tilbage. API er med i Numinas gratis plan. Opret en API-nøgle i Numina under Settings → API & apps. Den skal kunne læse og skrive kontakter og fakturaer, læse kontoplanen, og bogføre fakturaer, hvis portalen skal bogføre eller sende dem til kunden. Når nøglen er udfyldt, går nye fakturaer til Numina i stedet for Dinero.',
    fields: [['numina_api_key', 'API-nøgle', 'secret', 'NUMINA_API_KEY'], ['numina_use', 'Send nye fakturaer til Numina (ellers bruges Dinero)', 'bool', null, '1'],
      ['numina_account', 'Salgskonto i Numina (Test forbindelsen viser dine salgskonti)', 'number', null, '1000'], ['numina_book', 'Bogfør fakturaerne med det samme (ellers lægges de som kladder i Numina)', 'bool', null, '0'],
      ['numina_pull', 'Hent fakturaer, der er lavet i Numina, ind i portalen', 'bool', null, '1'], ['numina_customers', 'Hold kunderne ved lige i Numina (navn, CVR, kontaktperson, mail, telefon og adresse)', 'bool', null, '1']] },
  omada: { name: 'TP-Link Omada (Open API)', help: 'Opret en Open API-klient i Omada-controlleren (Omada Cloud eller egen controller, version 5.9 eller nyere) under Settings → Platform Integration → Open API, med adgang til de sites, portalen skal se. Interface-adresse og Omada ID står på klienten. Vælg så Omada-sitet på kunden under Rediger. Enheder, status, oppetid og alarmer hentes som for UniFi.',
    fields: [['omada_url', 'Interface-adresse', 'text', 'OMADA_CLOUD_URL'], ['omada_id', 'Omada ID', 'text', 'OMADA_ID'], ['omada_client_id', 'Client ID', 'text', 'OMADA_CLIENT_ID'], ['omada_client_secret', 'Client secret', 'secret', 'OMADA_CLIENT_SECRET'],
      ['omada_api_key', 'API-nøgle i stedet for Client ID og secret (controller 6.4+, valgfri)', 'secret', 'OMADA_API_KEY']] },
  calsync: { name: 'Kalendersynk (Microsoft 365 / Google Workspace)', help: 'Lægger hver medarbejders ferie, fravær, overarbejde og vagter direkte i deres egen kalender i Outlook eller Google Kalender, og lederens kalender får teamets fravær. Begivenhederne er private, så kolleger kun ser optaget eller fraværende. Medarbejderen findes ud fra sin e-mailadresse i portalen. Se vejledningen i dokumentationen for, hvordan appen oprettes hos Microsoft eller Google.',
    fields: [['calsync_enabled', 'Synkronisering slået til', 'bool', null, '0'], ['calsync_provider', 'Kalender', 'select', null, 'm365', [['m365', 'Microsoft 365 (Outlook)'], ['google', 'Google Workspace']]],
      ['m365_tenant', 'Microsoft 365: Tenant ID (eller domæne)', 'text', 'M365_TENANT_ID'], ['m365_client_id', 'Microsoft 365: Application (client) ID', 'text', 'M365_CLIENT_ID'], ['m365_client_secret', 'Microsoft 365: Client secret', 'secret', 'M365_CLIENT_SECRET'],
      ['google_sa_json', 'Google: servicekontoens JSON-nøgle (indsæt hele filens indhold)', 'secret', 'GOOGLE_SA_JSON'],
      ['calsync_team', 'Læg teamets fravær i lederens kalender', 'bool', null, '1'], ['calsync_minutes', 'Synkronisér hvert (minutter)', 'number', null, '10']] },
  mail: { name: 'E-mail (SMTP og IMAP)', help: 'SMTP sender mails fra sagerne. IMAP henter kundernes svar, så de lander i den rigtige sag. Brug en egen postkasse til support, fx support@dit-domæne.dk. Hos Microsoft 365 og Gmail skal du bruge en app-adgangskode. Proton Mail sender med et SMTP-token, men modtagelse kræver Proton Bridge-add-on (se dokumentationen): brug dets værtsnavn, port 143, bridgens adgangskode, STARTTLS og selvsigneret certifikat.',
    fields: [['mail_enabled', 'E-mail slået til', 'bool', null, '0'],
      ['mail_from', 'Afsender (navn og adresse)', 'text', 'MAIL_FROM'], ['smtp_host', 'SMTP-server', 'text', 'SMTP_HOST'], ['smtp_port', 'SMTP-port (587 = STARTTLS, 465 = SSL)', 'number', 'SMTP_PORT', '587'],
      ['smtp_insecure', 'SMTP: acceptér selvsigneret certifikat (fx Proton Bridge)', 'bool', null, '0'], ['smtp_user', 'SMTP-brugernavn', 'text', 'SMTP_USER'], ['smtp_pass', 'SMTP-adgangskode', 'secret', 'SMTP_PASS'],
      ['imap_host', 'IMAP-server (tom = svar hentes ikke)', 'text', 'IMAP_HOST'], ['imap_port', 'IMAP-port (993 = SSL, 143 eller 1143 = STARTTLS, Proton Bridge)', 'number', 'IMAP_PORT', '993'],
      ['imap_security', 'IMAP-kryptering', 'select', null, 'auto', [['auto', 'Automatisk ud fra porten'], ['ssl', 'SSL/TLS'], ['starttls', 'STARTTLS (krævet)'], ['none', 'Ingen (kun på lokalnet)']]],
      ['imap_insecure', 'Acceptér selvsigneret certifikat (fx Proton Bridge)', 'bool', null, '0'],
      ['imap_user', 'IMAP-brugernavn (tom = samme som SMTP)', 'text', 'IMAP_USER'], ['imap_pass', 'IMAP-adgangskode (tom = samme som SMTP)', 'secret', 'IMAP_PASS'],
      ['imap_poll_minutes', 'Hent svar hvert (minutter)', 'number', 'IMAP_POLL_MINUTES', '2'],
      ['mail_case_addrs', 'Til-adresser til sager (kommasepareret, tom = alle mails i postkassen)', 'text', null], ['mail_lead_addrs', 'Til-adresser til henvendelser (kommasepareret)', 'text', null],
      ['mail_notify_staff', 'Send mail til den ansvarlige, når kunden svarer', 'bool', null, '1']] },
  zabbix: { name: 'Zabbix', help: 'Problemer i Zabbix bliver til alarmer og incidents på den rigtige kunde, og de løses, når Zabbix løser dem. Opret et API-token i Zabbix under Users → API tokens (Zabbix 6.4 eller nyere). Kunden findes ud fra tagget customer (eller kunde) med kundens forkortelse, ud fra listen herunder eller ud fra en værtsgruppe, der hedder det samme som kunden eller forkortelsen.',
    fields: [['zabbix_enabled', 'Hent problemer fra Zabbix', 'bool', null, '0'], ['zabbix_url', 'Adresse, fx https://zabbix.firma.dk', 'text', 'ZABBIX_URL'], ['zabbix_token', 'API-token', 'secret', 'ZABBIX_TOKEN'],
      ['zabbix_min_severity', 'Mindste alvor (0 ikke klassificeret … 3 gennemsnitlig … 5 katastrofe)', 'number', null, '3'], ['zabbix_map', 'Værtsgruppe til kunde, én pr. linje: Gruppe = BHA', 'textarea'],
      ['zabbix_insecure', 'Acceptér selvsigneret certifikat', 'bool', null, '0'], ['zabbix_poll_minutes', 'Hent hvert (minutter)', 'number', null, '2']] },
  orion: { name: 'SolarWinds Orion', help: 'Aktive alarmer i Orion bliver til alarmer og incidents på den rigtige kunde via SWIS REST API (port 17774). Kunden findes ud fra en custom property på noden med kundens forkortelse eller navn, ud fra listen herunder eller ud fra nodens navn.',
    fields: [['orion_enabled', 'Hent alarmer fra Orion', 'bool', null, '0'], ['orion_url', 'Server, fx https://orion.firma.local:17774', 'text', 'ORION_URL'], ['orion_user', 'Brugernavn', 'text', 'ORION_USER'], ['orion_pass', 'Adgangskode', 'secret', 'ORION_PASS'],
      ['orion_property', 'Custom property med kunden', 'text', null, 'Customer'], ['orion_severities', 'Alvor, der hentes (0 info, 1 advarsel, 2 kritisk, 3 alvorlig, 4 notits)', 'text', null, '1,2,3'],
      ['orion_map', 'Værdi eller node til kunde, én pr. linje: Bager Hansen = BHA', 'textarea'], ['orion_insecure', 'Acceptér selvsigneret certifikat', 'bool', null, '1'], ['orion_poll_minutes', 'Hent hvert (minutter)', 'number', null, '2']] },
  netbox: { name: 'NetBox', help: 'Tovejs-synkronisering med NetBox 4.0 eller nyere. Hver kunde bliver en tenant med et site og en VRF, og kundens enheder og IP-scopes oprettes under den. Ophørte kunder sættes som retired, decommissioning og deprecated; portalen sletter aldrig noget i NetBox. Enheder og prefixes, du selv opretter i NetBox på kundens tenant med tagget herunder, hentes ind i portalen. Opret et API-token i NetBox under dit brugernavn → API Tokens, med skriveadgang (ikke slet) til tenancy, dcim, ipam og extras.',
    fields: [['netbox_enabled', 'Synkronisering slået til', 'bool', null, '0'], ['netbox_url', 'Adresse, fx https://netbox.firma.dk', 'text', 'NETBOX_URL'], ['netbox_token', 'API-token', 'secret', 'NETBOX_TOKEN'],
      ['netbox_tag', 'Tag, der styrer synkroniseringen', 'text', null, 'msp-portal'], ['netbox_import', 'Hent taggede enheder og prefixes fra NetBox ind i portalen', 'bool', null, '1'],
      ['netbox_vrf', 'Én VRF pr. kunde (anbefalet, så ens IP-net hos flere kunder ikke støder sammen)', 'bool', null, '1'], ['netbox_contacts', 'Opret kundens kontaktperson som kontakt i NetBox', 'bool', null, '1'],
      ['netbox_insecure', 'Acceptér selvsigneret certifikat', 'bool', null, '0'], ['netbox_minutes', 'Synkronisér hvert (minutter)', 'number', null, '15']] },
  notify: { name: 'Notifikationer (SMS og push)', help: 'Besked på SMS eller push, når der kommer en kritisk incident, som standard kun uden for kontortid (aften, weekend og helligdage). SMS går til dem, der har vagt lige nu (telefonnummeret på brugeren), og til de faste numre. SMS sendes via GatewayAPI (token fra gatewayapi.com) eller en SMS-udbyders adresse med {to} og {msg}. Push sendes via ntfy (appen ntfy på telefonen, abonnér på emnet) eller Pushover. Hver sag giver besked én gang og evt. én påmindelse, hvis ingen har taget den.',
    fields: [['notify_enabled', 'Notifikationer slået til', 'bool', null, '0'], ['notify_when', 'Hvornår', 'select', null, 'off_hours', [['off_hours', 'Kun uden for kontortid'], ['always', 'Altid']]],
      ['notify_priority', 'Prioritet', 'select', null, 'critical', [['critical', 'Kun kritiske incidents'], ['high', 'Kritiske og høje incidents']]],
      ['notify_hours', 'Kontortid, fx 08:00-16:00', 'text', null, '08:00-16:00'], ['notify_days', 'Kontordage (1 = mandag … 7 = søndag)', 'text', null, '1,2,3,4,5'],
      ['notify_oncall', 'Send SMS til den, der har vagt', 'bool', null, '1'], ['notify_phones', 'Faste telefonnumre (kommasepareret)', 'text', null],
      ['notify_repeat_minutes', 'Påmind efter (minutter, 0 = aldrig), hvis ingen har taget sagen', 'number', null, '15'],
      ['notify_sms_provider', 'SMS', 'select', null, 'none', [['none', 'Ingen SMS'], ['gatewayapi', 'GatewayAPI'], ['url', 'Egen SMS-adresse (GET)']]],
      ['gatewayapi_token', 'GatewayAPI: API-token', 'secret', 'GATEWAYAPI_TOKEN'], ['notify_sms_sender', 'GatewayAPI: afsendernavn (højst 11 tegn)', 'text', null, 'MSP'],
      ['notify_sms_url', 'Egen SMS-adresse, fx https://sms.udbyder.dk/send?to={to}&text={msg}&key=…', 'secret', null],
      ['ntfy_url', 'ntfy: adresse med emne, fx https://ntfy.sh/mit-hemmelige-emne', 'secret', null], ['ntfy_token', 'ntfy: adgangstoken (valgfri)', 'secret', null],
      ['pushover_token', 'Pushover: app-token', 'secret', null], ['pushover_user', 'Pushover: bruger- eller gruppenøgle', 'secret', null]] },
  hook: { name: 'Alarmer via webhook', help: 'Discord, Teams, Slack eller ntfy. Der sendes en besked, når en enhed går offline.',
    fields: [['alert_webhook_url', 'Webhook-adresse', 'secret', 'ALERT_WEBHOOK_URL']] },
};

// AD/LDAP styres fra siden Roller og AD (kræver rettigheden "roles"), så den står ikke under Integrationer
const LDAP = { name: 'Active Directory / LDAP', help: 'Medarbejdere logger ind med deres AD-bruger. Adgang gives ud fra AD-grupper, som du kobler til roller herunder. Lokale brugere (fx din egen administrator) logger fortsat ind med deres portal-adgangskode, også hvis AD er nede. Kunder logger altid ind lokalt.',
  fields: [['ldap_enabled', 'Log ind med AD slået til', 'bool', null, '0'],
    ['ldap_url', 'Server (ldaps://dc01.firma.local:636 eller ldap://...:389)', 'text', 'LDAP_URL'],
    ['ldap_bind_dn', 'Servicekonto (DN eller bruger@domæne)', 'text', 'LDAP_BIND_DN'], ['ldap_bind_pw', 'Servicekontoens adgangskode', 'secret', 'LDAP_BIND_PW'],
    ['ldap_base_dn', 'Søg brugere under (base DN), fx DC=firma,DC=local', 'text', 'LDAP_BASE_DN'],
    ['ldap_user_filter', 'Brugerfilter ({u} er det indtastede brugernavn)', 'text', 'LDAP_USER_FILTER', '(&(objectClass=user)(|(sAMAccountName={u})(userPrincipalName={u})(mail={u})))'],
    ['ldap_nested', 'Medtag indlejrede grupper (Active Directory)', 'bool', null, '1'],
    ['ldap_create_users', 'Opret medarbejderen automatisk ved første login', 'bool', null, '1'],
    ['ldap_tls_insecure', 'Acceptér selvsigneret certifikat (kun til test)', 'bool', null, '0']] };

const FIELDS = Object.fromEntries([...Object.values(INTEG), LDAP].flatMap((g) => g.fields.map((f) => [f[0], { label: f[1], type: f[2], env: f[3], def: f[4] }])));

function raw(key) { return db.prepare('SELECT value FROM settings WHERE key=?').get('integ.' + key)?.value; }
// Værdi: database → miljøvariabel → standard
function cfg(key) {
  const f = FIELDS[key] || {};
  const v = raw(key);
  if (v !== undefined && v !== null && v !== '') return v;
  if (f.env && process.env[f.env]) return process.env[f.env];
  return f.def ?? '';
}
function source(key) {
  const v = raw(key);
  if (v !== undefined && v !== null && v !== '') return 'portal';
  const f = FIELDS[key] || {};
  if (f.env && process.env[f.env]) return 'ha';
  return '';
}
function set(key, value) {
  if (value === null || value === undefined || value === '') db.prepare('DELETE FROM settings WHERE key=?').run('integ.' + key);
  else db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('integ.' + key, String(value));
}
const mask = (v) => (v ? '•••• ' + String(v).slice(-4) : '');

module.exports = { LDAP, INTEG, FIELDS, cfg, source, set, mask };
