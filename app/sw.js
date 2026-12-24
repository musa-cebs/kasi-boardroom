// Minimal service worker: lets the app install and open instantly. Data always comes live from the server.
const V = 'kb-app-v4', FONTS = 'kb-fonts-v1';
const SHELL = ['/app/', '/app/icon-192.png', '/tour/logo.jpg'];
self.addEventListener('install', function (e) { e.waitUntil(caches.open(V).then(function (c) { return c.addAll(SHELL); }).then(function () { return self.skipWaiting(); })); });
self.addEventListener('activate', function (e) { e.waitUntil(caches.keys().then(function (ks) { return Promise.all(ks.filter(function (k) { return k !== V && k !== FONTS; }).map(function (k) { return caches.delete(k); })); }).then(function () { return self.clients.claim(); })); });
self.addEventListener('fetch', function (e) {
  const u = new URL(e.request.url);
  if (e.request.method === 'GET' && (u.hostname === 'fonts.googleapis.com' || u.hostname === 'fonts.gstatic.com')) {
    e.respondWith(caches.open(FONTS).then(function (c) { return c.match(e.request).then(function (hit) {
      var net = fetch(e.request).then(function (r) { if (r && (r.ok || r.type === 'opaque')) c.put(e.request, r.clone()); return r; }).catch(function () { return hit; });
      return hit || net; }); }));
    return;
  }
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.indexOf('/api/') === 0) return;
  if (u.pathname === '/app/' || u.pathname === '/app/index.html') {
    e.respondWith(fetch(e.request).then(function (r) { const cp = r.clone(); caches.open(V).then(function (c) { c.put('/app/', cp); }); return r; }).catch(function () { return caches.match('/app/'); }));
  }
});

// Push notifications. "Quiet" members get the notification without sound or vibration.
self.addEventListener('push', function (e) {
  var d = {}; try { d = e.data ? e.data.json() : {}; } catch (x) { d = { title: 'Kasi Boardroom', body: e.data ? e.data.text() : '' }; }
  var opts = { body: d.body || '', icon: '/app/icon-192.png', badge: '/app/icon-192.png', tag: d.tag || 'kb-post', renotify: true, data: { url: d.url || '/app/' } };
  if (d.quiet) opts.silent = true; else opts.vibrate = [120, 60, 120];
  try { if (self.navigator && self.navigator.setAppBadge) self.navigator.setAppBadge(); } catch (x) { /* optional */ }
  e.waitUntil(Promise.all([
    self.registration.showNotification(d.title || 'Kasi Boardroom', opts),
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (cs) { cs.forEach(function (c) { c.postMessage('refresh'); }); })
  ]));
});
self.addEventListener('notificationclick', function (e) {
  e.notification.close();
  var url = (e.notification.data && e.notification.data.url) || '/app/';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (cs) {
    for (var i = 0; i < cs.length; i++) { if (cs[i].url.indexOf('/app/') > -1 && 'focus' in cs[i]) { var h = url.indexOf('#') > -1 ? url.slice(url.indexOf('#')) : ''; cs[i].postMessage({ hash: h.slice(1) }); return cs[i].focus(); } }
    return self.clients.openWindow(url);
  }));
});
