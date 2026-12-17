# Puppetmaster Home Assistant Add-ons !WORK IN PROGRESS!

This is a collection of custom Home Assistant add-ons. Currently includes:

## 🔹 Bluesky PDS

Run your own [Bluesky Personal Data Server (PDS)](https://github.com/bluesky-social/pds) as a Home Assistant add-on.

### Features
- Open-source federated social network backend
- Fully configurable
- Works with external PostgreSQL

> This is intended for advanced users.

## 🔹 MSP-portal

Customer portal for running UniFi and Omada networks for small businesses (Danish UI): device status and uptime, support tickets with SLA, time-limited support access, warranty tracking, documentation with Visio preview, quotes and Dinero invoicing.

- Runs on port 8742. Put it behind a reverse proxy with HTTPS, for example Nginx Proxy Manager.
- Data is stored in SQLite in the app's `/data` and is included in Home Assistant backups.

## 🔹 Proton Bridge

Headless Proton Mail Bridge (built from Proton's official source), so other add-ons such as MSP-portal can read and send Proton mail over IMAP and SMTP. Log in from Home Assistant with "Open Web UI".

## ℹ️ Installation

1. Add this repo to Home Assistant: https://github.com/Puppetmaster91/home-assistant-addons
2. Install from Add-on Store


## License

MIT
