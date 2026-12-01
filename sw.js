// Offline-Speicher für die App-Dateien (keine Nutzerdaten).
const CACHE = 'zeiterfassung-v5';
const FILES = [
  './', 'index.html', 'style.css', 'app.js', 'jspdf.umd.min.js', 'manifest.webmanifest',
  'icon-192.png', 'icon-512.png', 'apple-touch-icon.png', 'logo.jpg', 'logo-mark.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Erst Netz (immer frisch beim Server nachfragen, damit Updates sofort ankommen),
// bei Offline aus dem Speicher.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // version.json liefert Uhrzeit und Versionsnummer – nie aus dem Speicher beantworten
  if (url.pathname.endsWith('/version.json')) return;
  e.respondWith(
    fetch(new Request(e.request, { cache: 'no-cache' }))
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(e.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true })),
  );
});
