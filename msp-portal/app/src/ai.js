// AI-support via Claude API. Uden ANTHROPIC_API_KEY svarer en simpel stub.
const { db } = require('./db');
const { customerStatus, uptime, PACKAGES } = require('./lib');

const { cfg } = require('./config');
const Anthropic = require('@anthropic-ai/sdk');
let client = null, clientKey = null;
// Klienten laves på ny, hvis nøglen er ændret i portalen
function getClient() {
  const key = cfg('anthropic_api_key');
  if (!key) return null;
  if (key !== clientKey) { client = new Anthropic({ apiKey: key }); clientKey = key; }
  return client;
}
const on = () => cfg('ai_enabled') !== '0';
const enabled = () => on() && !!cfg('anthropic_api_key');
const model = () => cfg('ai_model') || 'claude-opus-5-5';

function context(customerId) {
  if (!customerId) return 'Brugeren er ikke kunde endnu (besøgende).';
  const c = db.prepare('SELECT * FROM customers WHERE id=?').get(customerId);
  const st = customerStatus(customerId);
  const devs = db.prepare('SELECT name, model, type, status FROM devices WHERE customer_id=?').all(customerId);
  const alerts = db.prepare('SELECT message, created_at FROM alerts WHERE customer_id=? AND resolved_at IS NULL').all(customerId);
  return [
    `Kunde: ${c.name}. Pakke: ${PACKAGES[c.package]}. Udstyr: ${c.vendor === 'omada' ? 'TP-Link Omada' : 'Ubiquiti UniFi'}.`,
    `Status: ${st.online}/${st.total} enheder online. Oppetid 30 dage: ${uptime(customerId) ?? 'ukendt'}%.`,
    `Enheder: ${devs.map((d) => `${d.name} (${d.model}, ${d.type}, ${d.status})`).join('; ')}`,
    alerts.length ? `Aktive alarmer: ${alerts.map((a) => a.message).join('; ')}` : 'Ingen aktive alarmer.',
  ].join('\n');
}

const SYSTEM = `Du er første-linje support for en lille dansk IT/netværks-MSP. Kunderne har primært Ubiquiti UniFi, nogle TP-Link Omada.
Svar kort og venligt på dansk, i almindeligt sprog uden fagjargon. Giv konkrete trin, kunden selv kan prøve (genstart, tjek kabler, glem/genforbind WiFi osv.).
Du kan ikke selv ændre noget på netværket. Hvis problemet ikke løses med enkle trin, eller det handler om sikkerhed, nedbrud for flere brugere, eller ændringer i opsætningen, så anbefal at kunden opretter en supportsag (knappen "Opret supportsag" under chatten).
Lov aldrig priser, tider eller ting på firmaets vegne. Bed aldrig om adgangskoder.`;

async function reply(history, customerId) {
  const client = getClient();
  const lastQ = history.filter((m) => m.role === 'user').slice(-1)[0]?.content || '';
  const KB = require('./kb');
  if (!client) {
    const hit = customerId ? KB.suggest(lastQ, customerId, { portal: true, limit: 1 })[0] : null;
    if (hit) return `(Demo-svar: der er ingen Claude API-nøgle endnu.)\n\nMåske hjælper vejledningen "${hit.title}" under Vejledninger i menuen.\n\nHjælper det ikke, så tryk "Opret supportsag", så kigger en supporter på det.`;
    const last = lastQ.toLowerCase();
    let tip = 'Prøv først at genstarte den enhed, der driller (sluk 30 sek., tænd igen).';
    if (last.includes('wifi') || last.includes('trådløs')) tip = 'Prøv at slå WiFi fra og til på din enhed, og glem netværket og forbind igen. Virker det stadig ikke for flere brugere, så opret en supportsag.';
    if (last.includes('langsom') || last.includes('hastighed')) tip = 'Prøv en hastighedstest tæt på routeren via kabel. Er den også langsom der, kan det være din internetforbindelse.';
    return `(Demo-svar: der er ingen Claude API-nøgle endnu.)\n\n${tip}\n\nHjælper det ikke, så tryk "Opret supportsag", så kigger en supporter på det.`;
  }
  try {
    const res = await client.beta.messages.create({
      model: model(),
      max_tokens: 2000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low' },
      system: SYSTEM + '\n\nKontekst om kunden (kun til dig):\n' + context(customerId)
        + (() => { const k = customerId ? KB.forAi(customerId, lastQ) : ''; return k ? '\n\nRelevante vejledninger fra vores vidensbase (kunden kan se dem under Vejledninger; brug dem, når de passer):\n' + k : ''; })(),
      messages: history.slice(-20).map((m) => ({ role: m.role, content: m.content })),
    });
    if (res.stop_reason === 'refusal') return 'Det kan jeg desværre ikke hjælpe med her. Opret en supportsag, så hjælper en af os dig.';
    return res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim() || 'Jeg fik ikke noget svar. Prøv igen.';
  } catch (e) {
    console.error('AI-fejl:', e.message);
    return 'AI-supporten er ikke tilgængelig lige nu. Opret en supportsag, så vender vi tilbage.';
  }
}

module.exports = { reply, enabled, on, model };
