// Page refresh with ordering and error handling (P6).
//
//   const refresh = createRefresher({ main, load, apply });
//   await refresh();
//   data.subscribe((e) => refresh({ ifChanged: e.external }));
//
// - load() fetches and RETURNS the page's data (it must not change page state);
//   apply(result) stores it and renders. If a newer refresh started meanwhile,
//   the older result is dropped - a slow response never overwrites a newer one.
// - A failure is shown as a banner with "Try again" at the top of the page; the
//   page itself is kept, so the next refresh works. Coming back online retries.
// - refresh({ ifChanged: true }) (Phase 3 fix T1): redraws only when the loaded data differs
//   from what is on screen. Pages pass it for live updates from outside this tab. In Supabase
//   mode this tab's own change also comes back once through Realtime, with the same data; it
//   used to rebuild the page a second time, a moment after the first, closing a menu or section
//   the user had just opened (and making browser tests click a replaced element).

import { html, render } from './dom.js';
import { icon } from './icons.js';

function showError(main, err, retry) {
  let box = main.querySelector(':scope > [data-load-error]');
  if (!box) {
    box = document.createElement('div');
    box.setAttribute('data-load-error', '');
    main.prepend(box);
  }
  render(box, html`
    <div class="card mb-4 flex flex-col gap-3 border-danger/30 bg-danger-soft p-4 text-sm text-danger-fg sm:flex-row sm:items-center sm:justify-between" role="alert">
      <p class="flex items-start gap-2">${icon('triangle-alert', 'size-4 mt-0.5 shrink-0')}<span><strong>Could not load the latest data.</strong> <span data-load-error-message>${err?.message || 'Something went wrong.'}</span></span></p>
      <button type="button" class="btn btn-secondary btn-sm shrink-0" data-load-retry>${icon('refresh-cw', 'size-4')} Try again</button>
    </div>`);
  box.querySelector('[data-load-retry]').addEventListener('click', () => retry());
}

const clearError = (main) => main.querySelector(':scope > [data-load-error]')?.remove();

/** A comparable text of a load() result (Maps and Sets included; they are not plain JSON). */
export function dataSignature(value) {
  return JSON.stringify(value, (_key, v) => (v instanceof Map ? { __map: [...v] } : v instanceof Set ? { __set: [...v] } : v));
}

export function createRefresher({ main, load, apply }) {
  let seq = 0;
  let shown = null; // signature of the data on screen
  async function refresh({ ifChanged = false } = {}) {
    const mine = ++seq;
    try {
      const result = await load();
      if (mine !== seq) return; // a newer refresh is running: drop this older result
      clearError(main);
      const signature = dataSignature(result);
      if (ifChanged && signature === shown) return; // same data as on screen: nothing to redraw
      shown = signature;
      apply(result);
    } catch (err) {
      if (mine !== seq) return;
      console.error(err);
      showError(main, err, refresh);
    }
  }
  globalThis.addEventListener?.('online', () => refresh());
  return refresh;
}
