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
  const current = async () => (await navigator.serviceWorker.ready).pushManager.getSubscription();
  // Fortæl portalen, at enheden stadig er i brug (højst hvert 10. minut uden for kortet)
  const check = async () => {
    if (Notification.permission === 'denied') { show('denied'); return; }
    const s = Notification.permission === 'granted' ? await current() : null;
    if (!s) { show('off'); return; }
    if (!card && Date.now() - Number(sessionStorage.getItem('push-seen') || 0) < 6e5) return;
    const r = await post('seen', { endpoint: s.endpoint }); sessionStorage.setItem('push-seen', Date.now());
    show(r.on ? 'on' : 'off');
  };
  const fail = () => { $('fail').hidden = false; };
  $('on')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget; btn.disabled = true; $('fail').hidden = true;
    try {
      if (await Notification.requestPermission() !== 'granted') { show(Notification.permission === 'denied' ? 'denied' : 'off'); return; }
      const reg = await navigator.serviceWorker.ready, key = card.dataset.key; let s = await reg.pushManager.getSubscription();
      if (s && (!s.options.applicationServerKey || b64(s.options.applicationServerKey) !== key)) { await s.unsubscribe(); s = null; } // portalen har fået en ny nøgle
      s ||= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) });
      await post('on', s.toJSON());
      if (card.dataset.hide) location.href = '/profile#push'; else location.reload();
    } catch { fail(); } finally { btn.disabled = false; }
  });
  $('off')?.addEventListener('click', async () => {
    try { const s = await current(); if (s) { await post('off', { endpoint: s.endpoint }); await s.unsubscribe(); } location.reload(); } catch { fail(); }
  });
  check().catch(() => { if (card) show('off'); });
})();
