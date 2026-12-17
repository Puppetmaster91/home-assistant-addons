## 1.0.1
- Rettet: bygget fejlede, fordi ttyd ikke findes i Debian bookworm. Den statiske ttyd 1.7.7 hentes nu fra projektets GitHub og tjekkes med SHA-256.

## 1.0.0
- Første udgave: Proton Mail Bridge v3.27.2 bygget fra Protons kildekode, uden skærm.
- Log ind fra Home Assistant via "Åbn web-UI" (bridgens kommandolinje i browseren, kun via Home Assistants login).
- IMAP på port 143 og SMTP på port 25 for andre add-ons, og 1143/1025 på Home Assistants IP for netværket.
- Login og nøglering gemmes under /data og kommer med i backup.
