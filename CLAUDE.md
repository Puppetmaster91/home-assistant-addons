# Home Assistant add-ons: MSP-portal

Repoet er offentligt. Skriv aldrig personlige oplysninger (navne, mails), nøgler eller testdata i koden, commits eller dokumentationen.

## Arbejdsgang
- Arbejd direkte på `main`. Commit og push, når en opgave er testet.
- Al tekst i portalen, i CHANGELOG og i svar til brugeren er på dansk. Bevar det nuværende design (blå knapper, mørk sidebar); tilføj funktioner uden at lave stilen om.
- Hver udgivelse: hæv versionen i `msp-portal/config.yaml` og `LABEL io.hass.version` i `msp-portal/Dockerfile`, og skriv et punkt øverst i `msp-portal/CHANGELOG.md`. Brugervejledning til integrationer står i `msp-portal/DOCS.md`.
- Nye tekster i brugerfladen skal have en linje i `msp-portal/app/src/i18n/en.txt` (`dansk => english`, `{0}` for variable dele). Tekst inde i `<script>` oversættes ikke: læg den i skjulte elementer (se `views/monitor.ejs`, `data-l`).

## Opbygning (`msp-portal/app`)
- Node 22, Express 5, EJS, better-sqlite3. Start: `src/server.js`. Data i `DATA_DIR` (i HA: `/data`). `app/data/` er gitignored.
- `src/*.js` er moduler med egne tabeller (oprettes/migreres ved `require`, med `PRAGMA table_info` + `ALTER TABLE`). Et modul skal være indlæst, før dets kolonner bruges.
- `src/routes/*.js` er routere; `views/*.ejs` og `views/partials/`. Fælles locals sættes i `server.js` (fx `CASES`, `ATT`, `can()`, `may()`, `fmtDate`).
- Indstillinger: `settings`-tabellen via `getSettings()/setSetting()` (db.js). Integrationer: `src/config.js` (`INTEG`, felter vises automatisk under Indstillinger → Integrationer, `cfg(key)`).
- CSRF: globalt i `server.js`; `_csrf` i body, eller `?_csrf=` i adressen ved multipart (`enctype="multipart/form-data"`).
- Roller og rettigheder: `requireRole(...)`, `requirePerm('settings'|'payroll'|...)`, `is(user, 'director')` i `src/auth.js`/`src/rbac.js`.
- Sager: `src/cases.js` (typer incident/change/project/problem, `K.ref(t)` for sagsnummer, `parseRef`), `src/routes/tickets.js` (`createTicket`), alarmer → sager i `src/alarms.js`.
- Baggrundsjob kører fra `tick()` i `server.js` hvert minut.

## Regler, der skal holdes
- Lønbeløb ses kun af medarbejderen selv og brugere med rettigheden "payroll"; ledere ser timer. "Min kalender" ses kun af medarbejderen og nærmeste leder.
- Kunder må kun se egne data; interne noter, problemsager og interne vidensbase-artikler er skjult for kunder.
- Integrationsnøgler gemmes i SQLite under `/data`, aldrig i repoet.

## Test lokalt
```
cd msp-portal/app
rm -rf /tmp/mp && mkdir -p /tmp/mp/data
DATA_DIR=/tmp/mp/data PORT=8746 ADMIN_EMAIL=admin@example.test ADMIN_PASSWORD=testpassword123 MTR_INTERVAL_MINUTES=0 node src/server.js
```
- Demo-data oprettes ved første start. Demo-brugere har adgangskoden `demo123`: `saelger@demo.dk`, `support@demo.dk`, `sara@demo.dk`, `hr@demo.dk`; kunde-logins `lars@bagerhansen.dk` og `mette@tand-oe.dk`.
- HTTP-test med login: `tools/session.js` (`mk()`, `login`, `post`, `upload`, `text`). Databasen kan læses direkte med `require('better-sqlite3')('/tmp/mp/data/portal.db')` (der er ingen sqlite3-CLI).
- Eksterne API'er testes mod små mock-servere; adresser kan peges om med miljøvariabler (fx `UNIFI_API_BASE`, `DINERO_API_URL`, `GRAPH_URL`, `MS_LOGIN_URL`, `GOOGLE_TOKEN_URL`, `GOOGLE_CAL_URL`).
- Til små tekst- og UI-rettelser rækker et hurtigt tjek af den berørte side; større funktioner testes med adgang (rigtig/forkert rolle, anden kunde).
