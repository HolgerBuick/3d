// Lets the installed app start without internet. Online, the newest version is
// always used; the stored copy is only the fallback.
const PREFIX = 'photo-to-3d-';
const CACHE = `${PREFIX}24`;
// The object recognition is large and never changes: fetched once, kept for good.
const VISION = `${PREFIX}vision-1`;
const FILES = [
  './', 'style.css', 'manifest.webmanifest',
  'js/align.js', 'js/app.js', 'js/calibrate.js', 'js/capture.js', 'js/carve.js', 'js/crew.js', 'js/demo.js', 'js/depth.js', 'js/frames.js', 'js/geometry.js', 'js/glb.js', 'js/hands.js',
  'js/install.js', 'js/live.js', 'js/look.js', 'js/making.js', 'js/mesh.js', 'js/pattern.js', 'js/photos.js', 'js/recognise.js', 'js/recognise-worker.js', 'js/reconstruct.js', 'js/report.js', 'js/round.js', 'js/segment.js', 'js/steps.js', 'js/store.js', 'js/texture.js', 'js/turntable.js', 'js/viewer.js', 'js/worker.js', 'js/zip.js',
  'js/sfm/adjust.js', 'js/sfm/arrange.js', 'js/sfm/features.js', 'js/sfm/linear.js', 'js/sfm/gpu.js', 'js/sfm/handled.js', 'js/sfm/live.js', 'js/sfm/looks.js', 'js/sfm/mapper.js', 'js/sfm/ground.js', 'js/sfm/match.js', 'js/sfm/outlines.js', 'js/sfm/pose.js', 'js/sfm/repair.js', 'js/sfm/resting.js', 'js/sfm/trim.js',
  'vendor/controls/OrbitControls.js', 'vendor/loaders/GLTFLoader.js',
  'vendor/utils/BufferGeometryUtils.js', 'vendor/utils/SkeletonUtils.js',
  'vendor/three.core.js', 'vendor/three.module.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable.png', 'icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  // Straight from the server: the browser may still hold files of the previous version.
  const fresh = FILES.map((file) => new Request(file, { cache: 'reload' }));
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(fresh)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE && k !== VISION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function answer(request, later) {
  if (request.url.includes('/vendor/vision/')) {
    const store = await caches.open(VISION);
    const kept = await store.match(request);
    if (kept) return kept;
    const response = await fetch(request);
    // Passed on while it arrives, so that the app sees it getting on.
    if (response.ok) later(store.put(request, response.clone()).catch(() => {}));
    return response;
  }
  const cache = await caches.open(CACHE);
  const stored = () => cache.match(request, { ignoreSearch: true });
  try {
    // Asks the server whether the file is still the same, so that versions do not mix.
    const response = await fetch(request, { cache: 'no-cache' });
    // A full storage must not cost the answer.
    if (response.ok) later(cache.put(request, response.clone()).catch(() => {}));
    // The server, or whatever stands in between, has a problem.
    else if (response.status >= 500) return (await stored()) ?? response;
    return response;
  } catch (error) {
    const kept = await stored();
    if (kept) return kept;
    throw error;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method === 'GET' && request.url.startsWith(self.registration.scope)) event.respondWith(answer(request, (work) => event.waitUntil(work)));
});
