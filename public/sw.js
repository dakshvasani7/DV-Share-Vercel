/* DropBeam service worker (v3): network-first for pages AND assets, cache only as an
   offline fallback. Network-first means a phone and a PC always run the same freshly
   deployed app version (no stale-JS transport mismatches). Never caches /api. */
const CACHE = 'dropbeam-v3';
const SHELL = ['/', '/index.html', '/css/styles.css', '/config.js', '/manifest.webmanifest', '/favicon.svg',
  '/icons/icon-192.png', '/icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api/')) return;
  if (url.origin !== location.origin) return; // fonts / third-party — let the browser handle them

  const isStatic = ['style', 'script', 'image', 'font'].includes(e.request.destination)
    || /\/(css|js|vendor|icons)\//.test(url.pathname);
  if (e.request.mode === 'navigate' || isStatic) {
    const cacheKey = e.request.mode === 'navigate' ? '/index.html' : e.request;
    e.respondWith(
      fetch(e.request, { cache: 'no-cache' }).then((res) => {
        if (res && res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(cacheKey, copy)).catch(() => {});
        }
        return res;
      }).catch(() => caches.match(cacheKey, { ignoreSearch: true }).then((hit) => hit || Response.error()))
    );
  }
});
