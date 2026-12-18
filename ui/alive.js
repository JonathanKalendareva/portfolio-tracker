// Tells the server this page is open, so a server started by the launcher can stop a little after
// the last page closes. A short POST now and every 15 seconds, and a goodbye as the page goes. It
// holds no connection open (browsers allow only six per site). Nothing else is sent; a failure is
// ignored, the app works without it. Used by ui/wada/app.js and ui/connect/connect.js.
export function keepAlive() {
  const page = globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const send = (bye = false) => {
    try {
      fetch('/api/alive', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(bye ? { page, bye: true } : { page }), keepalive: bye }).catch(() => {});
    } catch { /* fine without it */ }
  };
  send();
  setInterval(send, 15_000);
  addEventListener('pagehide', () => send(true));
  addEventListener('pageshow', (e) => { if (e.persisted) send(); }); // back from the browser's page cache
}
