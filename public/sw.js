// Offline copy of Recipe Box.
// With a connection, everything comes fresh from the internet, the same as without this
// file. A copy of each page and recipe you open is kept on the device, and that copy is
// only used when there's no signal (or it's so weak that nothing arrives for a few seconds).
// Nothing is ever saved from here: changes always need a connection.

const CACHE = 'recipe-box-v2';
const APP_FILES = ['/', '/app.js', '/app.css', '/shared/ingredients.js', '/shared/nutrition.js', '/shared/nutrition-data.js', '/shared/paste.js', '/icon.svg', '/manifest.webmanifest'];
// Reading recipes, your plan, favorites, menus and the kitchen list. Logins and people are never kept.
const API_COPIES = /^\/api\/(me|recipes|recipes\/[a-z0-9-]+|plan|mine|family|made\/[a-z0-9-]+|menus|pantry)$/;
const WAIT_MS = 4000;

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n)));
    // Keep the app itself ready for the first time there's no signal.
    const cache = await caches.open(CACHE);
    await Promise.all(APP_FILES.map(async (url) => {
      try {
        const res = await fetch(url, { credentials: 'same-origin', cache: 'no-cache' });
        if (res.ok && !res.redirected) await cache.put(url, res);
      } catch { /* try again next time */ }
    }));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // recipe photos come from other sites
  if (req.mode === 'navigate') {
    if (url.pathname === '/' || url.pathname === '/index.html') event.respondWith(freshFirst(req, '/'));
    return;
  }
  if (API_COPIES.test(url.pathname) || APP_FILES.includes(url.pathname) || url.pathname.startsWith('/icons/')) {
    // App files are kept under their plain name (app.css?v=… is still app.css).
    event.respondWith(freshFirst(req, APP_FILES.includes(url.pathname) ? url.pathname : url.pathname + url.search));
  }
});

async function freshFirst(req, key) {
  const cache = await caches.open(CACHE);
  const fresh = fetch(req).then(async (res) => {
    // Only keep real pages: not the login page, not errors.
    if (res.ok && !res.redirected) await cache.put(key, res.clone());
    return res;
  });
  fresh.catch(() => {}); // a late failure after the copy was shown is fine
  try {
    const first = await Promise.race([fresh, new Promise((resolve) => setTimeout(resolve, WAIT_MS, null))]);
    if (first) return first;
    const kept = await cache.match(key);
    return kept ? offlineCopy(kept) : await fresh;
  } catch {
    const kept = await cache.match(key);
    if (kept) return offlineCopy(kept);
    return Response.error();
  }
}

// Mark copies so the app can say "you're offline".
function offlineCopy(res) {
  const headers = new Headers(res.headers);
  headers.set('X-Offline-Copy', '1');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
