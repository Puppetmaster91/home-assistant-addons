// Læser indstillingerne fra Home Assistant (/data/options.json) og starter portalen.
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');

const DATA = process.env.DATA_DIR || '/data';
let o = {};
try { o = JSON.parse(fs.readFileSync(path.join(DATA, 'options.json'), 'utf8')); }
catch (e) { console.warn('Kunne ikke læse options.json, bruger standardværdier:', e.message); }

const map = {
  admin_email: 'ADMIN_EMAIL', admin_password: 'ADMIN_PASSWORD', cookie_secure: 'COOKIE_SECURE', seed_demo: 'SEED_DEMO',
  unifi_api_key: 'UNIFI_API_KEY', sync_interval_minutes: 'SYNC_INTERVAL_MINUTES', anthropic_api_key: 'ANTHROPIC_API_KEY', ai_model: 'AI_MODEL',
  alert_webhook_url: 'ALERT_WEBHOOK_URL', dinero_client_id: 'DINERO_CLIENT_ID', dinero_api_key: 'DINERO_API_KEY', dinero_org_id: 'DINERO_ORG_ID',
  max_upload_mb: 'MAX_UPLOAD_MB', vault_key_file: 'VAULT_KEY_FILE',
};
for (const [k, env] of Object.entries(map)) if (o[k] !== undefined && o[k] !== null && o[k] !== '') process.env[env] = String(o[k]);

// Fast session-nøgle, så brugere ikke logges ud ved hver genstart
const secretFile = path.join(DATA, '.session_secret');
if (!fs.existsSync(secretFile)) fs.writeFileSync(secretFile, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
process.env.SESSION_SECRET = fs.readFileSync(secretFile, 'utf8').trim();

require('./src/server.js');
