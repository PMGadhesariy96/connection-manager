// Keeps keyboard focus in place when part of the page is re-rendered.
//
// Pages re-render whole regions (lists, tabs, pagination, filter chips) after
// every change. Without help, the focused button is removed with the old HTML
// and focus falls back to <body>, so a keyboard or screen-reader user is sent
// back to the top of the page. Before a region is replaced we remember WHICH
// control had focus (by its stable attributes, not the element itself) and
// afterwards focus the equivalent control in the new HTML. If it no longer
// exists (e.g. the row left the list, or "Next" became disabled), focus moves
// to the nearest surviving group (preferring its current/selected item), and
// finally to the region itself - never to <body>.
//
// A control can name itself with data-focus-key="…" when its other attributes
// change between renders (e.g. pagination "Next", whose target page changes).

// Attributes that describe state, not identity - never part of a key.
const VOLATILE = /^(data-(state|loading|count|value-label|tooltip|open)|aria-(selected|pressed|current|expanded|checked|label|describedby|invalid)|tabindex|class|style|disabled|title|id|value|href|for)$/;
const ESC = (v) => (globalThis.CSS?.escape ? CSS.escape(v) : String(v).replace(/["\\]/g, '\\$&'));

function ownSelector(el) {
  const tag = el.tagName.toLowerCase();
  const fk = el.getAttribute('data-focus-key');
  if (fk) return `${tag}[data-focus-key="${ESC(fk)}"]`;
  const parts = [];
  for (const a of el.attributes) {
    if (VOLATILE.test(a.name)) continue;
    if (!(a.name.startsWith('data-') || ['name', 'role', 'type', 'aria-controls'].includes(a.name))) continue;
    parts.push(a.value === '' ? `[${a.name}]` : `[${a.name}="${ESC(a.value)}"]`);
  }
  return parts.length ? tag + parts.join('') : null;
}

const identifying = (el) => [...el.attributes].some((a) => a.name.startsWith('data-') && a.value !== '' && !VOLATILE.test(a.name));

/** A CSS selector that finds this control again after a re-render (or null). */
export function focusKey(el) {
  if (!(el instanceof Element) || el === document.body || el === document.documentElement) return null;
  let sel = ownSelector(el);
  if (!sel) return null;
  // Scope it by identifying ancestors (row ids, menus, sections) until unique.
  let a = el.parentElement;
  for (let i = 0; a && a !== document.body && i < 6; a = a.parentElement) {
    if (document.querySelectorAll(sel).length <= 1) break;
    if (!identifying(a)) continue;
    const s = ownSelector(a);
    if (s) {
      sel = `${s} ${sel}`;
      i += 1;
    }
  }
  return document.querySelectorAll(sel).length === 1 ? sel : null;
}

export function isFocusable(el) {
  if (!el || !el.isConnected || el.disabled || el.closest('[hidden],[inert]')) return false;
  if (!el.getClientRects().length) return false;
  return el.tabIndex >= 0 || el.hasAttribute('tabindex');
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Focus inside `group`: its current / selected item first, then the first focusable control. */
function focusWithin(group) {
  const preferred = group.querySelector('[aria-current="page"], [aria-selected="true"], [aria-pressed="true"]');
  const target = isFocusable(preferred) ? preferred : [...group.querySelectorAll(FOCUSABLE)].find(isFocusable);
  if (!target) return false;
  target.focus({ preventScroll: true });
  return true;
}

/**
 * Remembers the focused control if it is inside `container`.
 * @returns {object|null} state for restoreFocus()
 */
export function captureFocus(container) {
  const el = document.activeElement;
  if (!el || el === document.body || !container?.contains(el) || el === container) return null;
  const groups = [];
  for (let a = el.parentElement; a && a !== container && a !== document.body; a = a.parentElement) {
    if (identifying(a)) {
      const k = focusKey(a);
      if (k) groups.push(k);
    }
  }
  return {
    key: focusKey(el),
    groups,
    selection: typeof el.selectionStart === 'number' ? [el.selectionStart, el.selectionEnd] : null,
  };
}

/** Puts focus back on the equivalent control (see the header comment for the fallbacks). */
export function restoreFocus(state, container) {
  if (!state) return;
  if (document.activeElement && document.activeElement !== document.body && document.activeElement.isConnected) return; // focus is fine
  const same = state.key && document.querySelector(state.key);
  if (isFocusable(same)) {
    same.focus({ preventScroll: true });
    if (state.selection && typeof same.setSelectionRange === 'function') {
      try {
        same.setSelectionRange(...state.selection);
      } catch { /* not a text field */ }
    }
    return;
  }
  for (const g of state.groups) {
    const group = document.querySelector(g);
    if (group && focusWithin(group)) return;
  }
  if (container?.isConnected) {
    if (!isFocusable(container)) container.setAttribute('tabindex', '-1');
    container.focus({ preventScroll: true });
  }
}
