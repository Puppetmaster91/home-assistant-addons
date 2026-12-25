// Notifikationer i appen (se src/webpush.js). Tilstanden på denne enhed vises i kortet #push (partials/pushcard.ejs), hvis det er på siden.
(() => {
  const card = document.getElementById('push'), $ = (k) => card?.querySelector(`[data-p="${k}"]`);
  const show = (k) => { if (!card) return; if (k === 'on' && card.dataset.hide) { card.hidden = true; return; } card.hidden = false; card.querySelectorAll('[data-s]').forEach((e) => { e.hidden = e.dataset.s !== k; }); };
  if (!window.isSecureContext || !('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) { show('no'); return; }
  const post = async (path, body) => {
    const token = (await (await fetch('/csrf', { cache: 'no-store' })).json()).token;
    const r = await fetch('/push/' + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': token }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(r.status);
    return r.json();
  };
  const b64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  // Telefonens svar kan udeblive helt (skjult spørgsmål om tilladelse, Google Play-tjenester), så hvert trin har en tidsgrænse
  const limit = (p, ms) => Promise.race([p, new Promise((ok, no) => { setTimeout(() => no(new Error('timeout')), ms); })]);
  const worker = async () => {
    const reg = await limit(navigator.serviceWorker.register('/sw.js'), 15e3);
    return reg.active ? reg : limit(navigator.serviceWorker.ready, 15e3);
  };
  const current = async () => (await worker()).pushManager.getSubscription();
  // Fortæl portalen, at enheden stadig er i brug (højst hvert 10. minut uden for kortet)
  const check = async () => {
    if (Notification.permission === 'denied') { show('denied'); return; }
    const s = await limit(current(), 10e3); // også ved 'default': siden får ikke altid at vide, at Android har givet lov
    if (!s) { show('off'); return; }
    if (!card && Date.now() - Number(sessionStorage.getItem('push-seen') || 0) < 6e5) return;
    const r = await post('seen', { endpoint: s.endpoint }); sessionStorage.setItem('push-seen', Date.now());
    show(r.on ? 'on' : 'off');
  };
  let step = '';
  const samsung = /SamsungBrowser/.test(navigator.userAgent); // appen fra Samsung Internet kan mangle spørgsmålet om tilladelse
  const standalone = matchMedia('(display-mode: standalone)').matches;
  const at = (k) => { step = k; card.querySelectorAll('[data-step]').forEach((e) => { e.hidden = e.dataset.step !== k; }); };
  // Forklaring til trinnet på skærmen; årsagen vises også i aktivitetsloggen
  const fail = (e) => {
    const k = step, why = `${e?.name && e.name !== 'Error' ? e.name + ': ' : ''}${e?.message || e || ''}`.slice(0, 200);
    at(''); const f = $('fail'); f.hidden = false;
    f.querySelectorAll('[data-why]').forEach((x) => { x.hidden = x.dataset.why !== (['ask', 'phone'].includes(k) && samsung ? 'samsung' : k === 'ask' ? (standalone ? 'app' : 'ask') : ['worker', 'phone'].includes(k) ? k : 'save'); });
    $('detail').textContent = `${why} · ${Notification.permission} · ${standalone ? 'app' : 'browser'}${samsung ? ' · Samsung Internet' : ''}`;
    post('problem', { step: k, error: why, permission: `${Notification.permission}, ${standalone ? 'app' : 'browser'}` }).catch(() => {});
  };
  // Som installeret app på Android bruger Chrome appens egen tilladelse, og de to måder at spørge på kan være uenige.
  // Svaret kan også komme fra indstillingerne, mens spørgsmålet står åbent
  const state = async () => {
    if (Notification.permission !== 'default') return Notification.permission;
    try { const q = (await limit(navigator.permissions.query({ name: 'notifications' }), 2e3)).state; return q === 'prompt' ? 'default' : q; } catch { return 'default'; }
  };
  const ask = async () => {
    const p = await state(); if (p !== 'default') return p;
    let t; const changed = new Promise((ok) => { t = setInterval(async () => { if (await state() !== 'default') ok(); }, 500); });
    try { await limit(Promise.race([Notification.requestPermission(), changed]), 45e3); } finally { clearInterval(t); }
    return state();
  };
  const join = async (reg) => {
    const key = card.dataset.key; let s = await limit(reg.pushManager.getSubscription(), 10e3);
    if (s && (!s.options.applicationServerKey || b64(s.options.applicationServerKey) !== key)) { await s.unsubscribe(); s = null; } // portalen har fået en ny nøgle
    return s || limit(reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) }), 25e3);
  };
  $('on')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget; btn.disabled = true; $('fail').hidden = true;
    try {
      at('ask'); let p = null, first = null;
      try { p = await ask(); } catch (err) { first = err; }
      if (p === 'denied') { at(''); show('denied'); return; }
      // Intet svar: prøv at tilmelde alligevel, for tilladelsen kan være givet i Android, uden at siden har fået det at vide
      if (first) { try { await join(await worker()); p = 'granted'; } catch { throw first; } }
      if (p !== 'granted') throw new Error('dismissed');
      at('worker'); let reg = await worker(), s;
      at('phone');
      try { s = await join(reg); } catch { await reg.unregister(); reg = await worker(); s = await join(reg); } // én gang til med en frisk service worker
      at('save'); await limit(post('on', s.toJSON()), 20e3);
      if (card.dataset.hide) location.href = '/profile#push'; else location.reload();
    } catch (err) { fail(err); } finally { btn.disabled = false; }
  });
  $('off')?.addEventListener('click', async () => {
    try { at('save'); const s = await current(); if (s) { await post('off', { endpoint: s.endpoint }); await s.unsubscribe(); } location.reload(); } catch (err) { fail(err); }
  });
  check().catch(() => { if (card) show('off'); });
})();
