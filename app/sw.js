// Minimal service worker: lets the app install and open instantly. Data always comes live from the server.
const V = 'kb-app-v1';
const SHELL = ['/app/', '/app/icon-192.png', '/tour/logo.jpg'];
self.addEventListener('install', function (e) { e.waitUntil(caches.open(V).then(function (c) { return c.addAll(SHELL); }).then(function () { return self.skipWaiting(); })); });
self.addEventListener('activate', function (e) { e.waitUntil(caches.keys().then(function (ks) { return Promise.all(ks.filter(function (k) { return k !== V; }).map(function (k) { return caches.delete(k); })); }).then(function () { return self.clients.claim(); })); });
self.addEventListener('fetch', function (e) {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.indexOf('/api/') === 0) return;
  if (u.pathname === '/app/' || u.pathname === '/app/index.html') {
    e.respondWith(fetch(e.request).then(function (r) { const cp = r.clone(); caches.open(V).then(function (c) { c.put('/app/', cp); }); return r; }).catch(function () { return caches.match('/app/'); }));
  }
});
