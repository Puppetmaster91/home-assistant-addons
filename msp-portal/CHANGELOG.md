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
