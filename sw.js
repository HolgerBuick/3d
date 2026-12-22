// Lets the installed app start without internet. Online, the newest version is
// always used; the stored copy is only the fallback.
const PREFIX = 'photo-to-3d-';
const CACHE = `${PREFIX}1`;
const FILES = [
  './', 'style.css', 'manifest.webmanifest',
  'js/app.js', 'js/carve.js', 'js/demo.js', 'js/geometry.js', 'js/glb.js',
  'js/install.js', 'js/segment.js', 'js/viewer.js', 'js/worker.js',
  'vendor/OrbitControls.js', 'vendor/three.core.js', 'vendor/three.module.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function answer(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put(request, response.clone());
    return response;
  } catch (error) {
    const stored = await cache.match(request, { ignoreSearch: true });
    if (stored) return stored;
    throw error;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method === 'GET' && request.url.startsWith(self.registration.scope)) event.respondWith(answer(request));
});
