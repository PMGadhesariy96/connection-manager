// Can this browser actually show a notification from Connection Manager right now?
//
// Pure decision (unit-tested) from facts about the browser:
//   - Android Chrome (and other Android browsers) have the Notification API and
//     can grant permission, but `new Notification()` always throws there: they
//     only show notifications through a service worker.
//   - iPhone and iPad (Safari and every other iOS browser) only offer
//     notifications to a web app added to the Home Screen, again through a
//     service worker. A normal tab has no Notification API at all.
//   - Connection Manager has no service worker yet (it arrives with the PWA
//     step), so on those devices notifications cannot work today - the app must
//     say so instead of claiming they are on.
//
// States:
//   'unsupported'  no Notification API (desktop browser without it)
//   'insecure'     page is not a secure context (e.g. a LAN IP over http)
//   'needs-app'    Android / iPhone / iPad: only possible from an installed app
//                  with a service worker - not available yet
//   'failed'       the browser refused to show one (remembered after a failure)
//   'default' | 'granted' | 'denied'   normal permission states (usable here)

/** Facts about the current browser (kept separate so tests can supply their own). */
export function browserFacts(g = globalThis) {
  const nav = g.navigator || {};
  return {
    hasNotification: 'Notification' in g,
    permission: g.Notification?.permission ?? null,
    isSecureContext: g.isSecureContext !== false,
    userAgent: String(nav.userAgent || ''),
    platform: String(nav.userAgentData?.platform || nav.platform || ''),
    mobileHint: nav.userAgentData?.mobile ?? null,
    maxTouchPoints: Number(nav.maxTouchPoints || 0),
    standalone: Boolean(nav.standalone) || Boolean(g.matchMedia?.('(display-mode: standalone)').matches),
    hasServiceWorker: Boolean(nav.serviceWorker?.controller),
  };
}

export function devicePlatform(f) {
  const ua = f.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && f.maxTouchPoints > 1)) return 'ios';
  if (/Android/i.test(ua) || /Android/i.test(f.platform)) return 'android';
  return 'desktop';
}

/**
 * @param {object} f        from browserFacts()
 * @param {object} [opts]   { failed: true if showing a notification already failed in this browser }
 * @returns {{ state: string, platform: 'ios'|'android'|'desktop', usable: boolean }}
 */
export function notificationCapability(f, { failed = false } = {}) {
  const platform = devicePlatform(f);
  const out = (state) => ({ state, platform, usable: state === 'granted' });
  if (!f.isSecureContext) return out('insecure');
  // Mobile browsers need a service worker to show notifications.
  if ((platform === 'android' || platform === 'ios') && !f.hasServiceWorker) return out('needs-app');
  if (!f.hasNotification) return out(platform === 'desktop' ? 'unsupported' : 'needs-app');
  if (failed) return out('failed');
  return out(f.permission || 'default');
}
