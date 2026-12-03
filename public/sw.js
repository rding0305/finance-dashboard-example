// The service worker: makes the app installable and quick to open.
//
// What it keeps on the device: the offline page, the theme script, and the app's built files
// under /assets/ (their names carry a content hash, so a cached one is never stale). What it
// never keeps: anything from /api/ (balances, transactions, reports), which it doesn't even see,
// and the app's HTML page, which always comes from the network so a deploy shows up at once.
// Without a connection, opening the app shows /offline.html instead of old numbers.
//
// Change VERSION when the offline page or this list changes: the old cache is then deleted.
const VERSION = 'v1';
const CACHE = `finance-${VERSION}`;
const OFFLINE_URL = '/offline.html';
const PRECACHE = [OFFLINE_URL, '/theme.js'];
/** Built files kept at most; the oldest go first (each deploy adds a few new names). */
const MAX_ASSETS = 40;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/** Keep the newest MAX_ASSETS built files; the precached pages are never trimmed. */
async function trim(cache) {
  const assets = (await cache.keys()).filter((r) => new URL(r.url).pathname.startsWith('/assets/'));
  await Promise.all(assets.slice(0, -MAX_ASSETS).map((r) => cache.delete(r)));
}

async function builtFile(request) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok) {
    await cache.put(request, response.clone());
    await trim(cache);
  }
  return response;
}

async function page(request) {
  try {
    return await fetch(request);
  } catch {
    return (await caches.match(OFFLINE_URL)) ?? Response.error();
  }
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // Other sites (Plaid Link) and every API answer go straight to the network, untouched.
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (request.mode === 'navigate') {
    event.respondWith(page(request));
  } else if (url.pathname.startsWith('/assets/')) {
    event.respondWith(builtFile(request));
  }
});
