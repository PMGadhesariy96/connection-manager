// Service worker: offline app shell + notification clicks.
//
// Strategy: NETWORK-FIRST for same-origin GET requests. The network answer is
// used (and copied into the cache) whenever there is one, so development never
// sees stale files; the cache is only a fallback when offline. Non-GET and
// cross-origin requests are left to the browser and never cached.
//
// Releasing a change: bump VERSION. A changed sw.js installs and WAITS; the
// page (assets/js/core/pwa.js) then offers "Reload", which sends SKIP_WAITING.

const VERSION = 'v16-prod-20261207-1840'; // v16: Phase 3 fixes S4 (CSV guard), L1 (Settings on phones), T1 (no second redraw on a live echo); v15: Phase 3 bug 3 - Supabase mode files (supabase-js, both Supabase adapters) in the offline list, so Supabase mode opens offline right after an update; v14: Batch 2.12 - Content-Security-Policy, phone-width layout fixes, network/session messages, toasts in dialogs; v13: local switch link ?mode=supabase / ?mode=demo (localhost only); v12: Supabase mode wording (empty screens, sign-in footnote, Replace warning); v11: adapters loaded on demand by data mode (new services/auth-messages.js), shared undo; v10: forgot password is the reset PIN only (no email form in any mode); v9: JS dropdown list for Safari/iPhone and Firefox; v8: styled dropdown lists on phone and tablet too; v7: styled dropdown lists; v6: PIN-only reset, larger calendar labels, softer field borders; v5: reset PIN, calendar icons, steady nav count, custom categories; v4: Mobile 2 (second number); v3: Calendar page; v2: pages cached without their query
const CACHE = `cm-shell-${VERSION}`;

// App shell, relative to this file (works when the site lives in a subfolder).
// Files missing here are still cached the first time they are loaded online.
const SHELL = [
  './', 'index.html', 'register.html', 'forgot-password.html', 'reset-password.html',
  'pages/dashboard.html', 'pages/contacts.html', 'pages/call-history.html', 'pages/calendar.html', 'pages/reminders.html', 'pages/settings.html',
  'manifest.webmanifest',
  'assets/css/styles.css',
  'assets/images/auth-visual.svg',
  'assets/fonts/inter-latin-wght-normal.woff2',
  'assets/icons/icon.svg', 'assets/icons/icon-192.png', 'assets/icons/icon-512.png', 'assets/icons/apple-touch-icon.png',
  // Supabase mode only (loaded by the Supabase auth adapter); cached for every mode so an update works offline.
  'assets/vendor/supabase-js.mjs',
  ...[
    'core/app.js', 'core/config.js', 'core/layout.js', 'core/preferences.js', 'core/pwa.js', 'core/storage.js',
    'core/theme-init.js', 'core/utilities.js',
    'data/demo-seed.js',
    'domain/backup.js', 'domain/calendar.js', 'domain/call-effects.js', 'domain/csv.js', 'domain/call-history.js', 'domain/constants.js', 'domain/contacts-query.js',
    'domain/import-remap.js', 'domain/reminders.js', 'domain/scheduler.js', 'domain/stats.js', 'domain/time.js', 'domain/validation.js',
    'features/call-details.js', 'features/call-done.js', 'features/contact-actions.js', 'features/contact-details.js',
    'features/contact-form.js', 'features/display.js', 'features/follow-up.js', 'features/notification-panel.js',
    'features/record-call.js', 'features/reminder-actions.js',
    'pages/auth-forgot.js', 'pages/auth-login.js', 'pages/auth-register.js', 'pages/auth-reset.js', 'pages/calendar.js', 'pages/call-history.js',
    'pages/contacts.js', 'pages/dashboard.js', 'pages/reminders.js', 'pages/settings.js',
    'services/adapters/demo-adapter.js', 'services/adapters/demo-auth-adapter.js',
    'services/adapters/supabase-adapter.js', 'services/adapters/supabase-auth-adapter.js',
    'services/auth-messages.js', 'services/auth-service.js',
    'services/data-service.js', 'services/day-watcher.js', 'services/errors.js', 'services/notification-service.js',
    'services/notification-support.js',
    'ui/auth-layout.js', 'ui/chart.js', 'ui/components.js', 'ui/confirm.js', 'ui/dom.js', 'ui/dropdown.js',
    'ui/filter-panel.js', 'ui/focus.js', 'ui/forms.js', 'ui/icons.js', 'ui/modal.js', 'ui/page-refresh.js', 'ui/select-menu.js', 'ui/toast.js',
  ].map((f) => `assets/js/${f}`),
];

self.addEventListener('install', (event) => {
  // One missing file must not break the install (allSettled, not addAll).
  event.waitUntil(caches.open(CACHE).then((cache) => Promise.allSettled(SHELL.map((url) => cache.add(url)))));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key.startsWith('cm-shell-') && key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  event.respondWith((async () => {
    try {
      const response = await fetch(request);
      if (response.ok && response.type === 'basic') {
        const copy = response.clone();
        // Pages are stored without their query, so links that carry a value
        // (e.g. reset-password.html?token=…) are never kept in the cache.
        const key = request.mode === 'navigate' ? new URL(request.url).pathname : request;
        event.waitUntil(caches.open(CACHE).then((cache) => cache.put(key, copy)).catch(() => {}));
      }
      return response;
    } catch (err) {
      // Offline: pages may carry a query (e.g. index.html?next=…), so ignore it for navigations.
      const cached = await caches.match(request, { ignoreSearch: request.mode === 'navigate' });
      if (cached) return cached;
      throw err;
    }
  })());
});

// Notifications shown through registration.showNotification (notification-service.js):
// focus an open app window at data.url, or open one.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // data.url is relative to the page that showed it ('pages/…' or '../pages/…'): resolve it from the app root.
  const rel = String(event.notification.data?.url || 'pages/reminders.html').replace(/^(\.\.?\/)+/, '');
  const url = new URL(rel, self.registration.scope);
  if (url.origin !== self.location.origin) return;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const same = windows.find((c) => c.url === url.href);
    if (same) return same.focus();
    for (const client of windows) {
      try {
        const moved = await client.navigate(url.href);
        if (moved) return moved.focus();
      } catch { /* not controlled by this worker - try the next one */ }
    }
    return self.clients.openWindow(url.href);
  })());
});
