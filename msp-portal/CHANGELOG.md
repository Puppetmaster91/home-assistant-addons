## 0.81.3
- Notifikationer i appen: kan telefonen ikke tilmeldes i Samsung Internet, står der nu, at appen skal installeres fra Chrome. Det samme råd står ved installationen.

## 0.81.2
- Notifikationer i appen: svarer Android ikke på spørgsmålet om tilladelse, prøver portalen nu at tilmelde telefonen alligevel, da tilladelsen kan være givet i Androids indstillinger. Vejledningen er forskellig i appen og i browseren.

## 0.81.1
- Rettet: knappen Slå til på denne enhed kunne blive grå og hænge, når telefonen ikke svarede. Nu vises det, hvilket trin der er i gang, og hvert trin har en tidsgrænse. Svarer telefonens push-tjeneste ikke, prøves der én gang til automatisk.
- Går det galt, står årsagen og hvad du kan gøre på skærmen, og fejlen skrives i Aktivitetsloggen.

## 0.81.0
- Notifikationer i appen: få besked på telefonen, når der kommer en ny sag, eller noget udstyr går ned. Slå det til på appens startside eller under Min profil → Notifikationer. Tryk på beskeden for at åbne sagen.
- Vælg selv, om du vil have besked om nye sager, alarmer og løste alarmer, og om det skal være altid, i kontortiden eller når du har vagt. Under Min profil ses dine enheder, og du kan sende en test.
- Enheder bag en nedlagt switch og udstyr i planlagt vedligehold giver ikke hver sin besked, og sker der meget på én gang, samles det i én.
- Kun support og ledelse kan slå det til. Beskeden er krypteret til telefonen, og notifikationerne stopper på enheden, når du logger ud.

## 0.80.0
- Tilbud: søgningen efter udstyr er hurtig igen. Den venter, til du holder en pause i tastningen, og viser de bedste 20 fund med pris. Tilbudssiden åbner også hurtigere, fordi hele produktlisten ikke længere hentes med.
- Menupunktet UniFi-priser hedder nu Produkter og har to faner: UniFi-priser og Egne produkter.
- Egne produkter: opret udstyr fra andre leverandører med kostpris og evt. fast salgspris. De kan vælges på tilbud sammen med UniFi-varerne og følger samme regler for avance og godkendelse.

## 0.79.0
- Integrationer vises nu som kort i grupper (netværk, overvågning, økonomi, mail og kalender) med status og seneste kørsel. Dem, du bruger, står først, og du kan vælge kun at se dem i brug, dem der kræver opmærksomhed, eller dem der ikke er i brug.
- Hver integration har sin egen side med felterne delt i afsnit, vejledning, test og seneste kørsel. Mail-loggen ligger på siden for e-mail, og felter til en anden kalender eller SMS-udbyder end den valgte skjules.
- Listen Andre steder i Indstillinger er opdateret med avance og eurokurs, varer i webshoppen, svarbibliotek, gentagende opgaver, afdelinger og vagtordning samt lønarter og løneksport. De kan også findes i søgningen.

## 0.78.0
- Tilbud og fakturaer har fået et nyt, pænt design og hentes som færdig PDF med knappen Hent PDF. Under Indstillinger → Firma → Tilbud og fakturaer vælger du layout (tre), farve, skrift, logoets placering og størrelse, indledning, betingelser, fakturatekst og bundlinje, og du kan se et eksempel, før du gemmer.
- Tilbuddets PDF vedhæftes mailen til kunden (kan slås fra). Betingelserne vises for kunden i portalen og låses, når tilbuddet sendes. Der kan også komme et felt til underskrift på, og linjepriserne kan skjules i PDF'en.
- Rettet: advarsler i portalen, fx om to-faktor, kommer ikke længere med på udskrifter.

## 0.77.0
- UniFi-priser: butikkens hukommelsestillæg står på hver vare i kroner og procent og er med i prishistorikken. Den nye side Hukommelsestillæg viser alle varer med tillæg, udviklingen dag for dag og datoen, når tillægget forsvinder fra en vare. Vis → Med hukommelsestillæg filtrerer listen.
- Rettet: Fravælg alle viste varer virker nu også på fanen Nyheder.

## 0.76.0
- UniFi-priser: ny fane Nyheder med butikkens op til 20 nyeste produkter, nyeste først. Den bygger på What's New på butikkens forside og på nye produkter, som portalen selv opdager.

## 0.75.1
- UniFi-priser: varer, der er kommet i butikken inden for de seneste 30 dage, har mærket "ny" og kan vælges under Vis → Nye varer. Varerne fra portalens første hentning regnes ikke som nye.

## 0.75.0
- Prisrobot på UniFi-priser: åbn en vare, skriv den pris, du vil have besked ved, og evt. hvor mange kroner den skal falde yderligere, før du får besked igen. Mailen går til den bruger, der har lavet robotten. Falder flere varer samtidig, kommer de i én mail. Stiger prisen over grænsen igen, begynder robotten forfra.
- Dine robotter står samlet under UniFi-priser → Prisrobotter.
- Grafen over prishistorikken vises nu på alle varer, også før den første prisændring, og med din grænse som en stiplet linje.

## 0.74.0
- Tilbud: UI Care står som en underlinje under produktet. Sletter du produktet, forsvinder UI Care også. UI Care kan stadig slettes alene.
- Tilbud: ret avancen i procent på hver linje, eller sæt samme avance på alle, under Kostpris og avance.
- Laveste avance for sælgere (Salg → UniFi-priser, nederst): går en sælger lavere, skal tilbuddet godkendes, før det kan sendes, registreres som accepteret eller blive til en ordre. Ledelse og brugere med den nye rettighed Godkende tilbud kan godkende og får en mail. Et tilbud, der allerede er sendt, trækkes tilbage, hvis avancen rettes ned under grænsen.
- Kun dem, der kan godkende tilbud, kan rette avancen, grænsen og eurokursen under UniFi-priser.
- UniFi-priser ligner nu butikken med faner og ikoner, underfaner og varekort med billede. Skift mellem Kort og Liste øverst. Billederne hentes direkte fra butikkens billedserver.

## 0.73.1
- UniFi-priser: varerne er delt op i de samme kategorier som i UniFi-butikken, fx Switching, WiFi og Physical Security, med underkategorier som overskrifter. Tryk på en kategori for at folde den ud, eller vælg den i filteret. Står en vare i flere kategorier i butikken, findes den i dem alle med filteret. Varerne hentes igen af sig selv efter opdateringen, så kategorierne kommer med.

## 0.73.0
- UniFi-priser (Salg → UniFi-priser): portalen henter én gang i døgnet varer, priser, UI Care og lagerstatus fra UniFi-butikken i Danmark. Du ser prisen ekskl. og inkl. moms, med og uden UI Care, og om varen er på lager eller hvornår den ventes.
- Prishistorik på hver vare. Den begynder den dag, varen hentes første gang.
- Fluebenet Føres: fjern det på varer, du ikke vil føre. Så vises de ikke på listen eller på tilbud.
- Tilbud: søg en UniFi-vare frem og læg den på med kostpris, avance og evt. UI Care. Kostpris og avance vises kun internt, aldrig for kunden.

## 0.72.0
- Privatkunder får automatisk et kundenummer med to forbogstaver og et løbenummer, fx MA0001. Tallet er unikt på tværs af alle private kunder. Nummeret følger kunden, også hvis navnet ændres, og bruges aldrig igen. Det vises på kunden, i kundelisten og på fakturaen i portalen. Private kunder, der allerede er oprettet, får et nummer i stedet for forkortelsen.

## 0.71.0
- Kundetype: vælg Erhverv (B2B) eller Privat (consumer) på kunden. Privatkunder har ikke noget CVR-felt, og fakturaen viser det heller ikke. Webshopkunder uden firmanavn bliver oprettet som privat.

## 0.70.0
- Kundens adresse er delt op i adresse, postnr., by, region og land. De nuværende adresser deles automatisk op. Felterne følger med til Numina, og udenlandske kunder får land og momsnummer med. Numina har ikke et felt til region, så den står efter byen på udenlandske kunder.

## 0.69.3
- Numina: kunder fra portalen vises nu under Salg → Kunder i Numina med det samme. Før blev de oprettet uden rollen kunde, så Numina først viste dem, når de fik en faktura. Kunder, der allerede er sendt, rettes automatisk inden for en time eller med Send alle kunder til Numina.

## 0.69.2
- Numina: Send alle kunder til Numina virker nu, så snart API-nøglen er sat, også når et af fluebenene er slået fra. Kvitteringen siger, hvilket flueben der mangler, for at ændringer sendes automatisk.

## 0.69.1
- Egen virksomhed har ikke længere et valg af gruppe, da den altid står i sin egen sektion øverst i kundelisten.

## 0.69.0
- Egen virksomhed: vælg det som pakke på din egen virksomhed (Rediger → Pakke). Overvågning, topologi, sager og adgangskoder virker som normalt, men der laves ingen fakturaer, intet sendes til Numina, der er ingen SLA-frister, og den tæller ikke med i antal kunder og fortjeneste. Den står for sig øverst i kundelisten.

## 0.68.0
- Fakturakladder laves automatisk den 1. i måneden for den måned, der lige er gået, og du får en mail, når de er klar. Du godkender stadig selv. Kan ændres eller slås fra under Indstillinger → Fakturering og moms → Automatiske kladder.
- Kladder, der ikke er godkendt, følger med over i den næste måneds kladde, så kunden får én samlet faktura. Rettede priser, rabatter og egne linjer kommer med. Godkendte fakturaer røres ikke.
- Numina: Bogfør og send til kunden på en godkendt faktura bogfører den i Numina og mailer den til kunden. Under Fakturering kan alle månedens godkendte fakturaer sendes på én gang.
- Numina: retter du en faktura i Numina, hentes linjer og beløb tilbage til portalen. En linje, du sletter i Numina, bliver ikke faktureret igen.
- Dagen i dag viser fakturaer, der venter på dig.

## 0.67.0
- Numina: portalen holder kunderne ved lige. Opretter eller retter du en kunde i portalen, følger navn, CVR, kontaktperson, mail, telefon og adresse med til Numina. Tryk Send alle kunder til Numina under Indstillinger → Integrationer → Numina for at oprette dem, der mangler. Portalen sletter aldrig noget i Numina. Pilotkunder og ophørte kunder sendes ikke.

## 0.66.1
- Numina: Test forbindelsen viser dine salgskonti med nummer og moms og siger til, hvis den valgte salgskonto ikke findes. API-nøglen skal kunne læse kontoplanen.

## 0.66.0
- Numina går nu begge veje: fakturaer og kreditnotaer, der er bogført i Numina, hentes ind på kunden i portalen hver time (eller med Hent fra Numina nu). De tæller med i ubetalt, forfaldent og statistikken. Kunden findes ud fra kontakten, CVR eller navn; ellers vælger du kunden under Fakturering. Kan slås fra under Indstillinger → Integrationer → Numina.

## 0.65.0
- Ny integration: Numina. Godkendte fakturaer kan sendes til Numina i stedet for Dinero, med kunden som kontakt. Fakturanummer og betalingsstatus hentes tilbage. API er med i Numinas gratis plan. Udfyld API-nøglen under Indstillinger → Integrationer → Numina.
- Fakturaer, der allerede er sendt til Dinero, følger stadig Dinero. En faktura, der fejler, når betalingsstatus hentes, stopper ikke længere resten.

## 0.64.1
- Import af gamle fakturaer læser flere udgaver af Dineros posteringer: linjer uden bilagsnummer, konti skrevet med navn og andre bilagstyper. Finder portalen ingen fakturaer, viser siden, hvilke konti og bilagstyper filen har.

## 0.64.0
- Gamle fakturaer fra Dinero kan lægges ind i statistikken uden API-adgang: Fakturering → Importér gamle fakturaer. Upload posteringerne fra Dinero som CSV, og vælg kunden på hver faktura, eller brug en liste, hvor kunden står. Fakturaerne tæller med i indtægt og år for år, men ikke i fakturakørsel, eksport eller rykkere, og kunden kan ikke se dem.

## 0.63.0
- Kunden har fået fanen Fakturering, som erstatter Abonnementer og klippekort: ubetalte og forfaldne fakturaer, det, der ikke er faktureret endnu, og hvad der er udskudt, indtægt pr. måned, tallene år for år, alle kundens fakturaer og de faste aftaler. Udskyd og Fakturér nu findes også her. Fanen ses kun af medarbejdere med rettigheden Fakturering, aldrig af kunden.
- Kundens overblik viser ubetalte fakturaer og det, der ikke er sendt endnu, heraf udskudt (samme rettighed).
- Rettet: fanen Adgangskoder blev vist på kunden, selv om boksen var slået fra, og var tom.

## 0.62.0
- Ny menu på telefon: hamburgermenuen er væk, og alt er samlet i én svævende menu i bunden med Start, Sager, Tid og Menu. Menu åbner et ark fra bunden med resten af siderne, så intet står to steder. En rød prik viser, at noget i arket venter på dig.
- Den blå plusknap i midten registrerer tid, kørsel og overarbejde eller opretter en ny sag, uanset hvilken side du står på.
- Kunder har fået den samme bundmenu med Netværk, Sager, Aftaler og Status.
- Mørk tilstand på telefon: portalen og login følger nu telefonens indstilling. Rapporter, print og hjemmesiden er stadig lyse.
- Rundere kort, felter og knapper med lidt skygge på telefon, og faner kan trækkes til siden. Computerudgaven er uændret.

## 0.61.0
- Små regninger kan udskydes: tryk Udskyd ved kunden under Fakturering eller på en kladde, så skylder kunden beløbet, og det lægges på, næste gang der er andet at fakturere. Fakturér nu laver kladden med det samme.
- Mindste fakturabeløb under Indstillinger → Fakturering og moms: regninger under beløbet venter automatisk, til der er mere. Slået fra som standard.
- Udskudt tid tæller ikke som glemt, men giver en advarsel, når den er over 180 dage gammel.

## 0.60.0
- Svarbiblioteket kan kun rettes af brugere med den nye rettighed Svarbibliotek. Administratorer har den; andre roller får den under Roller og AD. Support kan stadig se og bruge teksterne på sagerne.
- Svarbiblioteket er delt op i fanerne Global, Incident, Change, Projekt og Problem. Teksterne fra før ligger nu på hver sin fane. På sagen vises sagstypens egne tekster først og derefter de globale.
- Nye felter til teksterne: {sagstype} giver fx "incident", og {din_sagstype} giver "dit incident", "din change", "dit projekt" eller "dit problem". Med stort D ({Din_sagstype}) starter det med stort.
- Fire nye tekster, bl.a. den globale løsningstekst "Løst", som passer til alle sagstyper.
- Rettet: et svar på en problemsag kunne blive sendt som mail til kunden. Problemsager er interne og sender nu aldrig mail til kunden.

## 0.59.0
- Backup-tjek: Indstillinger → Sikkerhed og backup viser, hvor gammel den nyeste backup er. Er den for gammel (standard 36 timer), eller fejler en backup, kopien eller en test, vises en advarsel øverst i portalen for brugere med rettigheden Indstillinger, og der sendes mail og webhook, højst én gang i døgnet for samme problem.
- Test af gendannelse med ét klik ud for hver backup, og automatisk én gang om ugen. Backuppen pakkes ud i en midlertidig mappe, databasen kontrolleres, og det tjekkes, at filerne er med. De rigtige data røres ikke.
- Adgangsloggen hedder nu Aktivitetslog: danske navne på handlinger, søgning, filtre på bruger, kunde, område og datoer, "Kun ændringer" og "Kun afviste og fejlede", sider og CSV. Loggen viser nu også, hvilke felter der er ændret på kunder, integrationer og en del af indstillingerne. Udbetalte beløb vises kun for brugere med rettigheden Løn.
- To-faktor kan kræves for alle brugere, også kundelogins (før kun medarbejdere). Når det er et krav, kan det ikke slås fra på profilen. Efter 5 forkerte koder spærres der i 15 minutter.
- Rettet: godkendte netværk til Adgangskoder og kravet om to-faktor kunne ændres uden om deres egne kontroller af brugere med rettigheden Indstillinger.

## 0.58.0
- Kundeportalen har fået siden Sager med alle firmaets sager, søgning og faner for åbne og afsluttede. Sager, der afventer kundens svar eller godkendelse, er markeret. En løst sag kan åbnes igen ved at skrive på den.
- Ny side i kundeportalen: Aftaler og økonomi. Den samler klippekort med forbruget pr. sag, tilbud (også til godkendelse), fakturaer med betalingsstatus og forfald samt månedsrapporter som PDF for op til 12 måneder tilbage. Forsiden viser et kort overblik med links.
- Kunden får mail, når en sag ændres: alle vigtige statusskift, ny prioritet, nyt tidspunkt eller ny deadline og planlagt vedligehold på sagen. Flere ændringer på én gang giver én mail. På sagen kan I vælge "Send ikke mail til kunden om ændringen". Kræver, at e-mail er slået til.
- Kunden vælger under Min profil, om der skal komme mails om alle firmaets sager, kun egne eller ingen. Mails, der beder om godkendelse af en ændring, sendes altid.
- Nyt svarbibliotek (menuen Svarbibliotek): faste svar og løsningstekster, der sættes ind på sagen fra en liste og kan rettes, før de sendes. Fornavn, sagsnummer m.m. udfyldes automatisk, og en løsningstekst kan vælge lukkekoden med. Der ligger 12 tekster fra start, som kan rettes, skjules og slettes. Et svar, du har skrevet på en sag, kan gemmes som skabelon.

## 0.57.0
- Portalen kan installeres som app på telefonen (iPhone, iPad og Android) fra browseren. Vejledningen står på appens startside og under Min profil. Kræver HTTPS på dit domæne.
- Ny startside til telefonen med store knapper til tid, kørsel og overarbejde, dagens og ugens timer samt dine egne og ledige sager.
- Mobilvisning: menuen foldes sammen øverst, genveje ligger nederst, sagslisten vises som blokke, og brede tabeller kan rulles i stedet for at sprænge siden. Er portalen ikke til at nå (offline eller et netværk uden adgang), vises en forklaring. Der gemmes ingen kundedata på telefonen.
- Ny side Kørsel under Personale: registrér ture med fra, til, formål, km (evt. tur/retur) og køretøj, gentag en tidligere tur, og hent årets kørselsregnskab som CSV. Nærmeste leder godkender.
- Kilometergodtgørelse beregnes efter statens takster for 2026 og 2027 med lav sats efter 20.000 km om året. Satserne rettes pr. år under Indstillinger → Fakturering og moms → Kørsel. Godkendt godtgørelse står under Lønudbetaling og kommer med i løneksporten, når lønarten er udfyldt.
- Kørsel kan knyttes til en kunde og en sag og faktureres pr. km. Kun godkendt kørsel kommer med i fakturakørslen.
- Overarbejde kan knyttes til en kunde og en sag. Tiden lægges så også på kunden og kan faktureres. Ugesedlen viser overarbejde og km pr. dag.
- Rettet: har du ingen leder over dig, kan du nu selv fjerne overarbejde, der blev godkendt automatisk.

## 0.56.0
- Ny side "Dagen i dag" øverst i menuen: frister, der er overskredet eller udløber i dag, dagens sager med grunden til, at de er på listen, planlagt vedligehold, ufaktureret tid, forfaldne fakturaer og det, der skal fornyes inden 30 dage. Vælg mellem alle sager og dine egne plus dem, ingen har taget. Beløb ses kun med rettigheden Fakturering.
- Fakturering advarer om glemt tid: fakturerbar tid, der er over 45 dage gammel, eller som er registreret, efter at månedens faktura blev lavet. Ufaktureret tid vises nu i kroner, hvor klippekort er trukket fra. Tallet i menuen er forfaldne fakturaer plus kunder med glemt tid.
- Rykkere: på en forfalden faktura giver Skriv rykker en færdig tekst i tre trin (venlig påmindelse, rykker, sidste rykker før inkasso) med beløb, forfaldsdato og bankkonto. Ret teksten, og send den på mail eller kopiér den. Portalen tjekker først i Dinero, om fakturaen er betalt. Intet sendes automatisk.
- Fortjeneste pr. kunde under Fakturering: hvad kunden betaler mod de timer, du bruger, pris pr. time, og hvor meget en fast aftale skal hæves for at nå timeprisen. Angiv din kostpris pr. time for at se fortjenesten i kroner.

## 0.55.0
- Adgangskoder pr. kunde kan slås til og fra under Indstillinger → Sikkerhed og backup. Den er slået fra som standard. Slået fra skjules fanen, boksen låses, og alle boksens adresser afvises. Gemte poster bliver liggende krypteret og kommer frem igen, når den slås til (boksen skal så låses op med hovedadgangskoden).

## 0.54.0
- Indstillinger er delt op i emner med en menu til venstre: Firma, Fakturering og moms, Sager og SLA, Rapporter og udløb, Integrationer, Sikkerhed og backup samt Hjemmeside og webshop. Hvert kort gemmes for sig.
- Søgefelt i Indstillinger, som finder en indstilling på tværs af emnerne, også enkelte felter i integrationerne og det, der er flyttet andre steder hen.
- Helligdage og firmaets fridage har fået deres egen side under Personale → Helligdage og fridage med en liste over de kommende dage. HR og ledelsen kan rette dem uden adgang til Indstillinger.
- SLA-siden har et link direkte til frister og advarsler.

## 0.53.0
- Pakker er flyttet fra Indstillinger til Salg → Ydelser. Du kan selv oprette, rette, skjule og slette pakker med navn, beskrivelse, afregning (fast månedspris, efter forbrug eller gratis), priser, timepris og SLA-frister. Drift, Time and material og Pilot ligger der fra start med de priser og frister, du har i dag. En pakke, der er i brug, kan skjules, men ikke slettes.
- Hjemmesidens "Pakker og priser" viser nu de pakker, du har valgt skal vises på hjemmesiden, med prisberegner for pakker med fast månedspris.
- Lukkekoder er nu en liste, hvor du tilføjer, retter, skjuler og sletter én kode ad gangen uden at røre de andre. Din nuværende liste er flyttet med. Koder, der er brugt på sager, kan kun skjules. Mangler standardkoderne på listen, kan de lægges på med ét klik.
- Firmaoplysninger under Indstillinger: CVR-nummer, adresse, telefon, e-mail, hjemmeside, bankkonto og logo. De står på fakturaer, tilbud og driftsrapporter (også PDF), og CVR-nummeret vises nederst på hjemmesiden.

## 0.52.0
- Adgangskoderne kan kun bruges fra godkendte netværk. Standard er kun interne net (lokalnet, VPN og jumphost bag egen router), så boksen ikke kan bruges direkte fra internettet, selv med et gyldigt login. Listen rettes under kunden → Adgangskoder → Godkendte netværk (adresser og CIDR-net, fx VPN'ens offentlige adresse). Ændringer kræver bekræftelse, og man kan ikke gemme en liste, der lukker en selv ude.
- Forsøg fra andre adresser afvises og logges med adressen.

## 0.51.0
- Moms kan slås fra: under Indstillinger → Moms kan virksomheden markeres som momsfritaget (fx under momsgrænsen på 50.000 kr.). Så lægges der ikke moms på fakturaer og tilbud, "ekskl. moms" fjernes fra priser i portalen, webshoppen, på hjemmesiden og i mails, og fakturaer og tilbud får teksten "Der er ikke beregnet moms, da virksomheden ikke er momsregistreret". Momssatsen kan også rettes samme sted.

## 0.50.0
- Nyt tilbud til en eksisterende kunde spørger ikke længere om pakke, netværkets størrelse og afstand. Kundens egen aftale gælder, og der kommer ingen driftslinje på. Felterne vises kun ved en ny kunde.

## 0.49.0
- Rettet: ydelser og abonnementer blev altid gemt som skjulte/inaktive, uanset afkrydsningen "Vises på tilbud" og "Aktiv". Ydelser, der er gemt som skjulte i 0.47 og 0.48, vises igen efter opdateringen.
- Nyt tilbud: feltet Pakke hedder nu Kundens pakke og forklarer, at klippekort, abonnementer og andre ydelser vælges fra prislisten.

## 0.48.0
- Tilbud: ydelser fra prislisten kan vælges direkte, når et nyt tilbud oprettes, og vælgeren "Tilføj fra prislisten" står nu lige under tilbuddets linjer. Er tilbuddet besvaret, står der, at det ikke længere kan rettes.

## 0.47.0
- Ny prisliste under Salg → Ydelser: dine faste ydelser som engangsbeløb, timer, abonnementer (evt. pr. enhed, overvåget enhed, check eller bruger) og klippekort til en fast pris.
- På tilbuddet vælges en ydelse under Fra prislisten, så type, tekst, antal og pris udfyldes. Godkender kunden tilbuddet, oprettes klippekortet og abonnementet på kunden. Et abonnement pr. enhed eller bruger faktureres derefter efter kundens faktiske antal.
- Klippekort på tilbud kan angives med en fast pris for hele kortet i stedet for en timepris, og tilbuddet viser "10 timer for 5.500 kr.".

## 0.46.0
- Ny side SLA: åbne incidents tæt på eller over fristen, svar- og løsningstider (gennemsnit og median) pr. sagstype, prioritet og kunde, andel inden for SLA og overskredne sager for den valgte måned. Antallet af sager, der kræver handling, står i menuen.
- Advarsel før en SLA-frist brydes: når en del af tiden er gået (standard 75 %), og igen når fristen er overskredet, får den tildelte (ellers support) en mail, og der sendes til webhooken. Hver frist meldes én gang.
- Egen SLA-aftale pr. kunde (svar og løst i timer) under Rediger kunde. Faktorerne for prioritet og advarselsgrænsen kan ændres under Indstillinger. Sagen viser frister, tid tilbage og hvornår der blev svaret og løst.
- Månedsrapporten er udvidet med lukkede sager og løsningstid, svar- og løsningstider mod aftalen, brugt tid pr. sag, klippekortenes saldo og kommende fornyelser.
- Månedsrapporten kan sendes sammen med fakturaen: vælg det under Rediger kunde. Rapporten sendes, når fakturaen er sendt, og er fakturaen bogført i Dinero, vedhæftes den samme mail.

## 0.45.0
- Udløb: domæner og SSL-certifikater kan hente udløbsdatoen selv (sæt flueben ved "Hent udløbsdatoen automatisk", og skriv domænet eller værten i Reference). Domæner slås op via RDAP, certifikater læses direkte fra serveren, hver morgen og med knappen Hent dato.
- Udløb: enheder kan få en garantidato (Garanti til under Ret enhed), som kommer med i udløbslisten og udløbsmailen. Har et produkt samme serienummer, bruges produktets garanti.
- Udløb: under Indstillinger → Udløbsadvarsler kan portalen oprette en sag på kunden, når noget når advarselsgrænsen. Sagen tæller ikke i SLA, og er salgsprisen sat til fakturering, kommer fornyelsen med på næste fakturakladde som hidtil.
- Gentagende opgaver (under Sager): faste kontroller, fx kvartalsvis firmwareopdatering eller månedligt backup-tjek, opretter automatisk en sag et antal dage før forfaldsdatoen. En opgave gælder én kunde eller alle aktive kunder (evt. kun én pakke), kan være incident, change eller projekt, og tjeklisten bliver til opgaver på projektet.
- Notifikationer: besked på SMS (GatewayAPI eller egen SMS-adresse) eller push (ntfy eller Pushover) ved kritiske incidents, som standard kun uden for kontortid og på helligdage. SMS går til den, der har vagt, og til faste numre, med én påmindelse, hvis ingen har taget sagen. Sættes op under Indstillinger → Integrationer.
## 0.44.0
- Tilbud med godkendelse i kundeportalen: tryk Send til kunden på tilbuddet, så kan kunden se det under Mit netværk og godkende (med flueben for, at de må indgå aftalen) eller afvise med en kommentar. Kunden får en mail med link, og sælgeren får besked, når kunden har svaret. Navn, tidspunkt og IP-adresse gemmes. Et udløbet tilbud kan ikke godkendes.
- Linjer har nu en type: engangsbeløb, timer (antal timer til tilbuddets timepris, som kan sættes på tilbuddet), abonnement (månedlig, kvartalsvis eller årlig) og klippekort (antal timer til en timepris).
- Et godkendt tilbud lægges automatisk i faktureringen: abonnementer og klippekort oprettes på kunden, og engangsbeløb og timer kommer med på næste faktura (timer står som timer). Vælg "Når vi lægger dem på" på tilbuddet, hvis engangsbeløbet først skal faktureres ved levering. Driften følger fortsat kundens pakke, og en linje faktureres kun én gang.
- Svar, der kommer pr. telefon eller mail, registreres under Registrér svar med navn og måde og giver samme fakturering. Et besvaret tilbud er låst.

## 0.43.0
- Adgangskoder pr. kunde (ny fane Adgangskoder på kunden): titel, kategori, brugernavn, adresse, kode og noter. Kode og noter krypteres med AES-256-GCM. Nøglen er låst med en hovedadgangskode, som portalen ikke gemmer, så databasen eller en backup alene ikke afslører noget. Efter genstart er boksen låst, til den låses op i portalen (eller fra en nøglefil uden for /data).
- Kun brugere med den nye rettighed Adgangskoder (som standard kun Administrator) ser fanen. Kunder, support og salg har ikke adgang.
- Koder er skjult. Vis og Kopiér kræver, at man har bekræftet med sin adgangskode (og to-faktor-kode) inden for 5 minutter. En vist kode skjules efter 20 sekunder, og udklipsholderen ryddes efter 30 sekunder. Højst 5 forkerte forsøg pr. kvarter.
- Alt logges: hvem der har set, kopieret, oprettet, rettet og slettet en kode, og hvornår. Loggen står under fanen og i adgangsloggen, uden selve koden.
- Skriver nogen en af kundens koder i en sag, et svar eller en indgående mail, erstattes den med ●●●●●●, så koder ikke havner i sager, mails eller eksport.

## 0.42.0
- Klippekort: sælg et antal timer til en fast pris som et engangskøb (kunden → Abonnementer og klippekort). Købet kommer med på næste faktura. Derefter trækkes fakturerbar tid fra kortet i fakturakørslen (ældste kort først) og står på fakturaen med 0 kr. og den resterende saldo. Tid ud over kortet faktureres som normalt. Et kort kan have en udløbsdato.
- Saldoen vises på kunden, under Tid & materialer, under Fakturering og for kunden i kundeportalen. Sletter man en fakturakladde, frigives både købet og forbruget.

## 0.41.0
- Planlagt vedligehold (PME) kan nu rettes: knappen Ret under kundens fane Vedligehold åbner vinduet, hvor navn, start, slut og udstyr kan ændres. Enheder kan tilføjes og fjernes, også mens vinduet er i gang, og oppetiden regnes om. Ret findes også under Alarmer og PME og på sagen.
- Udstyrsvalget i PME-formularen har Vælg alle, Fravælg alle og søgning, når kunden har mange enheder.
- Ændringer logges i auditloggen (hvilke enheder der er tilføjet og fjernet), og hører vinduet til en sag, skrives en intern note på sagen.

## 0.40.0
- Faste abonnementer pr. kunde (ny fane Abonnementer): fast antal, pr. enhed (evt. kun én type, fx access points), pr. overvåget enhed, pr. aktivt check eller pr. bruger i kundeportalen. Antallet hentes, når fakturakørslen laves, så fakturaen følger kundens faktiske antal. Minimum, start- og slutdato og månedlig, kvartalsvis eller årlig fakturering forud.
- Fakturakørsel pr. måned: én kladde pr. kunde med abonnementer, drift, tid, materialer og licenser, overblik over periodens beløb og knapper til at godkende alle og sende dem til Dinero. Kører man den igen, kommer kun det nye med.
- Godkendelse: en godkendt faktura er låst (kan ikke rettes eller slettes) og kan genåbnes, indtil den er sendt. Kun godkendte fakturaer sendes til Dinero og kommer med i CSV-eksporten. Linjer kan tilføjes på kladder, fx kørsel.
- Dinero: fakturanummer og betalingsstatus hentes hver 6. time eller med Hent betalingsstatus. Betalte fakturaer markeres som betalt, og forfaldne vises øverst under Fakturering.
- Under Fakturering vises alle aktive abonnementer og den faste månedlige omsætning.

## 0.39.0
- Ny fane Topologi på kunden: en tegning af kundens netværk fra Internet og gateway ned til switche, access points, kameraer og manuelle enheder. Den bygges ud fra "Forbundet via", som hentes fra UniFi, fra kabler i NetBox eller vælges manuelt. Farven viser status (online, offline, PME, ikke overvåget).
- I tegningen kan man trække rundt, zoome (scroll eller + og −), folde grene sammen og ud, søge på navn, IP, MAC, model og serienummer og holde musen over en enhed for at se dens oplysninger og stien op til Internet. Fuld skærm og Tilpas.
- Klik på en enhed for detaljer. Support og ledere kan rette "Forbundet via" og skrive port eller forbindelse direkte fra tegningen, og flytte enheder rundt og gemme placeringen.
- Eksport som SVG, PDF og Visio (.vsdx). I Visio er enhederne figurer med IP, MAC, model og serienummer som figurdata, og linjerne følger med, når figurerne flyttes.
- NetBox: kabler mellem kundens enheder hentes ved synkroniseringen og giver "Forbundet via" og porte, også for manuelle og NetBox-enheder. Forbindelser fra UniFi og manuelle valg bevares.

## 0.38.0
- Alarmer samles efter netværkets opbygning: går en switch ned, og enhederne bag den (fx en anden switch og fem kameraer) går ned samtidig, laves der kun én incident for switchen. De underliggende enheder listes i sagen under "Underliggende enheder", og emnet viser "+N enheder bag".
- Nyt felt "Forbundet via" på enhederne (fanerne Netværk og Kameraer). Det hentes automatisk fra UniFi Network (enhedernes uplink og kablede klienter, så Protect-kameraer findes via switchen) en gang i timen og kan altid sættes manuelt, også for Omada og manuelle enheder. Knappen "Hent forbundet via" henter med det samme.
- Går en enhed bag en switch ned lidt før switchen (i en tidligere synkronisering), flyttes dens nye, urørte alarmsag over i switchens sag og lukkes.
- Er switchen i PME, lukkes alarmerne for enhederne bag den også som PME. Udfald, der skyldes en enhed ovenover, tæller ikke med, når der laves problemsager for ustabile enheder.
- Alle statusændringer fra én synkronisering behandles samlet, så rækkefølgen fra UniFi ikke afgør, hvilken enhed der får sagen.

## 0.37.0
- Sager: lukkekode og lukketekst. Når en incident, change, problem eller et projekt lukkes, skal der vælges en lukkekode og skrives en lukketekst. Felterne vises i statusboksen, når en lukket status vælges, og kan rettes bagefter.
- Kunden ser lukketeksten som "Løsning" på sagen i portalen og får den med i mailen om, at sagen er løst. Lukkekoden er kun synlig internt.
- Lukkekoden vises under status i sagslisten, og lukningen skrives som intern note i sagens historik. Genåbnes sagen, nulstilles koden og teksten.
- Automatisk lukkede sager får selv en kode: Planlagt vedligehold (PME), Løst af sig selv (alarm ophørt) og Løst via problemsag.
- Indstillinger → Lukkekoder: ret listen pr. sagstype (én kode pr. linje). Gamle sager beholder deres kode.

## 0.36.1
- Rettet: "Ugyldig formular (CSRF)" når man gemte en formular (fx et nyt incident) i en fane, der havde stået åben, efter at man var blevet logget ud eller havde logget ind i en anden fane. Siden henter nu et friskt token, når man vender tilbage til fanen, og viser en besked, hvis man er logget ud, så man kan logge ind i en ny fane uden at miste det skrevne.
- Er sessionen udløbet, sendes man til login med en forklaring i stedet for fejlsiden.
- Man forbliver logget ind, så længe man er aktiv. De 12 timer regnes nu fra sidste aktivitet i stedet for fra login.
- Afviste formularer skrives i loggen med årsag (udløbet session, manglende eller forkert token).

## 0.36.0
- E-mail: nye felter Til-adresser til sager og Til-adresser til henvendelser. Når de er udfyldt, henter portalen kun mails sendt til dem (To, Cc, Delivered-To, X-Original-To) samt svar på sager. Andre mails i postkassen bliver ikke rørt og forbliver ulæste.
- Mail til sagsadressen fra en kendt kunde bliver en sag. Mail til henvendelsesadressen lægges altid under Henvendelser.
- Henvendelser: faner for nye, håndterede og alle, afkrydsning med Vælg alle og Shift-klik, markér flere som håndteret eller nye, slet valgte, slet alle håndterede, og slet enkeltvis. Til-adressen vises på henvendelsen.

## 0.35.1
- Proton Bridge findes nu som eget Home Assistant add-on i samme repository. Vejledningen og hjælpeteksten under E-mail peger på det.

## 0.35.0
- E-mail: IMAP kan nu bruge STARTTLS (krævet), SSL eller ingen kryptering, og acceptere et selvsigneret certifikat. Det gør det muligt at hente svar via Proton Bridge. SMTP kan også acceptere et selvsigneret certifikat.
- Testen af IMAP siger tydeligt til, hvis serveren bruger et selvsigneret certifikat.
- Vejledning til Proton Mail og Proton Bridge i dokumentationen.

## 0.34.0
- Timepris pr. tidsregistrering: feltet Timepris på kunden, på sagen og i ugesedlen. Tomt felt = kundens timepris. Prisen kommer med på fakturaen.
- Rabat på fakturalinjer: på en fakturakladde kan hver linje få rabat i procent eller i kr., og stykprisen kan rettes. Totalen, CSV-eksporten og Dinero regner med rabatten. I Dinero sendes procentrabat som linjens rabat og rabat i kr. som en minuslinje, så beløbet passer på øren.

## 0.33.1
- NetBox: tokenet virker nu også, når det indsættes med "Bearer " eller "Token " foran, som NetBox viser det.

## 0.33.0
- NetBox, begge veje: hver kunde bliver en tenant med et site og en VRF i NetBox, med kontaktperson, enheder (producent, model, rolle, serienummer, IP og MAC på en mgmt-interface) og IP-scopes som prefixes og VLAN'er. Nye og rettede kunder sendes med det samme, resten hvert 15. minut. Opsætning under Indstillinger → Integrationer → NetBox.
- Enheder og prefixes, du opretter i NetBox på kundens tenant med tagget msp-portal, hentes ind i portalen som skrivebeskyttede og forsvinder igen, når tagget fjernes.
- Portalen sletter aldrig noget i NetBox. Slettes en enhed, et scope eller en kunde i portalen, sættes det som decommissioning, deprecated eller retired.
- Ophørte kunder: markér en kunde som ophørt på kundens side. Den beholder sin historik, står for sig under Ophørte kunder i kundelisten og sættes som retired i NetBox. Kan genaktiveres.
- Ny fane IP-scopes på kunden med net, navn, VLAN, gateway og beskrivelse.

## 0.32.0
- Checks: grafen under Forløb har nu tal på akserne og viser værdien, status og beskeden, når man holder musen over et punkt.
- Zoom: træk hen over et område for at zoome ind, brug musehjulet til at zoome ind og ud, eller tryk Zoom ud og Nulstil. Klik på et punkt for at se detaljerne. Nye perioder: 1 time og 6 timer.
- Flere målinger: vælg mellem værdien (fx svartid), checkets svartid og pakketab. Nøgletal for den viste periode: laveste, gennemsnit, median, 95 %, højeste, antal udfald, advarsler og gennemsnitligt pakketab. De følger med, når man zoomer.
- Ved mange målinger vises gennemsnit pr. tidsrum med et bånd for laveste og højeste værdi, så grafen er hurtig, også over 30 dage.
- Sagsnumre: formatet kan sættes pr. sagstype under Indstillinger → Sagsnumre, fx INC{yyyy}{nr} eller CHG-{yy}{mm}-{nr:5}. Gamle numre som INC-123 virker stadig i søgning og i svar på mails.

## 0.31.0
- Autoluk: en alarm-incident lukkes automatisk, når alle alarmer er løst, og enheden har været online i 15 minutter (kan ændres). Ikke hvis nogen har taget sagen (ændret status) eller skrevet på den. Åbne alarmsager, der allerede opfylder det, lukkes ved opdateringen.
- Ny sagstype Problem (PRB): går en enhed ned 3 gange inden for 24 timer (kan ændres), laves en problemsag med udfaldene. Enhedens incidents knyttes til problemet og lukkes ikke automatisk. Nye udfald skrives på problemet.
- Problemet har felter til årsag og midlertidig løsning og status Åben, Under undersøgelse, Kendt fejl og Løst. Når problemet er løst, lukkes de knyttede incidents med årsagen.
- Problemer er interne: kunden ser dem ikke i portalen, får ingen mail om dem, og de er ikke med i månedsrapporten.
- Indstillinger under Indstillinger → Alarmsager. Et problem kan også oprettes manuelt fra en incident.

## 0.30.0
- Filer og billeder på sager: vedhæft op til 10 filer pr. svar og ved oprettelse, både for medarbejdere og kunder i portalen. Skærmbilleder kan indsættes med Ctrl+V. Billeder vises direkte i sagen.
- Filer på en intern note kan kunden ikke se. Kunder kan ikke slette filer.
- Vedhæftninger og indsatte billeder i mails fra kunder gemmes nu på sagen (små logoer i signaturer springes over).
- Vidensbase: upload billeder og filer til en artikel og sæt billederne ind i teksten med "Indsæt i teksten". Kunder ser kun filer fra artikler, der er synlige for dem.
- Billeder genkendes på indholdet og vises med en streng sikkerhedspolitik. Andre filer hentes som download. Størrelsen styres af MAX_UPLOAD_MB (standard 50 MB).
- Rettet: en sag kunne ikke åbnes de første sekunder efter en ny installation.

## 0.29.0
- UniFi: portalen holder øje med nye consoles og consoles, som ingen af nøglerne kan nå. Ubiquiti har intet API, der viser fabrics, men en console, som UniFi Independent-nøglen kan se og får "ingen adgang" fra, ligger som regel i en fabric uden nøgle, fx en ny kunde.
- Besked via webhook og mail til direktørerne, en advarsel på Overblik og en liste under UniFi-sites med vejledning. Når fabric-nøglen er lagt på kunden, forsvinder advarslen af sig selv.
- Nye consoles de sidste 14 dage vises under UniFi-sites.

## 0.28.0
- Kalendersynk med Microsoft 365 (Graph) og Google Workspace: ferie, fravær, overarbejde og vagter lægges direkte i medarbejderens egen kalender, og lederen får teamets fravær. Begivenhederne er private.
- Synkroniserer hvert 10. minut og få sekunder efter en ændring. Kun ændrede begivenheder sendes. Slettes en begivenhed i kalenderen, oprettes den igen.
- Hver medarbejder kan slå det fra for sig selv under Min kalender, og så fjernes begivenhederne igen.
- Vejledning til app-registrering hos Microsoft (med RBAC for Applications) og servicekonto hos Google i dokumentationen.

## 0.27.0
- TP-Link Omada: integrationen virker nu via Omada Open API (Omada Cloud eller egen controller 5.9+, Client ID og secret eller API-nøgle på 6.4+). Test forbindelsen viser de sites, klienten kan se.
- Vælg Omada-sitet på kunden under Rediger (og evt. kundens eget Omada ID ved MSP). Enhederne hentes med navn, model, IP, MAC, firmware, opdatering og serienummer.
- Status, oppetid, alarmer og incidents virker som for UniFi, også med planlagt vedligehold (PME).
- Rettet: demo-enheder hos Omada-kunder fik leverandøren Ubiquiti.

## 0.26.0
- Løneksport under Lønudbetaling: godkendte udbetalinger af overarbejde og feriefridage og godkendt fravær i måneden (i arbejdsdage, fx ferie og sygdom) hentes som CSV til lønsystemet.
- Lønarterne sættes selv, så de passer til jeres lønsystem (Danløn, Dataløn, Salary, Proløn, Visma Løn …). Typer uden lønart kommer ikke med. To formater: med overskrifter eller kun tal.
- Medarbejdernummer i lønsystemet sættes på medarbejderen under Løn (kun brugere med rettigheden Løn). Mangler det, vises en advarsel.
- Udbetalingerne kan markeres som udbetalt, når filen hentes. Eksporten logges.

## 0.25.0
- Vidensbase: artikler med kategori, søgeord og formatering (overskrifter, punkter, links og kodeblokke). En artikel kan være intern eller synlig for kunden, og gælde alle kunder eller én kunde. Direktør og support skriver, sælgere kan læse.
- Kundeportalen får "Vejledninger" i menuen, når der er artikler til kunden.
- Sager viser forslag fra vidensbasen ud fra emnet, og en supporter kan skrive en artikel direkte fra sagen (der skrives en intern note på sagen). Kunden ser forslag på sine åbne sager.
- AI-supporten bruger de kundesynlige artikler, der passer til spørgsmålet, i sine svar og henviser til dem.
- Nye installationer får tre eksempelartikler.

## 0.24.0
- Tilbud til projekt og ordre: et accepteret tilbud kan med ét klik blive til et projekt (PRJ) med en opgave pr. linje, budget i kroner (engangsbeløbet) og timer (linjer om arbejde, installation og opsætning), og til en ordre på udstyret.
- Ordren kobles til webshoppens varer, når navn eller model passer, og trækker fra lageret. Når ordren markeres som leveret, kommer udstyret på kundens garantiliste og med på næste faktura, som før.
- Tilbuddet viser bagefter links til projektet og ordren.

## 0.23.0
- Dinero: fakturakladder sendes direkte til Dinero via API'et, én ad gangen eller alle på én gang. Kunden findes i Dinero ud fra CVR, e-mail eller navn, ellers oprettes den. Vælg salgskonto, og om fakturaerne bogføres med det samme eller lægges som kladder i Dinero. Test forbindelsen under Indstillinger → Integrationer.
- Abonnementer: licenser og aftaler kan markeres "Faktureres via portalen". Salgsprisen kommer så med på fakturakladden forud for hver ny periode.
- Tid fra sager vises med sagens nummer og titel på fakturaen.
- Rettet: tid og materialer, der blev registreret efter månedens kladde var lavet, kom aldrig med. Nu kommer al ikke-faktureret tid med, og nye kladder i samme måned lægges på den åbne kladde (driften faktureres kun én gang). Bemærk, at den første kørsel derfor også tager gammel, ikke-faktureret tid med.
- Sprog: flere tekster oversat, og korte mønstre oversætter ikke længere kunders egne tekster ved en fejl.

## 0.22.0
- Sprogvalg: portalen kan nu vises på engelsk. Skift mellem DA og EN nederst i menuen, på login-siden og på den offentlige hjemmeside. Valget huskes på brugeren.
- Standardsproget sættes under Indstillinger → Firma og priser.
- Oversættelsen sker på vej ud af serveren ud fra en ordbog (app/src/i18n/en.txt), så nye tekster kan tilføjes dér uden at røre skabelonerne. Kunders og brugeres egne tekster oversættes ikke.
- Mails, PDF-rapporter og iCal-feeds er stadig på dansk.

## 0.21.0
- Zabbix: aktive problemer hentes via API'et (API-token, Zabbix 6.4 eller nyere, ældre værtsgrupper understøttes også) og bliver til alarmer og incidents på den rigtige kunde. Når Zabbix løser problemet, løses alarmen, og der skrives på sagen.
- SolarWinds Orion: aktive alarmer hentes via SWIS REST API (port 17774) på samme måde.
- Kunden findes automatisk: i Zabbix ud fra tagget customer eller kunde, ud fra værtsgruppen eller værtens navn. I Orion ud fra en custom property på noden (standard Customer) eller nodens navn. Det skal matche kundens navn eller forkortelse, eller du kan skrive en liste, fx "Kunder/Bager = BHA".
- Vælg mindste alvor, og hvor ofte der hentes. Test forbindelsen viser, hvor mange problemer der er, og hvilke der ikke kunne kobles til en kunde.

## 0.20.0
- Overvågning: under hver kunde (fanen Overvågning) kan du oprette checks, og menuen Overvågning samler problemer og prober på tværs af kunder.
  - Checktyper: ping, TCP-port, HTTP(S) og API (statuskode, skal/må ikke indeholde, regex-webscrape med tal, JSON-sti, headere og body samt SSL-certifikatets udløb), DNS og SNMP v1, v2c og v3 (hent én værdi, gennemløb en tabel med sum, gennemsnit, min, maks eller antal, og procent af to OID'er).
  - Skabeloner, der virker ud af boksen: ping, hjemmeside, API, webscrape, oppetid og CPU, porte på switche, printer-toner og sidetæller, UPS (UPS-MIB og APC), Synology (system, temperatur, diske og RAID) og QNAP (temperatur og diske). Egen OID kan også bruges.
  - Grænser for advarsel og kritisk (over eller under), tilstandsværdier (fx 1 = ok, 2 = kritisk) og antal fejl i træk før alarm.
  - Test et check, før det gemmes, og se forløbet over 24 timer, 7 dage eller 30 dage på checkets egen side.
- Kritiske checks giver en alarm og en incident, ligesom UniFi-alarmer. Når checket er ok igen, løses alarmen, og der skrives på sagen. Udstyr i planlagt vedligehold (PME) giver ingen alarm.
- Prober: et lille program hos kunden, som installeres med én Docker-kommando (fx på en Raspberry Pi).
  - Proben henter sine checks fra portalen og sender resultaterne tilbage. Den laver kun udgående forbindelser og opdaterer sig selv ved genstart.
  - Overlappende IP-net hos to kunder blandes aldrig sammen, fordi hvert check hører til én kunde og én probe.
  - En probe, der ikke har meldt sig i 5 minutter, giver en alarm. Nøglen kan fornys.
- Fanen med Protect-kameraer under kunden hedder nu Kameraer.

## 0.19.0
- Statusbeskeder (menuen under Alarmer og PME): fortæl kunderne om driftsforstyrrelser, fx når en internetudbyder er nede. En besked kan gælde én, flere eller alle kunder, have en alvor (information, delvis forstyrrelse eller nedbrud) og følges op med opdateringer (undersøger, årsagen er fundet, overvåger, løst). Hver besked og opdatering kan sendes på mail til kunderne.
- Statusside for kunderne under Status i portalen: samlet status, aktive beskeder, planlagt vedligehold, oppetid de seneste 90 dage, udstyr og tidligere hændelser. Aktive beskeder vises også øverst på kundens forside.
- Delt link: under kunden kan I lave et hemmeligt link til statussiden, som kunden kan dele med sine medarbejdere uden login. Linket kan fornys eller slås fra.

## 0.18.0
- Teamets fravær viser nu en liste over alle de medarbejdere, du godkender for, med deres ferieønsker, afdeling og resterende feriedage. Medarbejdere uden ønsker står nederst med deres godkendte ferie.
- Godkend eller afvis ønsker ét ad gangen, eller vælg flere og klik Godkend valgte.
- Bemanding: hvert ønske tjekkes mod resten af afdelingen. Rød "Tom afdeling" betyder, at afdelingen står uden nogen de dage, hvis ønsket godkendes. Gul "Risiko" betyder, at den bliver tom, hvis andre ventende ønsker også godkendes. Ønsker, der tømmer en afdeling, er ikke valgt på forhånd.
- Tjekket gælder kun afdelinger med mere end én medarbejder, og det tager højde for arbejdsdage, helligdage og alle typer fravær.
- Oversigten "Hvem er væk de næste 4 uger" har fået en række, der viser dage, hvor en afdeling står tom.

## 0.17.0
- Månedsrapporten kan hentes som en rigtig PDF (knappen Hent PDF), både af jer og af kunden i portalen. PDF'en viser oppetid samlet og pr. enhed, hændelser, sager med SLA og det, der snart udløber (garanti, licenser og aftaler).
- Send rapporten til kunden med ét klik fra rapporten.
- Automatisk udsendelse: slå "Send månedsrapporten som PDF" til på kunden og "Send månedsrapporter automatisk" under Indstillinger. Så får kunden sidste måneds rapport den 1. kl. 8.
- Rettet: status på gamle projektsager blev vist på engelsk.

## 0.16.0
- Ubrugte feriefridage lægges automatisk i lønkørslen, når perioden slutter (31/8 eller 31/12 efter indstillingen) eller når en medarbejder fratræder. Det gælder kun medarbejdere med månedsløn, og månedslønnen kan kun ses og rettes af roller med lønrettighed (HR og direktør).
- En feriefridag er værd månedslønnen divideret med 21,67 (dagslønnen). Tallet kan ændres under Indstillinger, så det passer til overenskomsten.
- Starter eller fratræder man midt i perioden, udbetales dagene forholdsmæssigt, afrundet til halve dage.
- Lønudbetaling viser nu både overarbejde og feriefridage, og dem med lønrettighed får en mail, når der er feriefridage til udbetaling. Medarbejderen kan se udbetalingen under Min kalender.
- Kun perioder, der slutter efter opdateringen, udbetales, så tidligere år ikke kommer med igen.

## 0.15.0
- Ingen SLA: Direktøren kan markere en kunde som "Ingen SLA" under Rediger kunde. Det er til kunder, der ikke betaler for drift. Deres sager får ingen svar- eller løsningstider, og der er ingen oppetidsgaranti. Alarmer og sager kommer stadig. Ændringen gælder også kundens åbne sager. Kunden kan se "Uden SLA" i portalen.
- Licenser, abonnementer, domæner, certifikater og aftaler kan registreres under kunden (fanen Garanti og licenser) med udløbsdato, fornyelsesperiode, antal, kost- og salgspris.
- Ny side, Udløb, samler alt, der udløber, på tværs af kunder, inklusive garanti og serviceaftaler på produkter. En knap fornyer en periode frem.
- Hver morgen kl. 7 sendes én samlet mail om det, der når advarselsgrænsen, 30 dage, 7 dage eller udløb. Modtagerne vælges under Indstillinger → Udløbsadvarsler. Det, der er sat til at fornyes automatisk, rykkes selv frem.
- Kunden kan få en mail, når en licens eller aftale nærmer sig udløb, og kan se sine licenser i portalen (uden priser).
- Overblikket viser nu alt, der udløber snart, ikke kun garanti.

## 0.14.0
- Abonnér på Min kalender i Outlook, Google Kalender eller på telefonen. Kalenderen viser ferie og fravær, overarbejde og vagter og opdaterer sig selv. Det, der afventer godkendelse, står som foreløbigt.
- Ledere får også en kalender med deres medarbejderes godkendte fravær.
- Adressen er personlig og kan nulstilles under Min kalender, hvis den er delt ved en fejl. Sæt Offentlig adresse under Indstillinger, så adressen peger på det domæne, kalenderen hentes fra.

## 0.13.0
- Automatisk backup hver nat (Admin → Indstillinger → Backup). Den tager databasen, uploads, medarbejderdokumenter og hjemmesidens billeder i én .tar.gz-fil. Du vælger tidspunktet og hvor mange backups der gemmes, og kan tage en backup med det samme og hente den ned.
- Backups kan også kopieres til en anden mappe, fx /share/msp-backup, så Home Assistants egen backup eller en netværksmappe får dem med. Add-on'et har nu adgang til /share.
- Krav om to-faktor-login for alle medarbejdere (Indstillinger → Sikkerhed). Medarbejdere uden 2FA sendes til deres profil for at slå det til, før de kan bruge portalen. Kunder påvirkes ikke. Kravet kan kun slås til, når du selv har 2FA, så du ikke låser dig ude.

## 0.12.0
- Hjemmesiden kan redigeres under Admin → Hjemmeside. Opret flere sider, som vises i menuen øverst, vælg rækkefølgen, og gem nye sider som kladde, indtil de er klar.
- Hver side bygges af blokke: topbillede, tekst, tekst og billede, billede, kort i kolonner, knap, pakker og priser samt kontaktformular. Blokkene kan flyttes op og ned og fjernes.
- Upload billeder (PNG, JPG, WebP eller GIF, op til 8 MB) til blokkene og et logo til toppen af siden.
- Tekst kan formateres med **fed**, *kursiv*, links og punktlister.
- Den nuværende forside bliver til den første side, så intet ændrer sig, før du retter den.
- Ny rettighed "Hjemmeside", så andre end administratoren kan få lov at rette siden. Administrator-rollen får nu automatisk nye rettigheder ved opdateringer.
- Menuen på hjemmesiden folder sammen på mobil.

## 0.11.2
- Min kalender samler nu alt om ens egen ferie og fravær: ferieårs-boksene, feriefridage, overførsel af feriedage, mine anmodninger, overførsler og kommende helligdage. Den lille ferieoversigt i siden er fjernet, så tallene kun står ét sted.
- Fravær og ferie hedder nu Teamets fravær og er kun for ledere: anmodninger til godkendelse, hvem der er væk de næste 4 uger, og kommende fravær. Medarbejdere uden team sendes til Min kalender.
- En leder, der åbner en medarbejders kalender, ser også medarbejderens ferieår og anmodninger.

## 0.11.1
- Normtid: 37 timer fordeles som 7,5 timer mandag til torsdag og 7 timer fredag. Andre timetal fordeles i hele halve timer, og resten lægges på den sidste arbejdsdag.
- Ferie optjenes med 2,08 dag pr. måned, og et helt ferieår giver de fulde 25 dage.
- Kunder får en unik forkortelse på 3 bogstaver ud fra navnet (fx Bager Hansen ApS → BHA). Den foreslås, når kunden oprettes, kan rettes, og eksisterende kunder får en automatisk. Kundelisten kan søges på forkortelsen.
- Statistik: vælg en kunde i et søgefelt med navn eller forkortelse.
- Enheder kan tilføjes manuelt under kunden, også fra andre producenter, med type, producent, model, serienummer, MAC, IP, placering og noter. Manuelle enheder overvåges ikke.
- Serienummer på alle enheder. UniFi Site Manager API'et har ikke noget serienummerfelt, så for Ubiquiti-udstyr udfyldes det ud fra MAC-adressen, som Ubiquiti bruger som serienummer. Det kan rettes.

## 0.11.0
- Roller og rettigheder: adgang styres nu af roller, ikke af titel eller afdeling. En rolle er et sæt områder (Ledelse, Support, Salg, HR) og rettigheder (Indstillinger og integrationer, Fakturering, Adgangslog, Roller og LDAP, Slette brugere, Altid netværksadgang, Slette tid, Løn). En medarbejder kan have flere roller.
- Indbyggede roller: Administrator (alt), Direktør (ledelse, fakturering, løn og netværk, men ingen indstillinger, adgangslog eller roller), HR, Supporter og Sælger. Ved opdatering bliver eksisterende direktører til Administrator, så ingen mister adgang.
- Ny side Roller og AD under Admin: opret og ret roller, se hvem der har dem, og kobl roller til AD-grupper. Administrator-rollen kan ikke miste rettigheder, og portalen sikrer, at der altid er mindst én aktiv bruger, der kan rette roller.
- Roller vælges med afkrydsning på medarbejderen. Man kan kun give roller uden rettigheder, man ikke selv har, og kan ikke rette brugere, der har flere rettigheder end en selv. Ingen kan ændre sine egne roller.
- Medarbejdere uden roller har kun de personlige sider: kalender, ugeseddel, fravær, vagtplan og organisation.
- Lønfelter og Lønudbetaling kræver rettigheden Løn.
- Login med Active Directory / LDAP (valgfrit): medarbejdere logger ind med AD-brugernavn eller e-mail, rollerne sættes ud fra AD-grupper (også indlejrede grupper) ved hvert login, og nye medarbejdere oprettes automatisk. Brugere uden en koblet gruppe og deaktiverede AD-brugere afvises. Lokale brugere og kunder logger fortsat ind lokalt, også hvis AD er nede. Med knap til at teste forbindelsen og se en brugers grupper og roller.
- Feriefridage følger nu deres egen periode og vises for sig. Standard er ferieåret (1/9–31/8). Kan sættes til kalenderåret under Indstillinger, hvis overenskomsten eller personalepolitikken siger det.

## 0.10.1
- Aktive alarmer opretter automatisk en incident med høj prioritet (kritisk for gateway, NVR og controller). Kommer der en ny alarm på samme enhed, mens sagen er åben, lægges den på samme sag. Eksisterende åbne alarmer får også en sag.
- Sættes udstyret i PME, lukkes alarmen og incidenten automatisk, og sagen tæller ikke i SLA. Det gælder både PME fra kunden, fra udstyrslisten og fra sagen.
- Ny knap på alarm-sager: "Sæt i PME og luk sagen", som vælger enheden og et vindue fra nu.
- Når enheden kommer online igen, skrives det på sagen. Sagen lukkes ikke af sig selv, så I kan nå at finde årsagen.
- Alarmer viser deres sag på Alarmer og PME og på Overblik.

## 0.10.0
- Min kalender: en personlig månedskalender med ferie, feriefri, afspadsering, sygdom, overarbejde, vagter og helligdage. Herfra søger man ferie og fri, registrerer overarbejde og beder om udbetaling. Kun medarbejderen selv og den nærmeste leder kan se kalenderen.
- Overarbejde registreres med dato og tidsrum og godkendes af nærmeste leder. De første 3 timers overarbejde på en dag giver +50 %, resten +100 %. Til afspadsering tæller en time med +50 % som 1,5 time og en time med +100 % som 2 timer.
- Afspadseringssaldo: optjent, afventer, afspadseret og udbetalt. Afspadsering søges som fravær og trækkes fra saldoen.
- Anmod om udbetaling af overarbejde. Nærmeste leder godkender, og så havner den under Lønudbetaling hos HR og direktøren, som markerer den udbetalt.
- Løn på medarbejderen (månedsløn og/eller timeløn, ellers månedsløn / 160,33). Kun HR og direktøren kan rette den, og kun medarbejderen selv, HR og direktøren ser beløb.

## 0.9.1
- Ferieregnskab efter ferieloven: ferien optjenes med 2,08 dag pr. måned (1/12 af medarbejderens feriedage) og kan bruges fra måneden efter. Hvert ferieår optjenes 1/9–31/8 og kan holdes til og med 31/12 året efter.
- To bokse på Fravær og ferie: det gamle ferieår, der skal bruges inden 31. december, og det nye. Hver boks viser optjent, afholdt, planlagt, afventer, overført og hvad der er tilbage, og advarer om dage der bortfalder. Ferie trækkes fra det ældste ferieår først. Forskud vises.
- Anmod om at flytte op til 5 feriedage til næste ferieår. Nærmeste leder eller direktøren godkender.
- Feriefridage pr. medarbejder ud over feriedagene. De sættes på medarbejderens profil og bruges med typen Feriefridag.
- Danske helligdage og firmaets fridage (grundlovsdag, juleaftensdag og nytårsaftensdag, kan slås fra under Indstillinger) trækker ikke feriedage. Formularen viser med det samme, hvor mange dage en periode trækker, og hvilke helligdage der ligger i den. Liste over kommende helligdage.

## 0.9.0
- Statistik for kunder: sager og timer pr. måned med graf og en tendens (de seneste 3 måneder mod de 3 før), sagstyper, timer pr. sag og fakturerbar andel. Klik på en kunde for at se, hvem der bruger tiden, og hvilke sager der tog mest tid.
- Statistik for medarbejdere: timer denne og sidste uge mod normen, hvilke dage der mangler, timer i perioden med tendens, fakturerbar andel og lukkede og åbne sager.
- Ugeseddel: normtid pr. medarbejder (standard 37 timer på 5 dage), dage der mangler eller har for lidt, helligdage og godkendt fravær tæller som udfyldt. Kundetid og intern tid (møder, kursus, administration osv.) registreres direkte fra ugesedlen. Ledere, HR og direktøren ser hele teamets ugesedler.
- Fravær og ferie: ferie, feriefridage, afspadsering, kursus og fri søges og godkendes af nærmeste leder eller direktøren. Sygdom og barns 1. sygedag meldes uden godkendelse. Feriesaldo for ferieåret, kalender over hvem der er væk, og mail til leder og medarbejder, når mail er slået til.
- Vagtplan for afdelinger med vagtordning: hvem er på vagt nu, kommende vagter og gentagne ugevagter. Lægges af afdelingens leder, HR eller direktøren.
- Afdelinger med leder, arbejdsområde og underafdelinger. Oprettes af direktøren eller HR, eller man sender en anmodning til HR, som opretter afdelingen med ét klik.
- Organisationsdiagram, der genereres ud fra afdelinger og ledere. Alle refererer opad, indtil de når direktøren. Man kan vælge en anden leder på medarbejderen.
- Ny rolle HR: medarbejdere (ikke direktører), dokumenter, afdelinger, ugesedler, fravær og vagter. Ingen adgang til kunder, sager eller netværk.
- Ledere (dem der leder en afdeling) ser statistik, ugesedler og fravær for deres egne medarbejdere.

## 0.8.0
- E-mail via SMTP: kunden får mail, når I svarer i en sag, når status skifter (fx løst eller afventer kunde), og når en change skal godkendes. Interne noter sendes aldrig.
- Svar på mails lander i den rigtige sag: portalen henter mails via IMAP og genkender sagen på mailens tråd eller på sagsnummeret i emnet, fx [INC-12]. Citeret tekst fjernes. En løst incident åbnes igen, når kunden svarer.
- Kun afsendere, der hører til kunden, kan skrive i sagen. Autosvar og portalens egne mails ignoreres.
- Ny mail fra en kendt kunde bliver en ny incident. Mail fra ukendte afsendere havner under Henvendelser.
- Den ansvarlige (eller direktøren) får mail, når kunden svarer.
- Opsætning under Indstillinger → Integrationer → E-mail med test af forbindelsen, "Hent svar nu" og en mail-log. Ny indstilling: portalens offentlige adresse til links i mails.

## 0.7.0
- Supportsager er nu "Sager" med tre typer: incident, change og projekt. Fælles liste med faner, søgning (fx CHG-12), filtre og "+ Incident", "+ Change" og "+ Projekt".
- Change: type (standard, normal, akut), risiko, servicevindue, påvirkning, plan og rollback. Kunden godkender eller afviser i portalen, eller du registrerer en godkendelse givet på telefon eller mail. En change kan ikke sættes i gang uden godkendelse.
- Projekt: opgaver med ansvarlig og frist, fremdrift, deadline og timebudget med advarsel, når budgettet er overskredet. Kunden kan følge projektet i portalen.
- En incident kan laves om til en change, og sagerne linkes sammen.
- Planlagt vedligehold (PME): vælg udstyr på kunden og sæt det i PME, nu eller planlagt, med eller uden en sag. Udfald i vinduet tæller ikke i oppetid og SLA, og der sendes ingen alarmer. Vinduer kan afsluttes før tid. Er udstyret stadig nede efter vinduet, kommer alarmen.
- Ny side "Alarmer og PME" med aktive alarmer, udstyr der er nede, udstyr i PME lige nu, planlagt PME og kommende changes.
- Kundeportalen viser changes, der venter på godkendelse, planlagt vedligehold og projekter.

## 0.6.0
- Kundegrupper: opret, omdøb, flyt op/ned og slet grupper. Grupperne kan foldes sammen på kundelisten, og browseren husker, hvilke der er lukket. Kunder flyttes med en rullemenu i listen eller under Rediger.
- Internetmåling (MTR) mod kundens gateway, som PingPlotter: graf over svartid og pakketab (6 timer, 24 timer, 7 dage) og en tabel pr. hop. Klik på et punkt i grafen for at se vejen på det tidspunkt. "Kør MTR nu"-knap.
- Gatewayens offentlige IP hentes fra UniFi og kan rettes manuelt. Intervallet sættes under Indstillinger → UniFi (0 = fra). Målinger gemmes i 14 dage.
- UniFi-sites åbner med det samme: data fra UniFi hentes i baggrunden ved hver synkronisering og gemmes. "Hent nu" og "Hent live" henter friske data.
- Direktøren kan slette tidsregistreringer og materialer, så længe de ikke er faktureret. Sletningen logges.

## 0.5.0
- UniFi Protect: kameraer, optagere (NVR) og andre Protect-enheder hentes med i synkroniseringen og holdes adskilt fra netværket. Et site kan have begge dele.
- Ny fane "Overvågning" på kunden med kameraer, status, Protect-version og stillbilleder på klik. Stillbilleder kræver samme adgang som netværket og logges i kundens adgangslog.
- "Åbn Protect"-knap, der åbner consolens Protect i unifi.ui.com.
- Kundeportalen viser kunders kameraer med status og stillbillede.
- Site-listen viser, hvilke sites der har Protect, og hvor mange kameraer der er online.
- Kamera offline giver alarm som andre enheder.

## 0.4.0
- Ny side "UniFi-sites" med alle sites, som API-nøglerne kan se (fælles nøgle og kunders fabric-nøgler), med enheder, klienter og hvilken kunde de hører til.
- Opret en kunde direkte fra et site, eller knyt sitet til en eksisterende kunde. Enhederne hentes med det samme.
- Klik på et site for at se enhederne live: model, IP, MAC, firmware og status.
- Kunde-fanen "Enheder" har knap til live-visning eller til at knytte kunden til et site.
- Knapper til at oprette nyt (sager, produkter, dokumenter, varer) sidder nu øverst til højre over tabellen.

## 0.3.0
- Webshop, der kan åbnes og lukkes: varer med pris, lager og garanti, kurv, bestilling og prisforespørgsel.
- Ordrer med status. Leveret udstyr kommer på kundens garantiliste og ved faktura på næste faktura. Annullering lægger varer tilbage på lager.
- Ordre kan laves om til tilbud eller ny kunde.
- Priser kan skjules på forsiden og i webshoppen. Kunder, der er logget ind, ser altid priser.
- UniFi-nøgle pr. kunde til sites i en fabric. Synkroniseringen bruger kundens egen nøgle.

## 0.2.0
- Integrationer (UniFi, AI, Dinero, Omada, webhook) kan rettes og testes under Indstillinger. AI kan slås fra.
- Medarbejdere og Kundelogins er nu adskilte sider med søgning og filtre.
- Brugerprofil med stamdata, unikke initialer, adgangskode, 2FA, låsning, sessioner og teknisk fane med hændelseslog og GDPR-eksport.
- Ansættelsesdokumenter, som medarbejderen kan se under Min profil.
- Fratrædelsesdato: adgang lukkes automatisk, og bruger og dokumenter slettes 2 år efter.
- Midlertidige adgangskoder skal skiftes ved første login. Kontoen låses efter 5 forkerte forsøg.

## 0.1.2
- Retter CSRF-fejl ved login: cookies sættes nu som sikre automatisk, når forbindelsen er HTTPS, så login også virker på http://ip:8742.

## 0.1.1
- Retter build-fejl: better-sqlite3 kompileres nu med python3, make og g++ i et separat byggetrin.

## 0.1.0
- Første version som Home Assistant app (add-on).
