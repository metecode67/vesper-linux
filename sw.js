// A start without a connection.  The system is in the browser already (web/site.js), and the page itself, too, once it has started with all of it
// (offline() in web/system.js).  This shows that page when the server cannot be reached at all.  Whatever the server answers comes first, so a new
// version is there at the next visit; nothing but the address of the page is touched, and nothing is written here.
// A later version can take it back: with only this line in the file, the browser forgets the worker and the page at the next visit.
// off: self.oninstall = () => self.skipWaiting(); self.onactivate = e => e.waitUntil(Promise.all([caches.delete('vesper-page'), self.registration.unregister()]));
'use strict';
const home = self.registration.scope, isHome = u => { const x = new URL(u); return x.origin + x.pathname.replace(/\/index\.html$/, '/') === home; };
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => { if (self.registration.navigationPreload) e.waitUntil(self.registration.navigationPreload.enable()); });
self.addEventListener('fetch', e => {
  if (e.request.mode !== 'navigate' || e.request.method !== 'GET' || !isHome(e.request.url)) return;
  e.respondWith((async () => {
    try { return await e.preloadResponse || await fetch(e.request); }
    catch (x) { const r = await caches.match(home, { cacheName: 'vesper-page' }); if (r) return r; throw x; }
  })());
});
