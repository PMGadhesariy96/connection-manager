// Safe HTML templating and small DOM helpers.
//
// SECURITY: every value interpolated into `html\`...\`` is HTML-escaped
// unless it is itself the result of `html` / `raw` (or an array of those).
// Contact names, notes and CSV data are user-controlled, so never build
// markup by string concatenation - always use `html`.

import { captureFocus, restoreFocus } from './focus.js';

class SafeHTML {
  constructor(value) {
    this.value = value;
  }
  toString() {
    return this.value;
  }
}

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };

export function escapeHTML(value) {
  return String(value).replace(/[&<>"'`]/g, (ch) => ESCAPES[ch]);
}

function toSafeString(value) {
  if (value == null || value === false || value === true) return '';
  if (value instanceof SafeHTML) return value.value;
  if (Array.isArray(value)) return value.map(toSafeString).join('');
  return escapeHTML(value);
}

/** Tagged template that escapes interpolations. */
export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += toSafeString(values[i]) + strings[i + 1];
  return new SafeHTML(out);
}

/** Marks a trusted, already-safe string as HTML. Never pass user data. */
export function raw(value) {
  return new SafeHTML(String(value ?? ''));
}

export function isSafeHTML(value) {
  return value instanceof SafeHTML;
}

/** Replaces an element's content with escaped/safe HTML or a Node. */
export function render(el, content) {
  // If the focused control is inside `el`, put focus back on its equivalent
  // after the re-render (keyboard and screen-reader users keep their place).
  const focus = captureFocus(el);
  if (content instanceof Node) {
    el.replaceChildren(content);
  } else {
    el.innerHTML = toSafeString(content);
  }
  if (focus) restoreFocus(focus, el);
  return el;
}

/** Creates a single element (or fragment if several) from safe HTML. */
export function toElement(content) {
  const tpl = document.createElement('template');
  tpl.innerHTML = toSafeString(content).trim();
  return tpl.content.childElementCount === 1 ? tpl.content.firstElementChild : tpl.content;
}

export const qs = (sel, root = document) => root.querySelector(sel);
export const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));

/**
 * Delegated event listener.
 * on(container, 'click', '[data-action="edit"]', (event, matchedEl) => …)
 */
export function on(root, type, selector, handler, options) {
  const listener = (event) => {
    const match = event.target instanceof Element ? event.target.closest(selector) : null;
    if (match && root.contains(match)) handler(event, match);
  };
  root.addEventListener(type, listener, options);
  return () => root.removeEventListener(type, listener, options);
}

/** Controls inside a clickable row that keep their own behaviour (never open the row). */
const ROW_CONTROLS = 'a, button, input, select, textarea, label, summary, [role="menu"], [role="menuitem"], [data-dropdown], [contenteditable="true"], [data-row-ignore]';

/**
 * Clicking a row (outside its buttons, links, checkboxes and menus) opens it:
 * `open(rowElement)` is called. Selecting text in a row does not open it.
 * Keyboard users use the row's own open button (its name), so rows add no extra tab stop.
 */
export function onRowClick(root, rowSelector, open) {
  return on(root, 'click', rowSelector, (event, row) => {
    if (event.target.closest(ROW_CONTROLS)) return;
    if (String(globalThis.getSelection?.() || '').trim()) return;
    open(row, event);
  });
}

let idCounter = 0;
export function uniqueId(prefix = 'cm') {
  idCounter += 1;
  return `${prefix}-${idCounter}`;
}

/** Only allow characters valid in a phone number for tel: links. */
export function telHref(phone) {
  const cleaned = String(phone ?? '').replace(/[^\d+]/g, '');
  return cleaned ? `tel:${cleaned}` : '';
}
