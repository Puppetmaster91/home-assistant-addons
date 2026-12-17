# Proton Bridge

Proton Mail har ingen almindelig IMAP-server. Proton Bridge logger ind på din Proton-konto og giver en lokal IMAP- og SMTP-server, som mailprogrammer og MSP-portalen kan bruge.

## Første start

Første installation bygger bridgen fra kildekoden. Det tager et par minutter på en almindelig pc og op til en halv time på en Raspberry Pi. Den skal have mindst 2 GB RAM under bygningen.

1. Installer og start add-on'et.
2. Tryk **Åbn web-UI**. Du ser bridgens kommandolinje (`>>>`).
3. Skriv `login`, og indtast din Proton-adresse, adgangskode og 2FA-kode.
4. Vent til synkroniseringen er færdig, og skriv `info`. Den viser bridgens brugernavn og adgangskode til IMAP og SMTP. Adgangskoden er bridgens egen, ikke din Proton-adgangskode.

Luk bare browserfanen bagefter. Bridgen kører videre, og login gemmes under `/data`, så det overlever genstart og kommer med i backup. Skriv ikke `exit` (så starter bridgen forfra efter 5 sekunder).

Andre nyttige kommandoer: `help`, `list` (konti), `logout`, `change mode` (delt eller separate postkasser for flere adresser).

## Brug fra MSP-portalen

Under Indstillinger → Integrationer → E-mail i portalen:

- IMAP-server: add-on'ets værtsnavn. Det står på add-on'ets Info-side og i loggen, fx `abcd1234-proton-bridge`.
- IMAP-port: 143, IMAP-kryptering: STARTTLS, slå "Acceptér selvsigneret certifikat" til.
- IMAP-bruger og -adgangskode: fra `info`.

Til afsendelse kan du enten bruge Protons SMTP-token (smtp.protonmail.ch, port 587) eller bridgen: SMTP-server = værtsnavnet, port 25, samme bruger og adgangskode, og slå "SMTP: acceptér selvsigneret certifikat" til.

## Fra andre maskiner på netværket

IMAP er også tilgængelig på Home Assistants IP-adresse port 1143 og SMTP på port 1025 (STARTTLS, selvsigneret certifikat). Portene kan ændres eller slås fra under add-on'ets Netværk. Lad bridgens egne porte (1143 og 1025 inde i bridgen) stå uændret.

## Sikkerhed

- Kommandolinjen kan kun åbnes via Home Assistants login (ingress).
- Bridgens nøgle ligger i en gpg-nøglering uden adgangskode under `/data`. Alle med adgang til Home Assistants backups kan derfor læse den. Beskyt dine backups.
- Bridgen opdaterer ikke sig selv. Nye versioner kommer som opdatering af add-on'et.
