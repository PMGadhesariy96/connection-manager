// Reminders while the app is open: in-app summary + browser notifications.
//
// What this does (and does not) do:
//  - Works only while Connection Manager is open in a browser tab. Notifications
//    when the app is closed need Web Push with a server (planned after Phase 2).
//  - One "leader" tab sends notifications, so several open tabs never notify twice.
//  - Every notification has a stable key, remembered in this browser, and a tag,
//    so the same reminder is never notified twice (the browser also replaces
//    rather than stacks notifications with the same tag).
//  - Keeps the "Reminders" count in the navigation up to date.
//
// The decision of WHAT to notify is pure logic in domain/reminders.js
// (planNotifications), which is unit-tested.

import { storage, sessionStore } from '../core/storage.js';
import { uuid } from '../core/utilities.js';
import { planNotifications } from '../domain/reminders.js';
import { computeDashboard } from '../domain/stats.js';
import { toLocalTime } from '../domain/time.js';
import { browserFacts, notificationCapability } from './notification-support.js';

const SENT_KEY = 'notify.sent'; // { key: ISO time sent } - this browser only
const FAILED_KEY = 'notify.failed'; // { at, message } - the browser refused to show one
const LEADER_KEY = 'notify.leader'; // 'notify.leader.<user id>': { tab, until } - one notifying tab per account
const LEADER_TTL_MS = 45_000;
const TICK_MS = 30_000;
const KEEP_DAYS = 21;
const PAGE_ID = uuid();

// One id per BROWSER TAB (kept in sessionStorage, so it survives moving between
// pages of the app in the same tab). The notifying-tab lease is held by this id;
// with a new id on every page load, a lease written by the previous page of the
// same tab blocked notifications for up to 45 seconds after each navigation.
const TAB_KEY = 'notify.tab'; // sessionStorage 'cm.notify.tab'
function sessionTabId() {
  let id = sessionStore.get(TAB_KEY, null);
  if (!id) {
    id = uuid();
    if (!sessionStore.trySet(TAB_KEY, id)) return PAGE_ID; // sessionStorage blocked: one id per page load
  }
  return id;
}
let TAB_ID = sessionTabId();

// "Duplicate tab" copies sessionStorage, so two open tabs could share an id.
// Each page asks the others; if its id is already in use, it takes a new one.
const tabChannel = 'BroadcastChannel' in globalThis ? new BroadcastChannel('cm-notify-tabs') : null;
tabChannel?.addEventListener('message', (e) => {
  const m = e.data || {};
  if (m.type === 'who' && m.id === TAB_ID && m.page !== PAGE_ID) tabChannel.postMessage({ type: 'taken', page: m.page });
  if (m.type === 'taken' && m.page === PAGE_ID) {
    TAB_ID = uuid();
    sessionStore.trySet(TAB_KEY, TAB_ID);
  }
});
tabChannel?.postMessage({ type: 'who', id: TAB_ID, page: PAGE_ID });

// ---- Permission -----------------------------------------------------------------------

/**
 * What notifications can do in this browser right now (see notification-support.js):
 * 'unsupported' | 'insecure' | 'needs-app' | 'failed' | 'default' | 'granted' | 'denied'.
 * Only 'granted' means a notification can actually be shown.
 */
export function notificationCapabilityNow() {
  return notificationCapability(browserFacts(), { failed: Boolean(storage.get(FAILED_KEY, null)) });
}
export function notificationSupport() {
  return notificationCapabilityNow().state;
}

/** Forgets an earlier failure (the user wants to try again). */
export function clearNotificationFailure() {
  storage.remove(FAILED_KEY);
}

function markFailed(err) {
  storage.trySet(FAILED_KEY, { at: new Date().toISOString(), message: String(err?.message || err) });
  document.dispatchEvent(new CustomEvent('notify:changed'));
}

/** Asks the browser for permission (must be called from a click). Returns the new state. */
export async function requestNotificationPermission() {
  if (notificationSupport() === 'failed') clearNotificationFailure();
  if (notificationSupport() !== 'default') return notificationSupport();
  try {
    await globalThis.Notification.requestPermission();
  } catch { /* some browsers throw if not called from a click */ }
  return notificationSupport();
}

const rootPrefix = () => (/\/pages\/[^/]+$/.test(location.pathname) ? '../' : '');

/**
 * Shows one browser notification. Clicking it focuses the app and opens `url`.
 * Uses the service worker when the page has one (required on Android and for
 * Home Screen apps on iPhone); otherwise the Notification constructor. If the
 * browser refuses, the failure is remembered so the app stops claiming that
 * notifications work, and the error is rethrown.
 */
export function showBrowserNotification({ title, body, tag, url = 'pages/reminders.html' }) {
  const options = { body, tag, icon: `${rootPrefix()}assets/icons/icon.svg`, lang: 'en', data: { url: rootPrefix() + url } };
  const sw = globalThis.navigator?.serviceWorker;
  if (sw?.controller) {
    return sw.ready.then((reg) => reg.showNotification(title, options)).catch((err) => {
      markFailed(err);
      throw err;
    });
  }
  let n;
  try {
    n = new globalThis.Notification(title, options);
  } catch (err) {
    markFailed(err);
    throw err;
  }
  n.onclick = () => {
    globalThis.focus?.();
    location.href = rootPrefix() + url;
    n.close?.();
  };
  return n;
}

// ---- Sent-once memory and single leader tab ---------------------------------------------

// Keys are stored per account ("<user id>|<key>"), so two accounts used in the same
// browser do not share "already sent" marks. Keys saved before this change have no
// account part and still count as sent for everyone (no repeat after the update).
// Old marks are dropped after KEEP_DAYS, except for a reminder that is still due:
// an overdue reminder is notified once, not again every few weeks.
function sentKeys(userId, keepKeys = new Set()) {
  const map = storage.get(SENT_KEY, {}) || {};
  const cutoff = Date.now() - KEEP_DAYS * 86_400_000;
  const prefix = `${userId}|`;
  const mine = new Set();
  let changed = false;
  for (const [k, t] of Object.entries(map)) {
    const scoped = k.includes('|');
    if (scoped && !k.startsWith(prefix)) continue; // another account's mark: leave it alone
    const key = scoped ? k.slice(prefix.length) : k;
    if (Date.parse(t) < cutoff && !keepKeys.has(key)) { delete map[k]; changed = true; continue; }
    mine.add(key);
  }
  if (changed) storage.trySet(SENT_KEY, map);
  return mine;
}

/** Records `key` as sent for this account. Returns false if it was already sent (by any tab). */
function claim(userId, key) {
  if (sentKeys(userId).has(key)) return false;
  const map = storage.get(SENT_KEY, {}) || {};
  map[`${userId}|${key}`] = new Date().toISOString();
  storage.trySet(SENT_KEY, map);
  return true;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** True if this tab is (or just became) the notifying tab. Write-then-verify avoids two leaders. */
async function becomeLeader(leaderKey) {
  const now = Date.now();
  const cur = storage.get(leaderKey, null);
  if (cur && cur.tab !== TAB_ID && cur.until > now) return false;
  storage.trySet(leaderKey, { tab: TAB_ID, until: now + LEADER_TTL_MS });
  await sleep(40 + Math.floor(Math.random() * 60));
  return storage.get(leaderKey, null)?.tab === TAB_ID;
}

function releaseLeader(leaderKey) {
  if (storage.get(leaderKey, null)?.tab === TAB_ID) storage.remove(leaderKey);
}

// ---- The notifier -------------------------------------------------------------------------

// Latest navigation counts (Reminders: due reminders; Dashboard: calls due today or
// overdue), sent on every page so the sidebar counts never depend on the open page.
const lastBadges = new Map();
const sendBadge = (detail) => {
  lastBadges.set(detail.key, detail);
  document.dispatchEvent(new CustomEvent('nav:badge', { detail }));
};
document.addEventListener('nav:badge-request', () => {
  for (const detail of lastBadges.values()) document.dispatchEvent(new CustomEvent('nav:badge', { detail }));
});

// Supabase mode (G8): only the notifying ("leader") tab reads the data; it sends the counts
// to the other open tabs of this browser, which then fetch nothing.
const badgeChannel = 'BroadcastChannel' in globalThis ? new BroadcastChannel('cm-notify-badges') : null;

/**
 * Starts checking for due reminders while the page is open.
 * @param {object} p
 * @param {object} p.data      data service
 * @param {Function} p.onInApp called with { title, body } for the daily in-app summary
 * @param {boolean} [p.leaderOnly] only the leader tab fetches; the others get the counts from it
 *                                 (default: on in Supabase mode, where every fetch reaches the server)
 */
export function startNotifier({ data, onInApp, userId = 'demo', leaderOnly = data?.mode === 'supabase' }) {
  const leaderKey = `${LEADER_KEY}.${userId}`;
  const release = () => {
    const wasLeader = storage.get(leaderKey, null)?.tab === TAB_ID;
    releaseLeader(leaderKey);
    if (leaderOnly && wasLeader) badgeChannel?.postMessage({ type: 'leader-gone', user: userId });
  };
  const shareBadges = () => {
    if (leaderOnly) badgeChannel?.postMessage({ type: 'badges', user: userId, badges: [...lastBadges.values()] });
  };
  const onBadgeMessage = (e) => {
    const m = e.data || {};
    if (!leaderOnly || m.user !== userId) return;
    if (m.type === 'badges') for (const detail of m.badges || []) sendBadge(detail);
    if (m.type === 'badges-request' && storage.get(leaderKey, null)?.tab === TAB_ID) shareBadges();
    if (m.type === 'leader-gone') setTimeout(tick, Math.floor(Math.random() * 200)); // someone takes over now
  };
  badgeChannel?.addEventListener('message', onBadgeMessage);
  if (leaderOnly) badgeChannel?.postMessage({ type: 'badges-request', user: userId });
  let running = false;
  let checks = 0;
  // Each finished check is counted on <html data-notify-checks="n" data-notify-leader="yes|no">,
  // so the automated tests can wait for a real check instead of a fixed time.
  const mark = (leader) => {
    checks += 1;
    document.documentElement.dataset.notifyChecks = String(checks);
    document.documentElement.dataset.notifyLeader = leader ? 'yes' : 'no';
    document.documentElement.dataset.notifyTab = TAB_ID;
  };

  async function tick() {
    if (running) {
      again = true; // a change arrived during a check: check once more afterwards
      return;
    }
    running = true;
    let leader = false;
    try {
      if (leaderOnly) {
        if (!(await becomeLeader(leaderKey))) return; // another tab reads the data and sends the counts
        leader = true;
      }
      const [settings, today, contacts, calls, reminders] = await Promise.all([
        data.settings.get(), data.settings.today(), data.contacts.list(), Promise.resolve([]), data.reminders.list(), // calls are not needed (due/overdue come from contacts)
      ]);
      const due = reminders.filter((r) => r.status === 'pending' && r.due_date <= today);
      sendBadge({ key: 'reminders', count: due.length });
      const dash = computeDashboard({ contacts, calls, reminders, today, upcomingWindowDays: settings.upcoming_window_days });
      sendBadge({ key: 'dashboard', count: dash.lists.toCall.length }); // the same count the Dashboard page shows
      shareBadges();

      if (!leader && !(await becomeLeader(leaderKey))) return;
      leader = true;
      const capability = notificationCapabilityNow();
      const plan = planNotifications({
        today,
        nowTime: toLocalTime(new Date().toISOString()), // India (IST)
        settings,
        dueReminders: due,
        calls: { dueToday: dash.totals.dueToday, overdue: dash.totals.overdue },
        contactsById: new Map(contacts.map((c) => [c.id, c])),
        sent: sentKeys(userId, new Set(due.map((r) => `reminder:${r.id}:${r.due_date}`))),
        browser: capability.usable && settings.notifications_enabled,
      });
      if (plan.inApp && claim(userId, plan.inApp.key)) onInApp?.(plan.inApp);
      for (const n of plan.browser) {
        if (!claim(userId, n.key)) continue;
        try {
          await showBrowserNotification(n);
        } catch (err) {
          console.warn('[notifications] could not show:', err.message);
          break; // the browser refuses: stop for now (the Settings panel explains it)
        }
      }
    } catch (err) {
      console.warn('[notifications]', err.message);
    } finally {
      running = false;
      mark(leader);
      if (again) {
        again = false;
        setTimeout(tick, 0);
      }
    }
  }
  let again = false;

  const timer = setInterval(tick, TICK_MS);
  const unsubscribe = data.subscribe(() => tick());
  // Back to this tab (or the computer woke up): check straight away.
  const onVisible = () => { if (!document.hidden) tick(); };
  document.addEventListener('visibilitychange', onVisible);
  addEventListener('pagehide', release);
  setTimeout(tick, 300); // after the page has drawn its layout
  return {
    tick,
    stop() {
      clearInterval(timer);
      unsubscribe();
      document.removeEventListener('visibilitychange', onVisible);
      removeEventListener('pagehide', release);
      badgeChannel?.removeEventListener('message', onBadgeMessage);
      release();
    },
  };
}
