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

## Ændring af port
Under **Netværk** i appen kan du skifte værtsporten. Husk at rette den i Nginx Proxy Manager også.

## Overvågning og prober

Under hver kunde, på fanen **Overvågning**, opretter du checks: ping, TCP-port, HTTP(S) og API (statuskode, tekst, regex-webscrape, JSON-sti og SSL-certifikat), DNS og SNMP v1, v2c og v3 (get, walk og procent af to OID'er). Der er skabeloner til printere, UPS'er, Synology, QNAP, switche og hjemmesider, så de fleste checks virker uden opsætning.

Checks mod offentlige adresser kan køre fra portalen. Til udstyr på kundens lokale net opretter du en **probe**. Portalen viser en Docker-kommando, som du kører på en maskine hos kunden (fx en Raspberry Pi med Docker, en NAS eller en server):

```
docker run -d --name msp-probe --restart unless-stopped --network host \
  -e PORTAL=https://portal.dit-domæne.dk -e TOKEN=<nøglen fra portalen> \
  node:22-alpine sh -c 'wget -qO /tmp/i.sh "$PORTAL/probe/install.sh" && sh /tmp/i.sh'
```

- Proben laver kun udgående HTTPS-forbindelser til portalen. Portalen skal derfor kunne nås udefra på adressen under Indstillinger → Portalens offentlige adresse, og stierne `/api/probe/` og `/probe/` skal være åbne i din reverse proxy.
- Proben henter den nyeste version fra portalen, hver gang den starter.
- **Overlappende IP-net:** hvert check hører til én kunde og én probe. Proben henter kun sine egne checks og rapporterer på checkets id, så to kunder med samme net (fx 10.1.0.0/24) blandes aldrig sammen.
- Når et check er kritisk det valgte antal gange i træk, kommer der en alarm og en incident. Udstyr i planlagt vedligehold (PME) giver ingen alarm. Svarer en probe ikke i 5 minutter, kommer der også en alarm.
