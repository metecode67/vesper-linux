// The page itself, for a start without a connection (the system is in the browser already: web/site.js).  The server is always asked
// first, so that a new version is there at the next visit; only when it cannot be reached at all, the page of the last visit is used.
'use strict';
const NAME = 'vesper-page', page = new URL('./', self.registration.scope).href, mine = u => { const x = new URL(u); return x.origin + x.pathname.replace(/index\.html$/, '') === page; };
const keep = async r => { if (r && r.ok && !r.redirected && /html/.test(r.headers.get('content-type'))) await (await caches.open(NAME)).put(page, r); };
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(fetch(page).then(keep)); });
self.addEventListener('activate', e => { if (self.registration.navigationPreload) e.waitUntil(self.registration.navigationPreload.enable()); });
self.addEventListener('fetch', e => {
  if (e.request.mode !== 'navigate' || e.request.method !== 'GET' || !mine(e.request.url)) return;
  e.respondWith((async () => {
    try { const r = await e.preloadResponse || await fetch(e.request); e.waitUntil(keep(r.clone()).catch(() => {})); return r; }
    catch (x) { const r = await caches.match(page, { cacheName: NAME }); if (r) return r; throw x; }
  })());
});
