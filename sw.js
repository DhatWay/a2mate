// Ä2mate service worker: makes the app installable and shows a page when offline.
// Pages always load from the network so data stays live.
const OFFLINE = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Offline · Ä2mate</title>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#f3f2f7;font:15px system-ui,sans-serif;color:#151937">
<div style="background:#fff;border-radius:20px;padding:32px 36px;text-align:center;box-shadow:0 12px 28px -8px rgba(21,25,55,.18)">
<h1 style="margin:0 0 8px;font-size:24px">You're offline</h1><p>Reconnect to keep working.</p>
<button onclick="location.reload()" style="font:inherit;font-weight:700;padding:12px 20px;border:0;border-radius:12px;color:#fff;background:linear-gradient(110deg,#2eedee,#35a8f7,#8d3ce4)">Try again</button></div>`;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  if (e.request.mode === "navigate") {
    e.respondWith(fetch(e.request).catch(() => new Response(OFFLINE, { headers: { "content-type": "text/html" } })));
  }
});
