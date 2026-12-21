# Home Assistant add-ons: MSP-portal

Repoet er offentligt. Skriv aldrig personlige oplysninger (navne, mails), nøgler eller testdata i koden, commits eller dokumentationen.

## Arbejdsgang
- Arbejd direkte på `main`. Commit og push, når en opgave er testet. Er push til `main` blokeret, så push til en `claude/`-gren og lav en PR.
- Al tekst i portalen, i CHANGELOG og i svar til brugeren er på dansk. Bevar designet (blå knapper, mørk sidebar); tilføj funktioner uden at lave stilen om.
- Hver udgivelse: hæv versionen i `msp-portal/config.yaml` og `LABEL io.hass.version` i `msp-portal/Dockerfile`, og skriv et punkt øverst i `msp-portal/CHANGELOG.md`. Brugervejledning til integrationer står i `msp-portal/DOCS.md`.
- Nye tekster i brugerfladen skal have en linje i `msp-portal/app/src/i18n/en.txt` (`dansk => english`, `{0}` for variable dele). HTML oversættes på vej ud, men tekst inde i `<script>` gør ikke: læg den i skjulte elementer (se `views/monitor.ejs`, `data-l`).

## Opbygning (`msp-portal/app`)
- Node 22, Express 5, EJS, better-sqlite3. I HA starter `ha-start.js`: den lægger HA-indstillingerne (`/data/options.json`) i miljøvariabler og starter `src/server.js`. Data i `DATA_DIR` (i HA `/data`, port 8742). `app/data/` er gitignored.
- Dockerfile kopierer kun `src`, `views`, `public` og `probe`. En ny mappe skal også tilføjes dér.
- `src/*.js` er moduler med egne tabeller (oprettes/migreres ved `require` med `PRAGMA table_info` + `ALTER TABLE`). Et modul skal være indlæst, før dets kolonner bruges. Hver fil starter med en kommentar om, hvad den dækker.
- `src/routes/*.js` er routere; `views/*.ejs` og `views/partials/`. Fælles locals sættes i `server.js` (fx `CASES`, `ATT`, `can()`, `may()`, `fmtDate` og alt fra `lib.js`).
- Indstillinger: `settings`-tabellen via `getSettings()/setSetting()` (`db.js`). Integrationer: `src/config.js` (`INTEG`; felterne vises automatisk under Indstillinger → Integrationer). `cfg(key)` læser database (nøglen `integ.<key>` i `settings`) → miljøvariabel → standard, så en værdi gemt i portalen vinder over HA-konfigurationen.
- Siden Indstillinger (`views/settings.ejs`): emner i `TOPICS`, hvert kort er en `.card` med eget `id` og egen formular. Kvitteringer sendes til `/settings#<kortets id>`, så åbner JS det rette emne; formularer til `POST /settings` har et skjult `back` med id'et. Søgningen læser kortenes tekst; ekstra søgeord i `data-k`. Noget, der hører til et andet område, lægges dér og får et link i `ELSE`. Helligdage og fridage: `/daysoff` i `routes/hr.js` (HR, ledelse eller `settings`).
- CSRF: globalt i `server.js`; `_csrf` i body, header `x-csrf-token`, eller `?_csrf=` i adressen ved multipart. Probe-API'et har ingen session og ingen CSRF (nøgle pr. probe).
- Roller: en rolle er områder (`director`, `support`, `sales`, `hr`) plus rettigheder (`settings`, `billing`, `payroll`, `roles`, `website` m.fl., se `PERMS` i `src/rbac.js`). Brug `requireRole(...)`, `requirePerm(...)`, `is(user, ...)` og `may(user, perm)` fra `src/auth.js`.
- Sager: `src/cases.js` (typer incident/change/project/problem, `K.ref(t)` for sagsnummer, `parseRef`), `src/routes/tickets.js` (`createTicket`). Alarmer → sager i `src/alarms.js`; enheder bag en nedlagt switch samles via "Forbundet via" i `src/topology.js`. Mail-svar lægges i sagen via `src/mail.js` (IMAP). PME (planlagt vedligehold): tabellen `maintenance` (`device_ids` som `,1,2,` eller NULL = alt udstyr) via `K.saveMaintenance` (opret og ret; regner oppetid om), formular `views/partials/pmeform.ejs` (med `m` rettes et vindue).
- Topologi (fanen `topo` på kunden): `topology.graph(c)` giver knuder fra `parentOf()` (manuel > auto; `parent_src='netbox'` når auto kommer fra NetBox-kabler, som UniFi-synk overskriver). Layout, zoom, søgning, sammenfoldning og SVG-eksport sker i JS i `views/partials/topo.ejs`; CSS-regler, der starter med `#topo-svg`, kommer med i SVG-filen. PDF og Visio (`src/topoexport.js`, egen lille ZIP-skriver) får kun placeringer fra browseren og læser resten fra databasen. Kassestørrelsen (176×56) står begge steder. Manuel placering ligger i settings `topolayout.<kunde-id>`.
- Fakturering: `src/billing.js` (`generate(period)` laver én kladde pr. kunde; Dinero-API og CSV) og `src/subscriptions.js` (faste abonnementer; antal fra enheder/checks/brugere, dubletter undgås via `invoice_lines.subscription_id` + periode) og `src/hourcards.js` (klippekort; forbrug i `hour_card_use` med `invoice_id`, så en slettet kladde frigiver det med `release()`). Status: `draft` → `approved` (låst) → `exported` → `paid`. Kun `approved` sendes til Dinero; betalingsstatus hentes i `billing.tick()`.
- Økonomisk overblik: `src/economy.js` (kun læsning; `/today`, `/billing/profit`, `/billing/:id/reminder`). `pending(c)` regner ufaktureret tid ud som `billing.generate`, inkl. træk fra klippekort; ændres den ene, skal den anden følge med. `invoice_lines.material_id`/`hour_card_id`/`subscription_id`/`renewal_id` siger, hvor linjen kommer fra, og bruges af `profit()`. `cost_rate` i settings; udled aldrig kostprisen af lønninger. Rykkere i `invoice_reminders`, sendes kun ved klik.
- Tilbud: `src/quotes.js` (linjetyper `kind` once/hours/sub/card, `accept()`/`reject()`, `bill()` laver materialer, abonnementer og klippekort og sætter `quote_lines.billed`, så intet faktureres to gange; `billed='package'` = driften via kundens pakke). Ruter i `src/routes/sales.js`, kundens godkendelse i `src/routes/portal.js` (`/portal/quotes/:id`). Ordre fra et allerede faktureret tilbud får `pay='tilbud'`, så levering ikke laver materialer igen. `materials.unit` (tom = stk.). Prisliste: `src/services.js` (`/services`); `addLine` med `service_id` udfylder fra ydelsen, og `quote_lines.basis`/`device_type` går videre til abonnementet.
- Adgangskoder (fanen `vault` på kunden, rettighed `vault`, slås til med settings `vault_enabled='1'` → `V.enabled()`): `src/vault.js` krypterer kode og noter (AES-256-GCM, AAD `c<kunde>:<felt>`) med en datanøgle, der kun findes i hukommelsen; den ligger i settings `vault.wrapped`, låst med hovedadgangskoden (scrypt). Efter genstart er boksen låst (eller låses op fra `VAULT_KEY_FILE`). Koder sendes aldrig i HTML, kun som JSON fra `/vault/:id/reveal` efter `V.confirmed(req)`, og logges som `vault.*`. Alle `/vault`-adresser og fanen kræver en IP fra `vault.allowed_ips` (standard `V.PRIVATE`; `req.ip` via `trust proxy`). Ny tekst, der gemmes fra brugere eller mails i sager, skal gennem `V.scrub(kundeId, tekst)`.
- Pakker: `src/packages.js` (tabellen `packages`, rettes på `/services` med rettigheden `settings`). Nøglerne `drift`/`tm`/`pilot`/`pk-N` gemmes på kunder og tilbud og ændres aldrig. Tjek afregningen med `PKG.billing(key)` (monthly/usage/free), aldrig nøglen, og brug `PKG.options(valgt)` i vælgere og `PKG.css(key)` til mærkater. `PKG` og `PACKAGES` (navne) er i alle views. `price_*` og `sla_<pakke>_*` i settings bruges kun til første migrering.
- Lukkekoder: `src/closecodes.js` (tabellen `close_codes`; sagen gemmer teksten, og omdøbning retter også sagerne). Firmaoplysninger: `src/company.js` (`company_*` i settings; `COMPANY` i views, `partials/sender.ejs` på dokumenter).
- SLA: `src/sla.js` (frister via `dues(c, prioritet)`, kundens egen aftale `customers.sla_response/sla_resolve`, `state()`/`detail()`; `lib.slaState` kalder den). Advarsler fra `tick()`; `tickets.sla_notified` er bits, så hver frist meldes én gang. Siden `/sla` i `routes/tickets.js`.
- Månedsrapport: `src/report.js` (`data()` bruges af både `views/report.ejs` og PDF'en). `customers.report_mail`: 0 fra, 1 den 1. i måneden, 2 sammen med fakturaen (`sendWithInvoice` kaldes fra `routes/billing.js`, når en faktura bliver sendt; `invoices.report_sent_at`).
- Overvågning: `src/monitors.js` kører checks hvert 10. sekund. `src/checks.js` bruges også af proben (`probe/probe.js`) hos kunden og må kun bruge Node selv og `net-snmp`.
- Baggrundsjob kører fra `tick()` i `server.js` hvert minut; UniFi/Omada-synk efter `sync_interval_minutes`.
- Udløb: `src/renewals.js` (dagligt kl. 7: auto-dato for domæner via RDAP og certifikater via TLS, mail, sag ved udløb når `renew_ticket=1`; `renewal_notices` med trinnet `ticket` hindrer dubletter, `renew()` nulstiller). `upcoming()` samler licenser, produkter og `devices.warranty_end`.
- Gentagende opgaver: `src/recurring.js` (`recurring_tasks`, `customer_id` NULL = alle aktive kunder; sager får `recurring_id` og `source='recurring'`). Notifikationer: `src/notify.js` (INTEG `notify`, kører hvert 15. sekund; `tickets.notified_at`/`notify_state`). Mocks: `GATEWAYAPI_URL`, `PUSHOVER_URL`, `RDAP_URL`; ntfy-adressen er selv et felt.

- Moms: brug `vatExempt()`, `vatRate()` og `exVat()` fra `lib.js` (også i views) i stedet for `settings.vat_rate` og faste tekster med "ekskl. moms".
- Faldgrube: skjult felt `value="0"` + afkrydsning `value="1"` med samme navn giver en liste i `req.body`; tag den sidste værdi (se `on()` i `src/services.js`).

## Regler, der skal holdes
- Lønbeløb ses kun af medarbejderen selv og brugere med rettigheden `payroll`; ledere ser timer. "Min kalender" ses kun af medarbejderen og nærmeste leder.
- Kunder må kun se egne data; interne noter, lukkekoder, problemsager og interne vidensbase-artikler er skjult for kunder.
- Integrationsnøgler gemmes i SQLite under `/data`, aldrig i repoet.

## Test lokalt
```
cd msp-portal/app
rm -rf /tmp/mp && mkdir -p /tmp/mp/data
DATA_DIR=/tmp/mp/data PORT=8746 ADMIN_EMAIL=admin@example.test ADMIN_PASSWORD=testpassword123 MTR_INTERVAL_MINUTES=0 node src/server.js
```
- Demo-data oprettes ved første start (ikke med `SEED_DEMO=false`). Demo-brugere har adgangskoden `demo123`: `saelger@demo.dk`, `support@demo.dk`, `sara@demo.dk`, `hr@demo.dk`; kunde-logins `lars@bagerhansen.dk` og `mette@tand-oe.dk`. Uden UniFi-nøgle kører UniFi med mock-data.
- HTTP-test med login: `tools/session.js` (`mk()` giver `login`, `post`, `upload`, `text`). Databasen læses med `require('better-sqlite3')('/tmp/mp/data/portal.db')` (der er ingen sqlite3-CLI).
- Eksterne API'er testes mod små mock-servere; adresser peges om med miljøvariabler (`UNIFI_API_BASE`, `DINERO_API_URL`, `DINERO_AUTH_URL`, `GRAPH_URL`, `MS_LOGIN_URL`, `GOOGLE_TOKEN_URL`, `GOOGLE_CAL_URL`).
- Til små tekst- og UI-rettelser rækker et hurtigt tjek af den berørte side; større funktioner testes med adgang (rigtig/forkert rolle, anden kunde).
