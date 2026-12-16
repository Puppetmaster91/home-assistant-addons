// AI-support via Claude API. Uden ANTHROPIC_API_KEY svarer en simpel stub.
const { db } = require('./db');
const { customerStatus, uptime, PACKAGES } = require('./lib');

const MODEL = process.env.AI_MODEL || 'claude-opus-5-5';
let client = null;
if (process.env.ANTHROPIC_API_KEY) {
  const Anthropic = require('@anthropic-ai/sdk');
  client = new Anthropic();
}
const enabled = () => !!client;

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
  if (!client) {
    const last = (history[history.length - 1]?.content || '').toLowerCase();
    let tip = 'Prøv først at genstarte den enhed, der driller (sluk 30 sek., tænd igen).';
    if (last.includes('wifi') || last.includes('trådløs')) tip = 'Prøv at slå WiFi fra og til på din enhed, og glem netværket og forbind igen. Virker det stadig ikke for flere brugere, så opret en supportsag.';
    if (last.includes('langsom') || last.includes('hastighed')) tip = 'Prøv en hastighedstest tæt på routeren via kabel. Er den også langsom der, kan det være din internetforbindelse.';
    return `(Demo-svar: AI er ikke slået til endnu, sæt ANTHROPIC_API_KEY.)\n\n${tip}\n\nHjælper det ikke, så tryk "Opret supportsag", så kigger en supporter på det.`;
  }
  try {
    const res = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 2000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'low' },
      system: SYSTEM + '\n\nKontekst om kunden (kun til dig):\n' + context(customerId),
      messages: history.slice(-20).map((m) => ({ role: m.role, content: m.content })),
    });
    if (res.stop_reason === 'refusal') return 'Det kan jeg desværre ikke hjælpe med her. Opret en supportsag, så hjælper en af os dig.';
    return res.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim() || 'Jeg fik ikke noget svar. Prøv igen.';
  } catch (e) {
    console.error('AI-fejl:', e.message);
    return 'AI-supporten er ikke tilgængelig lige nu. Opret en supportsag, så vender vi tilbage.';
  }
}

module.exports = { reply, enabled, MODEL };
