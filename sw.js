const SHELL = 'fala-shell';
const FILES = [
  './', 'app.css', 'theme.css', 'manifest.webmanifest', 'fonts/gabarito.woff2', 'fonts/gabarito-ext.woff2', 'vendor/lame.js', 'icons/icon.svg',
  ...['app', 'audio', 'gemini', 'glass', 'languages', 'live', 'mic-worklet', 'native', 'parse', 'pcm', 'reply', 'store', 'theme', 'turns'].map((f) => `js/${f}.js`),
];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES)));
});
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (url.origin !== location.origin) return;
  if (e.request.method === 'POST' && url.pathname.endsWith('/share')) {
    e.respondWith(receive(e.request));
  } else if (e.request.method === 'GET') {
    // Fresh when online, last good copy when not.
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            e.waitUntil(caches.open(SHELL).then((c) => c.put(url.origin + url.pathname, copy)));
          }
          return res;
        })
        .catch(async () => (await caches.match(url.origin + url.pathname)) ?? Response.error()),
    );
  }
});

// Android's share sheet posts the voice note here. It is parked in a cache until
// the page opens and picks it up.
async function receive(request) {
  const files = (await request.formData()).getAll('audio');
  const cache = await caches.open('fala-shared');
  await Promise.all(files.map((file, i) => cache.put(`shared-${Date.now()}-${i}`, new Response(file, {
    headers: { 'content-type': file.type || 'audio/ogg', 'x-name': encodeURIComponent(file.name) },
  }))));
  return Response.redirect('./?shared=1', 303);
}
