// Shared application shell for every page in /pages.
//
// Each page's HTML contains only its own <main id="main"> content. This
// module wraps it with the sidebar (desktop), header, bottom tab bar
// (mobile), demo-mode indicator and theme menu, so the navigation is
// defined in exactly one place.
//
//   import { initLayout } from '../core/layout.js';
//   const shell = initLayout();          // reads <body data-page="…">
//   shell.setNavBadge('reminders', 3);

import { config, isDemoMode } from './config.js';
import { APP_TIME_ZONE } from '../domain/constants.js';
import { storage, sessionStore, PREF_KEYS } from './storage.js';
import { html, render, toElement, qs } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { installSelectMenus } from '../ui/select-menu.js';
import { installDropdowns } from '../ui/dropdown.js';
import { toast } from '../ui/toast.js';
import { avatar } from '../ui/components.js';
import { authService, setFlash } from '../services/auth-service.js';

export const NAV_ITEMS = [
  { key: 'dashboard', label: 'Dashboard', short: 'Home', href: 'dashboard.html', icon: 'layout-dashboard' },
  { key: 'contacts', label: 'Contacts', short: 'Contacts', href: 'contacts.html', icon: 'users' },
  { key: 'call-history', label: 'Call History', short: 'History', href: 'call-history.html', icon: 'history' },
  { key: 'calendar', label: 'Calendar', short: 'Calendar', href: 'calendar.html', icon: 'calendar-days' },
  { key: 'reminders', label: 'Reminders', short: 'Reminders', href: 'reminders.html', icon: 'bell' },
  { key: 'settings', label: 'Settings', short: 'Settings', href: 'settings.html', icon: 'settings' },
];

const THEMES = [
  { value: 'light', label: 'Light', icon: 'sun' },
  { value: 'dark', label: 'Dark', icon: 'moon' },
  { value: 'system', label: 'System', icon: 'monitor' },
];

// ---- Theme -----------------------------------------------------------------

export function getThemePreference() {
  const t = storage.get(PREF_KEYS.THEME, 'system');
  return ['light', 'dark', 'system'].includes(t) ? t : 'system';
}

const darkQuery = matchMedia('(prefers-color-scheme: dark)');

function applyTheme(pref) {
  const dark = pref === 'dark' || (pref === 'system' && darkQuery.matches);
  document.documentElement.classList.toggle('dark', dark);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0a0e17' : '#f5f6fa');
}

export function setThemePreference(pref) {
  storage.trySet(PREF_KEYS.THEME, pref);
  applyTheme(pref);
  document.dispatchEvent(new CustomEvent('theme:change', { detail: { pref } }));
}

darkQuery.addEventListener('change', () => {
  if (getThemePreference() === 'system') applyTheme('system');
});

// ---- Markup ----------------------------------------------------------------

function logo({ compact = false } = {}) {
  return html`
    <a href="dashboard.html" class="flex items-center gap-2.5 rounded-lg" aria-label="${config.APP_NAME} - Dashboard">
      <img src="../assets/icons/icon.svg" alt="" class="size-8 rounded-lg" width="32" height="32" />
      ${compact
        ? ''
        : html`<span class="leading-tight">
            <span class="block text-[15px] font-semibold tracking-tight text-ink">Connection</span>
            <span class="block text-xs font-medium text-ink-subtle">Manager</span>
          </span>`}
    </a>
  `;
}

function themeMenu() {
  const pref = getThemePreference();
  const current = THEMES.find((t) => t.value === pref);
  return html`
    <div data-dropdown data-theme-menu>
      <button type="button" class="btn btn-ghost btn-icon" data-dropdown-trigger aria-haspopup="menu" aria-expanded="false"
        aria-label="Theme: ${current.label}" title="Theme">
        <span data-theme-icon>${icon(document.documentElement.classList.contains('dark') ? 'moon' : 'sun')}</span>
      </button>
      <div data-dropdown-menu role="menu" class="menu min-w-40" hidden aria-label="Theme">
        ${THEMES.map(
          (t) => html`
            <button type="button" role="menuitemradio" class="menu-item" data-value="${t.value}" aria-checked="${String(t.value === pref)}">
              ${icon(t.icon, 'size-4 text-ink-subtle')}
              <span class="flex-1">${t.label}</span>
              <span class="${t.value === pref ? '' : 'invisible'}" data-check>${icon('check', 'size-4 text-brand-fg')}</span>
            </button>
          `,
        )}
      </div>
    </div>
  `;
}

function userMenu(user) {
  if (!user) return '';
  return html`
    <div data-dropdown data-user-menu>
      <button type="button" class="flex items-center gap-2 rounded-full p-0.5 pr-0.5 transition hover:bg-surface-2 sm:pr-2" data-dropdown-trigger
        aria-haspopup="menu" aria-expanded="false" aria-label="Account menu for ${user.full_name}">
        ${avatar(user.full_name, 'sm')}
        <span class="hidden max-w-32 truncate text-sm font-medium text-ink sm:block">${user.full_name}</span>
        ${icon('chevron-down', 'hidden size-4 text-ink-subtle sm:block')}
      </button>
      <div data-dropdown-menu role="menu" class="menu w-64" hidden aria-label="Account">
        <div class="px-2.5 pt-1.5 pb-2.5">
          <p class="truncate text-sm font-semibold text-ink">${user.full_name}</p>
          <p class="truncate text-xs text-ink-muted" data-user-email>${user.email}</p>
          ${isDemoMode() ? html`<span class="badge badge-warning mt-2">${icon('flask-conical', 'size-3')} ${user.is_sample ? 'Sample account' : 'Demo account'} · this browser only</span>` : ''}
        </div>
        <div class="menu-separator" role="separator"></div>
        <a href="settings.html" role="menuitem" class="menu-item">${icon('settings', 'size-4 text-ink-subtle')} Settings</a>
        <button type="button" role="menuitem" class="menu-item" data-value="sign-out" data-tone="danger">${icon('log-out', 'size-4')} Sign out</button>
      </div>
    </div>
  `;
}

function demoBadge() {
  if (!isDemoMode()) return '';
  return html`
    <span class="badge badge-warning" title="Data is stored in this browser only. Not connected to a database.">
      ${icon('flask-conical', 'size-3.5')}<span>Demo mode</span>
    </span>
  `;
}

function demoCard() {
  if (!isDemoMode()) return '';
  return html`
    <div class="rounded-xl border border-warning/25 bg-warning-soft p-3.5 text-warning-fg">
      <p class="flex items-center gap-2 text-sm font-semibold">${icon('flask-conical', 'size-4')} Demo mode</p>
      <p class="mt-1 text-xs leading-relaxed opacity-90">
        Data is stored in this browser only. No database or backend is connected yet.
      </p>
    </div>
  `;
}

function todayLabel() {
  return new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: APP_TIME_ZONE }).format(new Date()); // today in India
}

function shell(page, user) {
  const navLink = (item) => html`
    <a href="${item.href}" class="nav-link" ${item.key === page ? html`aria-current="page"` : ''}>
      ${icon(item.icon, 'size-[18px]')}
      <span class="flex-1">${item.label}</span>
      <span class="badge badge-danger hidden tabular-nums" data-nav-badge="${item.key}"></span>
    </a>
  `;
  const tabLink = (item) => html`
    <a href="${item.href}" class="tab-link relative" ${item.key === page ? html`aria-current="page"` : ''}>
      ${icon(item.icon, 'size-[22px]')}
      <span class="max-w-full truncate">${item.short}</span>
      <span class="absolute top-1 left-1/2 ml-1.5 hidden min-w-4 rounded-full bg-danger-solid px-1 text-center text-[10px] leading-4 font-semibold text-white tabular-nums"
        data-tab-badge="${item.key}"></span>
    </a>
  `;

  return html`
    <a href="#main" class="skip-link">Skip to content</a>

    <!-- Sidebar (desktop) -->
    <aside class="fixed inset-y-0 left-0 z-40 hidden w-64 flex-col border-r border-line bg-surface lg:flex" aria-label="Sidebar">
      <div class="flex h-16 items-center px-5">${logo()}</div>
      <nav class="flex-1 space-y-1 overflow-y-auto px-3 py-4" aria-label="Main">
        ${NAV_ITEMS.map(navLink)}
      </nav>
      <div class="space-y-3 p-4">
        ${demoCard()}
        ${config.SHOW_DEV_TOOLS
          ? html`<a href="ui-kit.html" class="nav-link text-xs" ${page === 'ui-kit' ? html`aria-current="page"` : ''}>
              ${icon('palette', 'size-4')} UI kit <span class="badge badge-neutral ml-auto">dev</span>
            </a>`
          : ''}
      </div>
    </aside>

    <div class="lg:pl-64">
      <!-- Header -->
      <header class="sticky top-0 z-30 border-b border-line bg-canvas/85 backdrop-blur-md supports-[backdrop-filter]:bg-canvas/70"
        style="padding-top: env(safe-area-inset-top)">
        <div class="flex h-16 w-full items-center gap-3 px-4 sm:px-6 lg:px-8">
          <div class="lg:hidden">${logo({ compact: true })}</div>
          <p class="hidden text-sm text-ink-muted lg:block" data-header-date>${todayLabel()}</p>
          <div class="ml-auto flex items-center gap-1.5">
            ${demoBadge()}
            <span data-header-actions class="flex items-center gap-1.5"></span>
            ${themeMenu()}
            ${userMenu(user)}
          </div>
        </div>
      </header>

      <div data-main-slot></div>
    </div>

    <!-- Bottom tab bar (mobile) -->
    <nav class="fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface/95 backdrop-blur-md lg:hidden" aria-label="Main"
      style="padding-bottom: env(safe-area-inset-bottom)">
      <div class="mx-auto grid max-w-lg grid-cols-6 px-1">${NAV_ITEMS.map(tabLink)}</div>
    </nav>
  `;
}

// ---- Public API ------------------------------------------------------------

let leaving = false;

/**
 * Signs out, leaves a message for the sign-in screen, and leaves the app.
 * Waits until the sign-out has really finished (with a server this is a
 * network call) before leaving the page, so the session cannot survive.
 */
export async function signOutAndLeave(message = 'You have been signed out.') {
  if (leaving) return;
  leaving = true;
  try {
    await authService.signOut();
  } catch (err) {
    leaving = false;
    toast(`Could not sign out: ${err.message}`, { type: 'error' });
    return;
  }
  setFlash(message);
  location.replace('../index.html');
}

export function initLayout({ user = null } = {}) {
  const page = document.body.dataset.page || '';
  const main = qs('#main');
  if (!main) throw new Error('layout: page is missing <main id="main">');

  main.classList.add('w-full', 'px-4', 'pt-6', 'pb-28', 'sm:px-6', 'lg:px-8', 'lg:pt-8', 'lg:pb-12');
  main.setAttribute('tabindex', '-1');

  const frag = toElement(shell(page, user));
  const slot = frag.querySelector('[data-main-slot]');
  slot.replaceWith(main);
  document.body.prepend(frag);

  installDropdowns();
  installSelectMenus(); // dropdown lists in the app design where the browser cannot style them (e.g. iPhone)

  // Theme menu
  const themeRoot = qs('[data-theme-menu]');
  themeRoot.addEventListener('dropdown:select', (e) => {
    const pref = e.detail.value;
    setThemePreference(pref);
    themeRoot.querySelectorAll('[role="menuitemradio"]').forEach((item) => {
      const on = item.dataset.value === pref;
      item.setAttribute('aria-checked', String(on));
      item.querySelector('[data-check]').classList.toggle('invisible', !on);
    });
    const label = THEMES.find((t) => t.value === pref).label;
    themeRoot.querySelector('[data-dropdown-trigger]').setAttribute('aria-label', `Theme: ${label}`);
  });
  const syncThemeIcon = () => {
    render(qs('[data-theme-icon]', themeRoot), icon(document.documentElement.classList.contains('dark') ? 'moon' : 'sun'));
  };
  document.addEventListener('theme:change', syncThemeIcon);
  darkQuery.addEventListener('change', syncThemeIcon);

  // Account menu
  qs('[data-user-menu]')?.addEventListener('dropdown:select', (e) => {
    if (e.detail.value === 'sign-out') signOutAndLeave();
  });

  // Signed out (or another account signed in) in another tab → leave this one too.
  authService.onChange(({ user: now, external }) => {
    if (!external || leaving) return;
    if (!now || (user && now.id !== user.id)) {
      leaving = true;
      setFlash(now ? 'You signed in with another account in another tab.' : 'You were signed out in another tab.', 'info');
      location.replace('../index.html');
    }
  });

  // Surface unexpected errors instead of failing silently.
  window.addEventListener('unhandledrejection', (e) => {
    console.error(e.reason);
    toast(e.reason?.message || 'Something went wrong.', { type: 'error' });
  });

  const titleSuffix = config.APP_NAME;
  const pageTitle = document.body.dataset.title;
  if (pageTitle) document.title = `${pageTitle} · ${titleSuffix}`;

  document.documentElement.classList.remove('cm-loading');

  // The sidebar counts are worked out after the page loads its data (on Reminders and
  // Settings only by the notifier, ~0.3 s later). The last counts are kept for this
  // browser tab, so a new page shows them at once instead of a count that disappears
  // and comes back ("blinks") on every page change.
  const badgeKey = `navBadges.${user?.id ?? 'anon'}`;
  const readBadges = () => {
    const v = sessionStore.get(badgeKey, {});
    return v && typeof v === 'object' ? v : {};
  };
  const showBadge = (key, count) => {
    const text = count > 99 ? '99+' : String(count);
    for (const el of document.querySelectorAll(`[data-nav-badge="${key}"], [data-tab-badge="${key}"]`)) {
      if (el.textContent !== text) el.textContent = text;
      el.classList.toggle('hidden', !count);
    }
  };
  for (const [key, count] of Object.entries(readBadges())) if (Number.isInteger(count)) showBadge(key, count);

  const api = {
    page,
    main,
    /** Shows a count badge on a nav item (0 hides it). */
    setNavBadge(key, count) {
      showBadge(key, count);
      sessionStore.trySet(badgeKey, { ...readBadges(), [key]: count }); // not remembered if storage is unavailable
    },
    /** Places page-specific buttons in the header (SafeHTML). */
    setHeaderActions(content) {
      render(qs('[data-header-actions]'), content);
    },
  };

  // Counts pushed by the reminder notifier (services/notification-service.js).
  document.addEventListener('nav:badge', (e) => api.setNavBadge(e.detail.key, e.detail.count));
  document.dispatchEvent(new Event('nav:badge-request'));
  return api;
}
