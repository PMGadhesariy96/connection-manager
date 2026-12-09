// Installable app + offline support: registers the service worker (../../sw.js
// at the site root) and offers "Reload" when a new version is waiting.
// Does nothing where service workers are unavailable (old browsers, or pages
// not served from https/localhost).

import { toast } from '../ui/toast.js';

// Pages live at the site root or in /pages/ (same rule as notification-service.js).
const rootPrefix = () => (/\/pages\/[^/]+$/.test(location.pathname) ? '../' : './');

let reloadOnChange = false;

function offerUpdate(worker) {
  toast('A new version is available.', {
    type: 'info',
    duration: 0,
    action: {
      label: 'Reload',
      onClick: () => {
        reloadOnChange = true;
        // Another tab may already have activated it.
        if (worker.state === 'activated') location.reload();
        else worker.postMessage({ type: 'SKIP_WAITING' });
      },
    },
  });
}

async function register() {
  try {
    const sw = navigator.serviceWorker;
    const reg = await sw.register(`${rootPrefix()}sw.js`, { scope: rootPrefix() });
    // The first install (no controller yet) is not an "update".
    if (reg.waiting && sw.controller) offerUpdate(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const worker = reg.installing;
      worker?.addEventListener('statechange', () => {
        if (worker.state === 'installed' && sw.controller) offerUpdate(worker);
      });
    });
    sw.addEventListener('controllerchange', () => {
      if (reloadOnChange) location.reload();
    });
  } catch { /* registration refused (e.g. private mode) - the app works without it */ }
}

if ('serviceWorker' in navigator && window.isSecureContext) {
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}
