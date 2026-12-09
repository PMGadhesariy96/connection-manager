// DATA-SERVICE LAYER - the only way pages read or write data.
//
// Picks the adapter for config.DATA_MODE, loaded with a dynamic import() so
// another mode never downloads or runs the Demo Mode code:
//   'demo'     → adapters/demo-adapter.js (this browser only)  ← Phase 1
//   'supabase' → adapters/supabase-adapter.js (Supabase, RLS)     ← Phase 2 (Batch 2.8)
//
// Every method is async and returns plain objects, so switching adapters
// does not change any page code.
//
// API (both adapters):
//   contacts.list() / get(id) / create(input) / update(id, patch, {expectedVersion}) / remove(id) / findDuplicates(candidate, {excludeId})
//   contacts.bulkUpdate(ids, changes) / bulkRemove(ids) / deletionImpact(ids) / importMany(inputs) (CSV import, all or nothing)
//            (remove, bulkRemove and bulkUpdate return an undoId for data.undo)
//   calls.get(id) / list({contact_id, from, to, outcome}) / record(input) / markInError(id, reason) / clearError(id)
//            (append-only: no edit/delete)
//   reminders.list({status, contact_id, type}) / create / update / snooze(id, {days|date}) / complete / reopen / remove
//   Full contract (returns, errors, events): docs/data-service-contract.md
//   settings.get() / update(patch) / today()
//   backup.export(account) / preview(fileText) / import(preview, {mode, confirmed})
//   capabilities → { undo, previousVersions, resetAndClear, sampleData, storageSummary }
//            optional features of this mode; pages show a feature only when true
//   undo(undoId) → { restored, skipped }   (only with capabilities.undo)
//            Demo Mode: the browser's undo records; Supabase: the 30-second server undo
//   demo.summary() / seedIfEmpty() / resetToSample() / clearAll() / undo(undoId)
//   demo.versions() / restoreVersion(id) / snapshotInfo() / restoreSnapshot()
//            (demo only - always behind the matching capability)
//   subscribe(fn) → unsubscribe   - fn({ collection, action, external }) after any change,
//                                    including changes made in another browser tab, and
//                                    { action: 'day-change' } when the date changes while open.

import { config } from '../core/config.js';
import { storage } from '../core/storage.js';
import { startDayWatcher } from './day-watcher.js';
import { normalizeError, SessionExpiredError, ValidationError } from './errors.js';
import { authService, redirectToLogin, setFlash } from './auth-service.js';
import { setCustomCategories } from '../domain/constants.js';

const demo = config.DATA_MODE === 'demo' ? await import('./adapters/demo-adapter.js') : null;
const supabase = config.DATA_MODE === 'supabase' ? await import('./adapters/supabase-adapter.js') : null;

/**
 * Optional features of the current data mode, known before anyone signs in
 * (e.g. whether sign-up can offer sample contacts). Same object as
 * `data.capabilities` on a data service. Pages must check it before using any
 * demo-only API (`data.demo.*`).
 */
export function dataCapabilities() {
  if (demo) return demo.DEMO_CAPABILITIES;
  if (supabase) return supabase.SUPABASE_CAPABILITIES;
  return Object.freeze({ undo: false, previousVersions: false, resetAndClear: false, sampleData: false, storageSummary: false });
}

export function createDataService(user) {
  if (!user?.id) throw new Error('A signed-in user is required to access data.');
  const listeners = new Set();
  // Change events are grouped: everything emitted in the same tick reaches each
  // listener ONCE (one refresh instead of several). A day change wins, because
  // it means "everything may have changed".
  let queued = [];
  const flush = () => {
    const batch = queued;
    queued = [];
    const event = batch.find((e) => e.action === 'day-change') || batch[batch.length - 1];
    const grouped = { ...event, external: batch.every((e) => e.external), count: batch.length };
    listeners.forEach((fn) => {
      try {
        fn(grouped);
      } catch (err) {
        console.error(err);
      }
    });
  };
  const emit = (event) => {
    if (!queued.length) queueMicrotask(flush);
    queued.push(event);
  };

  let adapter;
  if (demo) {
    adapter = demo.createDemoAdapter({ store: storage, userId: user.id, onChange: (e) => emit({ ...e, external: false }), appVersion: config.APP_VERSION });
    // Changes made in another tab of this browser.
    const watchedKey = storage.prefix + demo.demoDataKey(user.id);
    globalThis.addEventListener?.('storage', (e) => {
      if (e.key === watchedKey || e.key === null) emit({ collection: 'all', action: 'external', external: true });
    });
  } else if (supabase) {
    // The signed-in supabase-js client of the Supabase auth adapter: one session per tab.
    if (!authService.client) throw new Error('Supabase mode needs the Supabase auth adapter.');
    adapter = supabase.createSupabaseAdapter({ client: authService.client, userId: user.id, onChange: (e) => emit({ ...e, external: false }), appVersion: config.APP_VERSION });
    // Changes in other tabs and devices (Realtime Broadcast, Batch 2.9). The join state is shown
    // on <html data-live="SUBSCRIBED|…"> (the automated tests wait for it).
    if (globalThis.document) {
      adapter.watchChanges((e) => emit({ ...e, external: true }), {
        onStatus: (status) => { globalThis.document.documentElement.dataset.live = status; },
      });
    }
  } else {
    throw new Error(`Data mode "${config.DATA_MODE}" is not available.`);
  }
  // Every page re-renders when the date changes while it is open.
  if (globalThis.document) startDayWatcher({ getToday: () => adapter.settings.today(), onChange: (e) => emit({ ...e, external: false }) });

  const service = trackActivity(adapter, onError);
  // Your own categories (Settings › Categories) are shown everywhere a category is
  // listed or labelled: remember them whenever settings are read or saved.
  const remember = (st) => {
    setCustomCategories(st?.custom_categories);
    return st;
  };
  adapter.settings.get().then(remember, () => {});
  const settings = {
    ...service.settings,
    get: (...args) => service.settings.get(...args).then(remember),
    update: (...args) => service.settings.update(...args).then(remember),
  };

  return {
    ...service,
    undo: sharedUndo(service),
    settings: Object.isFrozen(service.settings) ? Object.freeze(settings) : settings,
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

/**
 * The shared `data.undo(undoId)` (the toast "Undo" button). Each adapter supplies
 * its own: Demo Mode its browser undo records (demo.undo); Supabase
 * actions.undo → the server's undo_action (30 seconds). Refused when the mode
 * has no undo (capabilities.undo false). Exported for tests.
 */
export function sharedUndo(service) {
  const impl = service.capabilities?.undo ? (service.actions?.undo ?? service.demo?.undo) : null;
  return async (undoId) => {
    if (!impl) {
      const msg = 'Undo is not available here.';
      throw new ValidationError({ undo: msg }, msg);
    }
    return impl(undoId);
  };
}

// Failures reach pages as the standard error types (services/errors.js). An
// expired sign-in sends the user to the sign-in page, with a message.
let leaving = false;
function onError(err) {
  const e = normalizeError(err);
  if (e instanceof SessionExpiredError && !leaving && globalThis.location) {
    leaving = true;
    // The server no longer accepts this sign-in: end it here too, then sign in again.
    Promise.resolve().then(() => authService.signOut()).catch(() => {}).finally(() => {
      setFlash(e.message, 'info');
      redirectToLogin();
    });
  }
  return e;
}

// Counts data calls in progress (globalThis.__cmActivity.pending). Used by the
// automated browser tests to wait until a page has finished loading and
// re-rendering, instead of waiting a fixed time. Costs one counter per call.
const activity = (globalThis.__cmActivity ||= { pending: 0 });
function trackActivity(adapter, mapError = (e) => e) {
  const wrap = (ns) => {
    const out = {};
    for (const [k, fn] of Object.entries(ns)) {
      out[k] = typeof fn !== 'function' ? fn : (...args) => {
        activity.pending += 1;
        let result;
        try {
          result = fn(...args);
        } catch (err) {
          activity.pending -= 1;
          throw mapError(err);
        }
        if (!result || typeof result.then !== 'function') {
          activity.pending -= 1;
          return result;
        }
        return result.then(
          (v) => { activity.pending -= 1; return v; },
          (err) => { activity.pending -= 1; throw mapError(err); },
        );
      };
    }
    return Object.isFrozen(ns) ? Object.freeze(out) : out;
  };
  return Object.fromEntries(Object.entries(adapter).map(([k, v]) => [k, v && typeof v === 'object' ? wrap(v) : v]));
}
