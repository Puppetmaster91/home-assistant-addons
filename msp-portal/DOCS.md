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
