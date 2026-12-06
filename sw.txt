/* BIONEX — service worker : l'application et les fiches déjà consultées restent disponibles hors connexion.
   Stratégie : réseau d'abord (tu vois toujours la dernière version quand tu es en ligne), cache en secours. */
const CACHE = 'bionex-v1';
const SHELL = ['./', 'index.html', 'style.css', 'script.js', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png'];
const EXTERNAL = /^(?:[a-z0-9-]+\.)?(?:wikipedia\.org|vikidia\.org|wikimedia\.org|cdnjs\.cloudflare\.com)$/i;
const MAX_ENTRIES = 400;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => Promise.all(SHELL.map((url) => cache.add(url).catch(() => {})))).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

async function trim(cache) {
  const keys = await cache.keys();
  if (keys.length > MAX_ENTRIES) await Promise.all(keys.slice(0, keys.length - MAX_ENTRIES).map((k) => cache.delete(k)));
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  if (!sameOrigin && !EXTERNAL.test(url.hostname)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(req);
      if (res && (res.ok || res.type === 'opaque')) {
        cache.put(req, res.clone()).then(() => trim(cache)).catch(() => {});
      }
      return res;
    } catch (err) {
      const cached = await cache.match(req, { ignoreSearch: false }) || (sameOrigin && req.mode === 'navigate' ? await cache.match('index.html') : null);
      if (cached) return cached;
      throw err;
    }
  })());
});
