/**
 * sw.js — NURTURA app-shell service worker
 *
 * Keeps a copy of the app's own files so the app still opens offline (design.md §5).
 *
 * Strategy: network first. When the server can be reached, every page, stylesheet and
 * script comes from the server, so changes show up on the next reload. The saved copy is
 * used only when the network fails (offline). The old cache-first strategy kept serving
 * stale files after the app changed, so browsers that had visited before never saw updates.
 *
 * API calls (/api/*) are never cached — they always go to the network.
 * Changing CACHE_NAME deletes the older saved copies when the new worker activates.
 */

const CACHE_NAME = 'nurtura-app-shell-v6';

/** Files that make up the app shell: everything index.html loads. */
const urlsToCache = [
  '/',
  '/index.html',
  // CSS
  '/css/tokens.css',
  '/css/typography.css',
  '/css/login.css',
  '/css/inputs.css',
  '/css/buttons.css',
  '/css/dashboard.css',
  '/css/provider.css',
  '/css/caseload.css',
  '/css/caretaker.css',
  '/css/register.css',
  '/css/care-tools.css',
  '/css/schedule.css',
  '/css/auth-polish.css',
  '/css/polish.css',
  '/css/education.css',
  '/css/admin-overview.css',
  '/css/pages-polish.css',
  '/css/booking.css',
  '/css/landing-bg.css',
  '/css/design-upgrade.css',
  // JS
  '/js/breakpoints.js',
  '/js/session.js',
  '/js/utils.js',
  '/js/dashboard.js',
  '/js/education.js',
  '/js/admin-overview.js',
  '/js/booking.js',
  '/js/offline-store.js',
  '/js/sync-ui.js',
  '/js/auth.js',
  '/js/navigation.js',
  '/js/admin.js',
  '/js/provider.js',
  '/js/caretaker.js',
  '/js/patient-actions.js',
  '/js/care-team.js',
  '/js/init.js',
];

// ── Install: save the app shell for offline use ──────────────────────────────

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(urlsToCache))
  );
  // Skip the waiting phase so the new worker activates without a second reload.
  self.skipWaiting();
});

// ── Activate: delete older saved copies ──────────────────────────────────────

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) =>
      Promise.all(
        cacheNames
          .filter((name) => name !== CACHE_NAME)
          .map((name) => caches.delete(name))
      )
    )
  );
  // Take control of open pages straight away.
  self.clients.claim();
});

// ── Fetch: network first, saved copy when offline ────────────────────────────

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Only our own GET requests are handled; everything else goes to the network untouched.
  if (request.method !== 'GET' || url.origin !== self.location.origin) {
    return;
  }

  // Never intercept API calls — always go straight to the network.
  if (url.pathname.startsWith('/api/')) {
    return;
  }

  event.respondWith(
    fetch(request)
      .then((networkResponse) => {
        // Keep the saved copy up to date with what the server just sent.
        if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
          const responseToCache = networkResponse.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, responseToCache));
        }
        return networkResponse;
      })
      .catch(() =>
        // Offline: use the saved copy. A page request falls back to the saved app page.
        caches.match(request).then((cached) => {
          if (cached) return cached;
          if (request.mode === 'navigate') return caches.match('/index.html');
          return Response.error();
        })
      )
  );
});
