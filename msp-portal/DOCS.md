# MSP-portal

## Installation
1. Udfyld **Direktør-login** og **Direktør-adgangskode** under Konfiguration, og start appen.
2. Portalen kører på port **8742** på din Home Assistant-maskine.
3. Opret en Proxy Host i Nginx Proxy Manager:
   - Forward hostname/IP: Home Assistants IP-adresse
   - Forward port: `8742`
   - Scheme: `http`
   - SSL: Let's Encrypt, Force SSL
4. Log ind på dit domæne, slå 2FA til, og skift adgangskoden.

Du kan både logge ind via dit domæne (HTTPS) og direkte på `http://<ip>:8742`. Portalen bruger automatisk sikre cookies, når forbindelsen er HTTPS.

## Data og backup
Database, uploads og session-nøgle ligger i appens `/data`. Den kommer med i Home Assistants egne backups.
Backup er sat til "cold", så appen stoppes kortvarigt under backup. Det sikrer, at databasen ikke kopieres midt i en skrivning.

Portalen tager også sin egen backup hver nat (Indstillinger → Sikkerhed og backup):
- **Kopi et andet sted:** Udfyld "Kopiér også til mappe", fx `/share/msp-portal-backup`, så der også er en kopi uden for appens egne data.
- **Advarsel:** Er den nyeste backup ældre end grænsen (standard 36 timer), eller fejler noget, vises det øverst i portalen, og der sendes mail og webhook. Tjekket gælder portalens egne backups, ikke Home Assistants.
- **Test gendannelse:** Knappen ud for hver backup prøver den i en midlertidig mappe uden at røre de rigtige data. Den nyeste testes også automatisk én gang om ugen. Testen bruger kortvarigt plads svarende til databasens størrelse.

## To-faktor
Vælg under Indstillinger → Sikkerhed og backup, om to-faktor er frivillig, et krav for medarbejdere eller et krav for alle brugere, også kundelogins. Brugere uden to-faktor sendes til deres profil, til det er slået til. Sig det til kunderne, før du slår kravet til for dem. Har en bruger mistet sin telefon, så nulstil to-faktor på brugeren. Hav mindst to administratorer, så en af jer altid kan hjælpe den anden ind.

## Aktivitetslog
Under Admin → Aktivitetslog ses, hvem der har gjort hvad (kræver rettigheden Aktivitetslog). Filtrér på bruger, kunde, område og datoer, og hent resultatet som CSV.

## Adgangskoder pr. kunde (boksen)
Funktionen slås til under Indstillinger → Sikkerhed og backup (fra som standard). Fanen Adgangskoder på kunden ses kun af brugere med rettigheden "Adgangskoder" (som standard kun Administrator; kan gives til andre roller under Roller).
- Første gang oprettes boksen med en hovedadgangskode på mindst 12 tegn. Den gemmes ikke i portalen. Gem den fx i jeres egen adgangskodeadministrator. Glemmes den, kan koderne ikke læses.
- Kode og noter krypteres med AES-256-GCM med en tilfældig nøgle, som er låst med hovedadgangskoden (scrypt). Titel, brugernavn og adresse er ikke krypteret, så de kan vises i listen.
- Efter genstart eller opdatering er boksen låst. En med rettigheden låser op med hovedadgangskoden. "Lås boksen" låser den igen for alle.
- Valgfrit: sæt "Fil med boksens hovedadgangskode" i appens konfiguration til en fil uden for `/data`, fx `/share/msp-vault.key`, så boksen låses op automatisk. Bemærk, at en fuld Home Assistant-backup også indeholder `/share`. Vil I have nøgle og data adskilt i backups, så lås op manuelt.
- Vis og Kopiér kræver bekræftelse med egen adgangskode (og to-faktor-kode, hvis den er slået til). Bekræftelsen gælder i 5 minutter. Alle visninger, kopieringer og ændringer logges.
- Boksen kan kun bruges fra godkendte netværk. Standard er interne net (10.x, 172.16–31.x, 192.168.x, 100.64.x/CGNAT, lokale IPv6). Ret listen under Godkendte netværk nederst på fanen. Står portalen bag Nginx Proxy Manager eller en Cloudflare-tunnel, bruges brugerens rigtige adresse fra proxyen (X-Forwarded-For). Portalens egen port (8742) må ikke kunne nås direkte fra internettet.
- Skrives en af kundens koder i en sag eller et mailsvar, erstattes den med ●●●●●●. Det virker kun, mens boksen er låst op.

## Ændring af port
Under **Netværk** i appen kan du skifte værtsporten. Husk at rette den i Nginx Proxy Manager også.

## Lukkekoder på sager
Når en sag lukkes (Løst, Gennemført, Afsluttet osv.), skal der vælges en lukkekode og skrives en lukketekst. Lukketeksten er synlig for kunden som "Løsning" og kommer med i mailen; på problemsager er den intern. Koderne rettes under Indstillinger → Sager og SLA → Lukkekoder: tilføj, ret, skjul eller slet én ad gangen pr. sagstype. En kode, der er brugt på sager, kan kun skjules, og omdøber du den, følger sagerne med.

## Svarbibliotek
Under Svarbibliotek ligger faste svar og løsningstekster i fanerne Global, Incident, Change, Projekt og Problem. Support og ledelse kan se og bruge dem; at oprette, rette og slette kræver rettigheden Svarbibliotek (Roller og AD), som administratorer har. På en sag vælges de over svarfeltet og over lukketeksten; teksten sættes ind og kan rettes, før den sendes. Globale tekster vises på alle sagstyper, de andre kun på deres egen. En løsningstekst på en sagstype kan have en lukkekode, som udfyldes samtidig. Skriv fx `{fornavn}`, `{sagsnr}` eller `{din_sagstype}` ("dit incident", "din change") i teksten, så udfyldes det på sagen; `{Din_sagstype}` giver stort begyndelsesbogstav, og hele listen står på siden. "Gem som skabelon" ved et svar på en sag laver en ny skabelon ud fra det. Fjern kundens oplysninger, før du gemmer.

## Kundeportalen
Kunden kan selv oprette, følge og svare på sager under **Sager** og åbne en løst incident igen ved at skrive på den. Under **Aftaler og økonomi** ligger klippekort med forbrug, tilbud, fakturaer (når de er sendt) og månedsrapporter. Alle logins hos kunden kan se siden.

Er e-mail slået til, får kunden mail ved svar og ved ændringer af status, prioritet, tidspunkt og planlagt vedligehold på sagen. Mailen går til den, der oprettede sagen, og til kundens kontakt-e-mail. Hvert login kan under Min profil vælge alle firmaets sager, kun egne eller ingen. Anmodninger om godkendelse af en change sendes altid. Interne noter giver aldrig mail.

## Overvågning og prober

Under hver kunde, på fanen **Overvågning**, opretter du checks: ping, TCP-port, HTTP(S) og API (statuskode, tekst, regex-webscrape, JSON-sti og SSL-certifikat), DNS og SNMP v1, v2c og v3 (get, walk og procent af to OID'er). Der er skabeloner til printere, UPS'er, Synology, QNAP, switche og hjemmesider, så de fleste checks virker uden opsætning.

Checks mod offentlige adresser kan køre fra portalen. Til udstyr på kundens lokale net opretter du en **probe**. Portalen viser en Docker-kommando, som du kører på en maskine hos kunden (fx en Raspberry Pi med Docker, en NAS eller en server):

```
docker run -d --name msp-probe --restart unless-stopped --network host \
  -e PORTAL=https://portal.dit-domæne.dk -e TOKEN=<nøglen fra portalen> \
  node:22-alpine sh -c 'wget -qO /tmp/i.sh "$PORTAL/probe/install.sh" && sh /tmp/i.sh'
```

- Proben laver kun udgående HTTPS-forbindelser til portalen. Portalen skal derfor kunne nås udefra på adressen under Indstillinger → Firma → Portalens offentlige adresse, og stierne `/api/probe/` og `/probe/` skal være åbne i din reverse proxy.
- Proben henter den nyeste version fra portalen, hver gang den starter.
- **Overlappende IP-net:** hvert check hører til én kunde og én probe. Proben henter kun sine egne checks og rapporterer på checkets id, så to kunder med samme net (fx 10.1.0.0/24) blandes aldrig sammen.
- Når et check er kritisk det valgte antal gange i træk, kommer der en alarm og en incident. Udstyr i planlagt vedligehold (PME) giver ingen alarm. Svarer en probe ikke i 5 minutter, kommer der også en alarm.

## Udløb, gentagende opgaver og notifikationer
- **Automatisk udløbsdato**: opret et domæne eller SSL-certifikat under kunden → Garanti og licenser, skriv domænet eller værten i Reference (fx `firma.dk` eller `www.firma.dk:8443`), og sæt flueben ved "Hent udløbsdatoen automatisk". Domæner slås op via RDAP (rdap.org sender videre til registret). Har en endelse ingen RDAP, står fejlen ved posten, og datoen skal skrives selv.
- **Sag ved udløb**: Indstillinger → Rapporter og udløb → Udløbsadvarsler → "Opret en sag på kunden". Første gang oprettes sager for alt, der allerede er inden for advarselsgrænsen.
- **Gentagende opgaver**: menuen Sager → Gentagende opgaver. Sagen oprettes det valgte antal dage før forfaldsdatoen (tjekkes hvert 5. minut). Var portalen slukket længe, laves kun én sag, og datoen springer frem.
- **Notifikationer**: Indstillinger → Integrationer → Notifikationer. Læg telefonnummer på medarbejderne og en vagtplan (afdeling med vagtordning), eller skriv faste numre. Til push er ntfy nemmest: installér ntfy-appen, abonnér på et langt, hemmeligt emne, og skriv `https://ntfy.sh/<emne>` i feltet. Brug Send testbesked for at prøve. Helligdage følger portalens helligdagskalender.

## Portalen som app på telefonen

1. Åbn portalen på dit domæne med HTTPS. Installation virker ikke på `http://<ip>:8742`.
2. iPhone og iPad: åbn i Safari, tryk Del og derefter Føj til hjemmeskærm. Android: åbn i Chrome, og tryk Installér appen på startsiden eller Føj til startskærm i menuen.
3. Log ind i appen. På iPhone har appen sit eget login, også selv om du er logget ind i Safari.

Bag Nginx Proxy Manager kræver appen ingen ekstra opsætning. Er adgangen begrænset til bestemte netværk (Access List), gælder det også appen: installér og brug den på netværket eller via VPN. Afviser proxyen telefonen, viser appen "Portalen kan ikke nås". Appen gemmer ingen kundedata på telefonen, så registreringer kræver forbindelse.

### Notifikationer i appen
Support og ledelse kan få besked på telefonen om nye sager og alarmer. Tryk Slå til på denne enhed på appens startside eller under Min profil → Notifikationer, og brug Send test. Dér vælges også, hvilke beskeder du vil have, og hvornår.
- På iPhone og iPad kræver det iOS 16.4 eller nyere, og at portalen er lagt på hjemmeskærmen og åbnet derfra.
- På Samsung-telefoner anbefales det at installere appen fra Chrome. Installeret fra Samsung Internet kan spørgsmålet om tilladelse udeblive.
- Beskeden kommer frem uden VPN, men er portalen begrænset til bestemte netværk, skal du på nettet eller VPN for at åbne sagen.
- Portalen skal kunne nå internettet: beskeden sendes krypteret via `fcm.googleapis.com` (Android og Chrome), `web.push.apple.com`, Mozilla eller Microsoft. Der skal ingen konto eller nøgle til.
- SMS, ntfy og Pushover under Integrationer → Notifikationer fungerer som før og er uafhængige af appen.

## Kørsel og overarbejde

Kørsel registreres under Personale → Kørsel eller på appens startside. Nærmeste leder godkender; har medarbejderen ingen leder, er turen godkendt med det samme. Kørsel i egen bil eller på cykel giver godtgørelse, firmabil gør ikke. Satserne står pr. år under Indstillinger → Fakturering og moms → Kørsel og er udfyldt med statens takster for 2026 og 2027. Tilføj det nye år, når Skatterådet har meldt taksterne ud. Bil og motorcykel får høj sats op til 20.000 km pr. kalenderår og derefter lav sats.

Godkendt godtgørelse vises under Lønudbetaling. Udfyld lønarten for Kørselsgodtgørelse, så den kommer med i løneksporten. Årets kørselsregnskab hentes som CSV på siden Kørsel. Du skal selv vurdere, om kørslen er erhvervsmæssig (60-dages-reglen), og om jeres sats er skattefri.

Vælges en kunde, og er "Kørslen faktureres kunden" sat, kommer turen med i næste fakturakørsel, når den er godkendt. Prisen pr. km er den samme for alle kunder og rettes samme sted som satserne.

Overarbejde kan også knyttes til en kunde. Så lægges tiden både som overarbejde til medarbejderen og som tid på kunden. Registrér den derfor ikke igen som kundetid.

## Fakturering og Dinero

Under Fakturering laver du månedens fakturakørsel: vælg perioden, og tryk Lav kladder. Kørslen giver én kladde pr. kunde. Drift-kunder får den faste månedspris én gang pr. måned. Faste abonnementer (se nedenfor) kommer med for perioden. Al registreret, fakturerbar tid (med sagens nummer og titel) og alle materialer, der ikke er faktureret, kommer med, også fra tidligere måneder. Licenser og aftaler med "Faktureres via portalen" kommer med forud for den nye periode i den måned, hvor den nuværende udløber. Laver du kladder igen senere i måneden, lægges det nye på kladden, eller på en ny faktura, hvis den gamle allerede er godkendt.

Egen virksomhed: har du oprettet din egen virksomhed for at overvåge dit eget udstyr, så tryk Rediger på den, og vælg pakken Egen virksomhed. Alt på netværkssiden virker som før, men den faktureres ikke, sendes ikke til Numina, har ingen SLA og tæller ikke med som kunde eller i fortjenesten. Tid på den bliver aldrig fakturerbar. Er den allerede sendt til Numina, så arkivér den dér: portalen sletter ikke noget i Numina.

Klippekort: på kunden under fanen Fakturering kan du sælge et antal timer til en fast pris (engangskøb, evt. med en udløbsdato). Købet kommer med på næste faktura. Derefter trækkes kundens fakturerbare tid fra kortet i fakturakørslen, ældste kort først. Den dækkede tid står på fakturaen med 0 kr. og den resterende saldo, og tid ud over kortet faktureres til den normale timepris. Kunden kan se saldoen i kundeportalen.

Tilbud: under Tilbud laver du et tilbud til en kunde med linjer af fire typer: engangsbeløb, timer (antal timer til tilbuddets timepris; tom timepris betyder kundens), abonnement (pris pr. måned, faktureret månedligt, kvartalsvis eller årligt) og klippekort (antal timer til en timepris). Tryk Send til kunden, så ligger tilbuddet i kundeportalen, og kunden får en mail med link (kræver mail og portalens offentlige adresse under Indstillinger). Kunden godkender med et flueben eller afviser med en kommentar, og sælgeren får besked. Ved godkendelse oprettes abonnementer og klippekort på kunden, og engangsbeløb og timer kommer med på næste fakturakørsel. Skal engangsbeløbet først faktureres ved levering, så vælg det under Oplysninger og tryk Læg engangsbeløb på næste faktura, når det er leveret. Svar pr. telefon eller mail registreres under Registrér svar. Tilbud til nye kunder (uden login) godkendes på den måde, og kunden oprettes automatisk.

UniFi-priser: under Salg → Produkter → UniFi-priser ligger varerne fra UniFi-butikken (eu.store.ui.com, Danmark) med pris ekskl. og inkl. moms, UI Care (5 års udvidet garanti) og lagerstatus. Portalen henter dem én gang i døgnet efter kl. 5, og Hent priser nu henter dem med det samme (første gang tager det nogle minutter). UI Care tjekkes ugentligt pr. vare og altid, når varens pris ændres. Butikken viser priser i euro, så portalen regner om med Eurokurs nederst på siden. Prisen er inkl. butikkens hukommelsestillæg, men uden fragt. Tillægget står på hver vare, og siden Hukommelsestillæg viser, hvilke varer der har det, hvordan det udvikler sig, og hvornår det er forsvundet. Fjern fluebenet Føres på varer, du ikke vil føre; de ligger under Vis → Varer, vi ikke fører. Fanen Nyheder viser op til 20 af butikkens nyeste produkter: dem under What's New på butikkens forside og dem, portalen selv opdager. Et produkt bliver stående, til nyere skubber det ud. Nye varer i butikken har mærket "ny" i 30 dage. Varer, der forsvinder fra butikken, skjules fra listen og tilbud, men beholder deres historik under Vis → Udgåede varer. Tryk på en vare for at se prishistorikken. På et tilbud vælger du varen under Tilføj UniFi-udstyr. Salgsprisen er kostprisen plus Avance på tilbud, medmindre du skriver en anden. UI Care bliver en underlinje, der slettes sammen med varen. Under Kostpris og avance på tilbuddet ser du fortjenesten og kan rette avancen for at give rabat; kunden ser den ikke. Laveste avance for sælgere nederst på UniFi-priser bestemmer, hvor langt ned sælgere selv kan gå. Under grænsen trykker sælgeren Bed om godkendelse på tilbuddet, og ledelsen eller en med rettigheden Godkende tilbud svarer. Først derefter kan tilbuddet sendes. Er virksomheden momsfritaget, regnes kostprisen inkl. moms.

Egne produkter: under Salg → Produkter → Egne produkter opretter du udstyr, der ikke kommer fra UniFi-butikken. Udfyld kostpris, salgspris eller begge dele. Er salgsprisen tom, bruges kostprisen plus avancen fra UniFi-priser. På et tilbud søger feltet Tilføj udstyr i begge lister. Webshoppens varer er en liste for sig.

Tilbud og fakturaer: udseendet vælges under Indstillinger → Firma → Tilbud og fakturaer. Tryk på Se eksempel for at se resultatet, før du gemmer. Betingelserne låses på tilbuddet, når det sendes, så et tilbud, kunden har fået, ikke ændrer sig. Fakturaer, som sendes fra Numina eller Dinero, bruger det design, der er valgt i Numina eller Dinero.

Prisrobot: åbn en vare under UniFi-priser, og udfyld Giv besked ved (kr. ekskl. moms). Når prisen når ned på beløbet, får du en mail på din egen adresse i portalen. Udfylder du også Og igen for hver, kommer der en ny mail, hver gang prisen er faldet mindst så meget siden sidste mail. Priserne tjekkes, når de hentes, altså én gang i døgnet. Kræver, at e-mail er sat op under Indstillinger → Integrationer.

Ydelser (prisliste): under Salg → Ydelser opretter du dine faste ydelser én gang, fx "Klippekort 10 timer" til en fast pris, "Overvågning pr. access point" som abonnement pr. enhed eller "Opsætning af firewall" som engangsbeløb. Vælg ydelserne, når du opretter tilbuddet, eller under Tilføj fra prislisten lige under tilbuddets linjer. Type, tekst, antal og pris udfyldes; antal og tekst kan rettes. Et abonnement pr. enhed, overvåget enhed, check eller bruger står med det forventede antal på tilbuddet og faktureres efter kundens faktiske antal, når tilbuddet er godkendt. Klippekort kan også tilføjes manuelt med en fast pris for hele kortet.

Godkendelse: se kladderne igennem (du kan rette pris og rabat og tilføje linjer, fx kørsel), og tryk Godkend og lås på fakturaen eller Godkend kladder for hele perioden. En godkendt faktura kan ikke rettes eller slettes, og kun godkendte fakturaer sendes til Dinero eller kommer med i CSV-eksporten. En godkendt faktura, der ikke er sendt, kan åbnes igen som kladde. En faktura, der er sendt til Dinero, krediteres i Dinero.

Faste abonnementer: på kunden under fanen Fakturering (kræver rettigheden Fakturering) opretter du faste aftaler med en pris pr. måned. Antallet kan være fast eller hentes automatisk, når kørslen laves: pr. enhed (evt. kun én type, fx access points eller gateways), pr. overvåget enhed, pr. aktivt check eller pr. bruger i kundeportalen. Et minimum sikrer en mindstepris. Abonnementer kan faktureres månedligt, kvartalsvis eller årligt; kvartal og år faktureres forud fra startmåneden. Under Fakturering ses alle aktive abonnementer og den faste månedlige omsætning.

Timepris: når du registrerer tid (på kunden, på sagen eller i ugesedlen), kan du skrive en anden timepris i feltet Timepris. Lader du det stå tomt, bruges kundens timepris. Linjen kommer på fakturaen med den pris, du skrev.

Rabat: åbn en fakturakladde, og tryk Ret pris/rabat på en linje. Her kan du rette stykprisen og give rabat i procent eller i kr. Fakturaens total, CSV-eksporten og Dinero følger med. I Dinero står procentrabat som rabat på linjen, og rabat i kr. som en linje med minus lige under. Når fakturaen er godkendt, kan linjerne ikke længere rettes.

Med Dineros API (kræver et abonnement med API-adgang) sendes de godkendte fakturaer direkte til Dinero:

1. Opret en API-nøgle i Dinero under Indstillinger → Integrationer.
2. Få en Client ID og et client secret til en personlig integration hos Dinero.
3. Udfyld Dinero under Indstillinger → Integrationer i portalen sammen med organisations-ID'et (står i Dineros adresse efter login), og tryk Test forbindelsen.
4. Vælg salgskonto (standard 1000), og om fakturaerne skal bogføres med det samme eller lægges som kladder i Dinero.

Er du momsfritaget (Indstillinger → Fakturering og moms), så vælg en salgskonto uden moms i Dinero, da Dinero beregner moms ud fra kontoen.

Kunden findes i Dinero ud fra CVR, e-mail eller navn og oprettes, hvis den ikke findes. Portalen henter fakturanummer og betalingsstatus fra Dinero hver 6. time (eller med Hent betalingsstatus). Betalte fakturaer markeres som betalt, og forfaldne vises øverst under Fakturering. Uden API-adgang kan de godkendte fakturaer eksporteres som CSV.

Numina i stedet for Dinero (API er med i Numinas gratis plan):

1. Opret en API-nøgle i Numina under Settings → API & apps. Den skal kunne læse og skrive kontakter og fakturaer. Skal portalen også bogføre, skal nøglen kunne bogføre fakturaer.
2. Indsæt nøglen under Indstillinger → Integrationer → Numina i portalen, og tryk Test forbindelsen.
3. Vælg salgskonto, og om fakturaerne skal bogføres med det samme. Test forbindelsen viser dine salgskonti, når nøglen kan læse kontoplanen. De står også i Numina under Indstillinger → Kontoplan. Start med kladder, og se den første igennem i Numina.

Nye fakturaer går derefter til Numina. Fakturaer, der allerede er sendt til Dinero, følger stadig Dinero. Kunden findes i Numina ud fra CVR eller navn og oprettes, hvis den ikke findes. Momsen følger salgskontoen i Numina; er du momsfritaget i portalen, sendes linjerne uden moms. Rabat i kr. findes ikke i Numina, så linjen sendes med prisen efter rabat. En faktura, der er sendt til en testvirksomhed (sandbox), kan ikke sendes igen, så brug en testfaktura.

Send til kunden: på en godkendt faktura trykker du Bogfør og send til kunden. Numina bogfører den og mailer den som PDF til adressen i feltet. Under Fakturering sender Bogfør og send alle periodens godkendte fakturaer på én gang til kundernes mail i Numina. Det kræver, at API-nøglen må bogføre, og virker ikke i en testvirksomhed (sandbox). Bogføring kan ikke fortrydes, så fejl rettes med en kreditnota i Numina. Vil du hellere se fakturaen igennem i Numina først, så tryk Læg i Numina uden at sende.

Rettelser i Numina: retter du en faktura, som portalen har sendt til Numina, hentes linjer og beløb tilbage hver time. En linje, du sletter i Numina, står i portalen som slettet og faktureres ikke igen. Skal den faktureres senere, så registrér den på ny.

Kunder i Numina: portalen styrer kundens navn, CVR, kontaktperson, mail, telefon og adresse, så ret dem i portalen. Ændringen sendes, når du gemmer kunden. Nye kunder oprettes i Numina, når de oprettes i portalen. Kunder, der fandtes i forvejen, kobles automatisk, når CVR eller navn er ens, og ellers oprettes de med knappen Send alle kunder til Numina (eller når de får den første faktura). Adressen sendes som vej, postnr., by og land. Region findes ikke i Numina: uden for Danmark sættes den efter byen, og på danske kunder bliver den i portalen. På udenlandske kunder sendes CVR-feltet som momsnummer. Er kundetypen Privat, sendes der intet CVR. Findes kunden allerede i Numina, udfyldes første gang kun de felter, der er tomme dér. Retter du noget i Numina, bliver det stående, til du ændrer det samme felt i portalen. Rettelser i Numina kommer ikke tilbage til portalen. Portalen sletter og arkiverer aldrig kunder i Numina, og pilotkunder og ophørte kunder sendes ikke. Kan slås fra med Hold kunderne ved lige i Numina.

Fakturaer, der er lavet i Numina: når de er bogført, hentes de ind på kunden i portalen hver time eller med Hent fra Numina nu. Kladder i Numina kommer ikke med. Kender portalen ikke kunden, står fakturaen under Fakturering, til du har valgt en. Derefter kommer kundens næste fakturaer ind af sig selv. Fakturaerne tæller med i ubetalt, forfaldent og statistikken, men kunden ser dem ikke i kundeportalen. Har du registreret tid, materialer eller kørsel i portalen, så lav fakturaen fra portalen: en faktura skrevet i Numina trækker ikke registreringerne fra, så de bliver ellers faktureret igen.

Automatiske kladder: den 1. i måneden kl. 6 laver portalen kladder for den måned, der lige er gået, og sender en mail til brugere med rettigheden Fakturering. Var portalen slukket, laves de, når den er tændt igen. Intet godkendes eller sendes af sig selv. Vælg den nye måned i stedet, hvis faste aftaler skal faktureres forud, eller slå det fra under Indstillinger → Fakturering og moms → Automatiske kladder.

Måneder, der ikke bliver faktureret: er januars kladde ikke godkendt, når februars bliver lavet, flyttes alt fra den med over i februar, også rettede priser, rabatter og egne linjer. Kunden får så én samlet faktura. Det sker både automatisk og med knappen Lav kladder. Godkendte fakturaer og kladder, der ligger i Numina eller Dinero, flyttes ikke.

Udskyd små regninger: tryk Udskyd ved kunden under Ikke-faktureret tid, materialer og kørsel, eller Udskyd til senere faktura på en kladde. Kunden skylder så beløbet, og det kommer med i den næste fakturakørsel, hvor kunden har andet at blive faktureret for, fx ny tid, et abonnement eller den faste aftale. Fakturér nu laver en kladde med det samme. Under Indstillinger → Fakturering og moms kan du sætte et mindste fakturabeløb, så alle regninger under beløbet automatisk venter, til der er mere. Klippekort er trukket fra, før beløbet sammenlignes. Udskudt tid giver en advarsel, når den er over 180 dage gammel.

Glemt tid: Fakturering viser fakturerbar tid, der er over 45 dage gammel, eller som ligger i en tidligere måned, kunden allerede har fået en faktura for. Lav kladder for den aktuelle måned, så kommer tiden med. Beløbene er regnet som i fakturakørslen, så tid på et klippekort koster 0 kr.

Rykkere: en faktura er forfalden, når Dinero siger det, eller når forfaldsdatoen fra Dinero er passeret. Fakturaer, der kun er eksporteret som CSV, har ingen forfaldsdato i portalen og kommer ikke med. Tryk Skriv rykker, ret teksten, og vælg Send på mail, Kopiér teksten eller Notér som sendt. Før en mail sendes, hentes betalingsstatus fra Dinero, og er fakturaen betalt, sendes den ikke. Der lægges ikke gebyr eller renter på.

Gamle fakturaer fra Dinero (virker også med Starter, uden API): åbn Fakturering → Importér gamle fakturaer. I Dinero henter du filen under Regnskab → Posteringer: vælg regnskabsår, tryk Søg i bilag uden at udfylde felterne, og tryk Download (CSV). Hent en fil pr. år. Portalen finder fakturaer og kreditnotaer ud fra omsætningskontiene (1000-1999). Kunden står ikke i Dineros fil, så den vælger du på siden. Fakturaer uden kunde bliver på listen til senere, og den samme fil kan lægges ind igen uden dubletter. Du kan også bruge en liste med kolonnerne Fakturanr., Dato, Kunde og Beløb ekskl. moms (evt. CVR og Betalt). Så foreslås kunden ud fra navnet. Fakturaerne tæller kun i statistikken, og hele beløbet regnes som arbejde, også hvis der var varer med. Fortjenesten vises ikke for år, hvor du ikke har registreret timer i portalen. Valgte du en forkert kunde, så åbn fakturaen, og tryk Fortryd importen. Har du timer i portalen, som allerede er faktureret i Dinero, så slet dem eller fjern Fakturerbar, ellers tæller de to gange.

Én kundes økonomi: fanen Fakturering på kunden samler det skyldige og udskudte beløb, indtægt pr. måned, år for år, fakturaer og faste aftaler. Hver tidsregistrering ses under Tid og materialer. Fanen kræver rettigheden Fakturering, og kunden kan ikke se den.

Fortjeneste pr. kunde (knappen øverst under Fakturering) dækker de seneste 3, 6 eller 12 hele måneder. Indtægten er fakturaer, også kladder, og ufaktureret tid fra perioden. Kvartals- og årsabonnementer fordeles på månederne, og klippekort tæller, når timerne bruges. Varer, licenser og engangsbeløb fra tilbud, der ikke er solgt som timer, står for sig og tæller ikke med. Timerne er al tid registreret på kunden, også den, der ikke er fakturerbar. Udfyld Kostpris pr. time nederst på siden for at se fortjenesten i kroner.

## SLA og svartider

Incidents får en svarfrist og en løsningsfrist ud fra kundens pakke (Salg → Ydelser → Pakker). En kunde kan have sin egen aftale: skriv timerne under Rediger kunde (kun direktøren). Prioriteten ganger fristen; standard er høj = 0,5 og kritisk = 0,25, og faktorerne kan ændres under Indstillinger → Sager og SLA. Ændres aftalen, får kundens åbne incidents nye frister regnet fra oprettelsen.

Når en given del af tiden er gået (standard 75 %), vises sagen som "snart" og der sendes en advarsel til den, sagen er tildelt (ellers til support) på mail og til webhooken under Integrationer. Der sendes også besked, når fristen er overskredet. Hver frist meldes én gang.

Siden SLA (support og ledelse) viser åbne sager tæt på eller over fristen, gennemsnit og median for første svar og løsningstid pr. sagstype, pr. prioritet og pr. kunde, andelen inden for SLA og de overskredne sager i den valgte måned. Første svar er første svar til kunden eller første statusskift.

## Månedsrapport til kunden

Under kunden (knappen Månedsrapport) og i kundeportalen kan rapporten ses og hentes som PDF. Den viser oppetid, hændelser, sager oprettet og lukket i måneden, svar- og løsningstider, brugt tid pr. sag, klippekortenes saldo og kommende fornyelser og udløb.

Under Rediger kunde vælger du, om rapporten sendes automatisk: den 1. i hver måned (kræver også, at Månedsrapporter er slået til under Indstillinger → Rapporter og udløb) eller sammen med månedens faktura. Sammen med fakturaen betyder, at rapporten for fakturaens måned sendes, når fakturaen er sendt til Dinero, eksporteret som CSV med markering eller markeret som sendt. Er fakturaen bogført i Dinero, hentes den som PDF og vedhæftes samme mail. Ellers sendes rapporten alene, og fakturaen sendes fra Dinero som normalt. Rapporten sendes én gang pr. faktura.

## Proton Mail (Proton Bridge)

Proton Mail kan sende direkte med et SMTP-token (smtp.protonmail.ch, port 587, brugernavnet er adressen og adgangskoden er tokenet). Proton har ingen almindelig IMAP-server, så for at portalen kan hente kundernes svar, skal Proton Bridge køre ved siden af. Brug add-on'et Proton Bridge fra dette repository.

1. Installer add-on'et **Proton Bridge** fra samme repository i Home Assistant, start det, tryk Åbn web-UI og skriv `login`. Skriv `info` bagefter for at se bridgens brugernavn og adgangskode. Se add-on'ets egen dokumentation for detaljer.
2. Under Indstillinger → Integrationer → E-mail: IMAP-server = bridge-add-on'ets værtsnavn (står på dets Info-side og i loggen, fx `abcd1234-proton-bridge`), IMAP-port = 143, IMAP-kryptering = STARTTLS, slå "Acceptér selvsigneret certifikat" til, og brug bridgens brugernavn og adgangskode som IMAP-bruger og -adgangskode. Tryk Test forbindelsen.
3. Brug gerne en egen Proton-adresse til support, for portalen markerer de hentede mails som læst.

Kører bridgen et andet sted (Docker eller LXC), så husk, at den kun lytter på 127.0.0.1:1143, og at porten skal sendes videre til netværket.

## Indgående mail: til-adresser

Bruger portalen en postkasse, hvor der også kommer andre mails (fx din egen), så udfyld til-adresserne under Indstillinger → Integrationer → E-mail:

- **Til-adresser til sager**, fx `sager@dit-domæne.dk`: mail fra en kendt kunde bliver en sag. Mail fra en ukendt afsender lægges under Henvendelser.
- **Til-adresser til henvendelser**, fx `tilbud@dit-domæne.dk`: alt lægges under Henvendelser, også fra kendte kunder.

Flere adresser adskilles med komma. Portalen kigger på To, Cc, Delivered-To og X-Original-To, så aliaser og videresendte adresser virker. Svar på en sag lander altid i sagen, uanset adressen. Alle andre mails i postkassen bliver ikke rørt og forbliver ulæste. Er begge felter tomme, behandles alle ulæste mails som før.

Under Henvendelser kan du vælge flere (eller alle, også med Shift-klik) og markere dem som håndteret eller slette dem på én gang.

## Forbundet via: én sag, når en switch går ned
Portalen ved, hvilken enhed hver enhed får forbindelse igennem (feltet "Forbundet via" under Kunder → Netværk og Kameraer). Går en switch ned, laves der kun én incident for switchen, og enhederne bag den, fx en switch og kameraer, listes i sagen i stedet for at få hver sin sag.

- UniFi: hentes automatisk en gang i timen via UniFi Site Managers connector til consolens Network-API (`/network/integration/v1/...`). Det kræver en console med UniFi Network 9 eller nyere og den samme API-nøgle, som bruges til synkroniseringen. Netværksenheder får deres uplink, og kablede klienter (fx Protect-kameraer) findes ud fra deres MAC-adresse. Knappen "Hent forbundet via" på fanen Netværk henter med det samme.
- Manuelt: vælg en enhed under Ret → Forbundet via. Et manuelt valg overskrives ikke af UniFi. "Ingen" betyder, at enheden er øverst (fx gatewayen). Vælg "Automatisk" for at gå tilbage til det, UniFi siger.
- NetBox: kabler mellem kundens enheder på kundens site i NetBox giver "forbundet via" og porte (se NetBox herunder).
- Omada og manuelle enheder sættes manuelt, eller via kabler i NetBox.

## Topologi under kunden
Fanen Topologi på kunden tegner netværket ud fra "Forbundet via": Internet øverst (med kundens WAN-IP), så gateway eller firewall og alt bag dem. Enheder uden forbindelse står for sig under "Ikke forbundet". Farven i kanten viser status: grøn online, rød offline, gul i PME og grå for manuelle og NetBox-enheder, der ikke overvåges.

- Træk i baggrunden for at flytte rundt, og scroll eller brug + og − for at zoome. Tilpas viser hele tegningen, og Fuld skærm giver mere plads.
- Hold musen over en enhed for at se dens oplysninger og stien op til Internet. Klik for at se detaljerne i et panel, hvor support og ledere kan rette "Forbundet via" og skrive port eller forbindelse (fx "port 24 ↔ uplink"). Porten står på linjen i tegningen.
- Knappen under en enhed folder alt bag den sammen eller ud. Hvad der er foldet sammen, huskes i browseren. Søgefeltet finder enheder på navn, IP, MAC, model og serienummer, folder dem ud og centrerer på dem. Enter går til næste træf.
- Support og ledere kan trække en enhed (og alt under den) et andet sted hen og trykke Gem placering. Nulstil placering lægger tegningen automatisk igen.
- Eksportér som SVG, PDF eller Visio (.vsdx). Eksporten viser det, der er foldet ud. I Visio er enhederne figurer med IP, MAC, model og serienummer som figurdata, og linjerne sidder fast på figurerne, så de følger med, når du flytter dem.

## Nye UniFi-fabrics

Ubiquiti har intet API, der viser fabrics eller siger til, når en ny fabric kommer til. Portalen bruger derfor en omvej: Nøglen fra UniFi Independent kan se alle consoles, også dem i en fabric, men får "ingen adgang" (HTTP 401/403), når den prøver at hente data fra en console i en fabric. Efter hver synkronisering spørger portalen de consoles, ingen nøgle har data fra (højst hver 6. time pr. console). Svarer en med "ingen adgang", får du besked via webhook og mail, og den vises under UniFi-sites. Opret en API-nøgle i fabricen og læg den på kunden, så forsvinder advarslen. Det virker kun, hvis den fælles nøgle er oprettet under UniFi Independent.

## TP-Link Omada

1. Opret en Open API-klient i Omada-controlleren under Settings → Platform Integration → Open API (Client mode, med adgang til de sites, portalen skal se). Det virker med Omada Cloud og egen controller, version 5.9 eller nyere. På controller 6.4 eller nyere kan du bruge en API-nøgle i stedet.
2. Udfyld Omada under Indstillinger → Integrationer med interface-adresse, Omada ID, Client ID og secret, og tryk Test forbindelsen. Testen viser de sites, klienten kan se.
3. Sæt kunden til TP-Link Omada under Rediger og vælg sitet. Ligger kunden under et MSP-kontor med sit eget Omada ID, skrives det i feltet ved siden af.

Enhederne hentes ved hver synkronisering (samme interval som UniFi) med navn, model, IP, MAC, firmware og serienummer. Går en enhed offline, laves der en alarm og en incident som for UniFi, og planlagt vedligehold (PME) tæller ikke i oppetiden.

## NetBox

Portalen og NetBox (4.0 eller nyere) holdes synkroniseret begge veje.

1. Opret et API-token i NetBox under dit brugernavn → API Tokens. Tokenet skal kunne se, oprette og ændre i tenancy, dcim, ipam og extras (tags). Det behøver ikke ret til at slette. Både nye tokens (`nbt_…`) og ældre tokens virker.
2. Udfyld NetBox under Indstillinger → Integrationer med adressen, du åbner NetBox på (fx `http://homeassistant.local:8000`, når NetBox kører som app på samme Home Assistant), og tokenet. Tryk Test forbindelsen, og slå synkroniseringen til.

**Fra portalen til NetBox.** Hver kunde bliver en tenant (slug = kundekoden) med ét site og én VRF. Findes der allerede en tenant med samme slug eller navn, overtages den i stedet for at oprette en ny. Kundens kontaktperson bliver kontakt på tenanten. Kundens enheder (UniFi, Omada og manuelle) oprettes på sitet med producent, model, rolle og serienummer, og enhedens IP bliver primær IP på en interface, der hedder mgmt0. Producenter, device types og roller oprettes automatisk. Kundens IP-scopes (fanen IP-scopes på kunden) bliver prefixes i kundens VRF, og et VLAN-ID bliver et VLAN på sitet. VRF'en gør, at flere kunder kan have det samme net, fx 192.168.1.0/24, uden at NetBox afviser det.

Ændringer på kunden sendes med det samme, og hele synkroniseringen kører hvert 15. minut (kan ændres). Portalen ejer de felter, den selv skriver: retter du dem i NetBox, bliver de sat tilbage senest dagen efter, eller med det samme når du trykker Synkronisér nu.

**Ophør og sletning.** Markér en kunde som ophørt på kundens side under Kontakt. Så sættes sitet til retired, enhederne til decommissioning og prefixes, VLAN'er og IP-adresser til deprecated. Genaktiverer du kunden, sættes det hele aktivt igen. Portalen sletter aldrig noget i NetBox: sletter du en enhed, et scope eller en hel kunde i portalen, bliver det kun udfaset i NetBox, og du sletter det selv, når du er klar.

**Fra NetBox til portalen.** Enheder og prefixes, du selv opretter i NetBox på kundens tenant (eller site) og giver tagget `msp-portal`, hentes ind i portalen. De står med mærket NetBox, rettes i NetBox og overvåges ikke af sig selv (du kan lægge et check på dem under Overvågning). Fjerner du tagget eller sletter dem i NetBox, forsvinder de fra portalen ved næste synkronisering. Det, portalen selv har oprettet, hentes aldrig ind igen.

**Kabler.** Kabler mellem interfaces på enheder, portalen kender (både dem, portalen har oprettet i NetBox, og dem med tagget), hentes ved hver synkronisering og bruges i topologien: fra gateway eller firewall og nedad får hver enhed den enhed, den er kablet til, som "Forbundet via", og interfacenavnene står som port på linjen. Har en enhed allerede en forbindelse fra UniFi eller Omada, beholder den den. Et manuelt valg vinder altid.

## Kalendersynk med Microsoft 365 og Google Workspace

Portalen lægger hver medarbejders ferie, fravær, overarbejde og vagter direkte i deres egen kalender, og lederen får teamets fravær. Det går kun den ene vej: portalen er kilden, og retter man en begivenhed i Outlook eller Google, bliver den sat tilbage ved næste ændring. Begivenhederne er private, så kolleger kun ser optaget eller fraværende. Medarbejderen findes ud fra sin e-mailadresse i portalen, og hver medarbejder kan slå det fra for sig selv under Min kalender.

### Microsoft 365

1. Gå til Microsoft Entra admin center → App registrations → New registration. Kald den fx MSP-portal. Noter Application (client) ID og Directory (tenant) ID.
2. Under Certificates & secrets oprettes en Client secret. Noter værdien (den vises kun én gang) og udløbsdatoen.
3. Giv appen adgang til kalenderne. Anbefalet er at begrænse den til medarbejderne med RBAC for Applications i Exchange Online:
   ```
   Connect-ExchangeOnline
   New-ServicePrincipal -AppId <client id> -ObjectId <enterprise app object id> -DisplayName "MSP-portal"
   New-ManagementScope -Name "MSP-portal medarbejdere" -RecipientRestrictionFilter "MemberOfGroup -eq '<DN på medarbejdergruppen>'"
   New-ManagementRoleAssignment -App <client id> -Role "Application Calendars.ReadWrite" -CustomResourceScope "MSP-portal medarbejdere"
   ```
   Det enkle alternativ er Graph-tilladelsen Calendars.ReadWrite (Application) under API permissions med Grant admin consent. Den giver adgang til alle postkasser i organisationen.
4. Udfyld Kalendersynk under Indstillinger → Integrationer med tenant, Client ID og secret, og tryk Test forbindelsen. Slå synkroniseringen til, når testen virker.

### Google Workspace

1. Opret et projekt i Google Cloud Console, slå Google Calendar API til, og opret en servicekonto. Hent en JSON-nøgle til den.
2. I Google Admin → Sikkerhed → Adgang og datastyring → API-styring → Domæneomfattende delegering tilføjes servicekontoens Client ID med scopet `https://www.googleapis.com/auth/calendar.events`.
3. Vælg Google Workspace under Kalendersynk, indsæt hele JSON-filens indhold, og tryk Test forbindelsen.

Der synkroniseres hvert 10. minut (kan ændres) og få sekunder efter, at ferie, overarbejde eller vagter ændres. Begivenheder fra de sidste 30 dage og frem kommer med. Skifter man fra Microsoft til Google, bliver de gamle begivenheder i Outlook liggende.
