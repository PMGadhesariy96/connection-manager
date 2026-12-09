// Dropdown lists in the app's design on every browser.
//
// Chrome / Edge (135+) style the open list of a <select> with CSS alone
// (appearance: base-select, see src/tailwind.css). Browsers without that - Safari
// on iPhone / iPad / Mac and Firefox today - get this component instead, so the
// list looks the same everywhere.
//
// How it works: the real <select> stays in the page (visually hidden), so forms,
// `change` / `input` listeners, `select.value = …`, labels and tests keep working
// exactly as before. Next to it a button shows the chosen option and opens a list
// panel. It follows the WAI-ARIA "select-only combobox" pattern: the button has
// role="combobox" and keeps focus; the list is role="listbox"; the highlighted
// option is announced with aria-activedescendant.
// Keys: ↓ / ↑ / Home / End / PageUp / PageDown move, Enter / Space choose,
// Escape / Tab close, letters jump to a matching option.
//
// Every <select class="select"> is enhanced, also ones added later (dialogs,
// re-rendered lists). Tests can force this component in any browser with
// window.__cmSelectMode = 'js' (or keep the browser's list with 'native').

/** The ✓ shown beside the chosen option (built as DOM nodes, no HTML strings). */
function checkIcon() {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: 'cm-option-check' })) svg.setAttribute(k, v);
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', 'M20 6 9 17l-5-5');
  svg.append(path);
  return svg;
}
// (Guarded: the unit tests load modules in Node, which has no DOM.)
const proto = globalThis.HTMLSelectElement?.prototype;
const valueDesc = proto && Object.getOwnPropertyDescriptor(proto, 'value');
const indexDesc = proto && Object.getOwnPropertyDescriptor(proto, 'selectedIndex');

/** 'js' when this browser cannot style the open list of a <select> itself. */
export function selectMode() {
  const forced = globalThis.__cmSelectMode;
  if (forced === 'js' || forced === 'native') return forced;
  return globalThis.CSS?.supports?.('appearance', 'base-select') ? 'native' : 'js';
}

let installed = false;
let uid = 0;
let current = null; // the open list: { select, button, panel, active }

export function installSelectMenus() {
  if (!proto || selectMode() !== 'js' || !document.body) return;
  document.documentElement.dataset.selectMode = 'js';
  scan(document.body);
  if (installed) return;
  installed = true;
  new MutationObserver((muts) => {
    for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1) scan(n);
  }).observe(document.body, { childList: true, subtree: true });
  // Close when tapping elsewhere, or when the page scrolls / resizes (the list would drift).
  document.addEventListener('pointerdown', (e) => {
    if (current && !current.panel.contains(e.target) && !current.button.contains(e.target)) close();
  }, true);
  const onMove = (e) => {
    if (current && !(e.type === 'scroll' && current.panel.contains(e.target))) close();
  };
  addEventListener('scroll', onMove, true);
  addEventListener('resize', onMove);
}

function scan(node) {
  if (node.matches?.('select.select')) enhance(node);
  node.querySelectorAll?.('select.select').forEach(enhance);
}

function enhance(select) {
  if (select.dataset.cmNative !== undefined || select.multiple || select.size > 1) return;
  const id = ++uid;
  const button = document.createElement('button');
  button.type = 'button';
  button.id = `cm-select-${id}`;
  button.setAttribute('role', 'combobox');
  button.setAttribute('aria-haspopup', 'listbox');
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', `cm-listbox-${id}`);
  button.dataset.cmSelectButton = '';
  const valueEl = document.createElement('span');
  valueEl.className = 'cm-select-value';
  button.append(valueEl);

  // The name: the select's aria-label, or its <label> (which keeps working: a click on
  // it focuses the hidden select, and that focus moves on to the button).
  const label = select.labels?.[0];
  if (select.getAttribute('aria-label')) button.setAttribute('aria-label', select.getAttribute('aria-label'));
  else if (label) {
    label.id ||= `cm-select-label-${id}`;
    button.setAttribute('aria-labelledby', label.id);
  }

  select.dataset.cmNative = '';
  select.tabIndex = -1;
  select.setAttribute('aria-hidden', 'true');
  select.after(button);

  const sync = () => {
    button.className = `${select.className} cm-select-button`;
    button.disabled = select.disabled;
    button.hidden = select.hidden;
    for (const a of ['aria-invalid', 'aria-describedby']) {
      if (select.hasAttribute(a)) button.setAttribute(a, select.getAttribute(a));
      else button.removeAttribute(a);
    }
    const opt = select.options[select.selectedIndex];
    button.firstChild.textContent = opt ? opt.textContent : '';
    button.dataset.value = select.value;
    if (current?.select === select) renderOptions();
  };
  // Code that sets select.value / selectedIndex directly (no event) updates the button too.
  Object.defineProperty(select, 'value', { configurable: true, get() { return valueDesc.get.call(this); }, set(v) { valueDesc.set.call(this, v); sync(); } });
  Object.defineProperty(select, 'selectedIndex', { configurable: true, get() { return indexDesc.get.call(this); }, set(v) { indexDesc.set.call(this, v); sync(); } });
  new MutationObserver(sync).observe(select, { attributes: true, attributeFilter: ['class', 'disabled', 'hidden', 'aria-invalid', 'aria-describedby'], childList: true, subtree: true, characterData: true });
  select.addEventListener('change', sync);
  select.addEventListener('focus', () => button.focus());
  select.cmSync = sync;
  sync();

  button.addEventListener('click', () => (current?.select === select ? close() : open(select, button)));
  button.addEventListener('keydown', (e) => onKey(e, select, button));
}

// ---- Open / close ----------------------------------------------------------------------

function open(select, button, active = select.selectedIndex) {
  if (button.disabled) return;
  close();
  const panel = document.createElement('div');
  panel.id = button.getAttribute('aria-controls');
  panel.className = 'cm-listbox';
  panel.setAttribute('role', 'listbox');
  panel.tabIndex = -1;
  panel.dataset.cmListbox = '';
  if (button.getAttribute('aria-labelledby')) panel.setAttribute('aria-labelledby', button.getAttribute('aria-labelledby'));
  else if (button.getAttribute('aria-label')) panel.setAttribute('aria-label', button.getAttribute('aria-label'));
  // Inside a modal <dialog> the list must be in the dialog (top layer) to show above it.
  (button.closest('dialog') || document.body).append(panel);
  current = { select, button, panel, active: firstEnabled(select, active, 1) };
  renderOptions();
  position();
  button.setAttribute('aria-expanded', 'true');
  panel.addEventListener('pointermove', (e) => {
    const o = e.target.closest('[role="option"]');
    if (o && Number(o.dataset.index) !== current.active && o.getAttribute('aria-disabled') !== 'true') setActive(Number(o.dataset.index), false);
  });
  panel.addEventListener('click', (e) => {
    const o = e.target.closest('[role="option"]');
    if (o && o.getAttribute('aria-disabled') !== 'true') choose(Number(o.dataset.index));
  });
}

function close({ focus = false } = {}) {
  if (!current) return;
  const { button, panel } = current;
  current = null;
  panel.remove();
  button.setAttribute('aria-expanded', 'false');
  button.removeAttribute('aria-activedescendant');
  if (focus) button.focus();
}

function renderOptions() {
  const { select, panel, button } = current;
  panel.replaceChildren(...[...select.options].map((o, i) => {
    const el = document.createElement('div');
    el.id = `${panel.id}-o${i}`;
    el.className = 'cm-option';
    el.setAttribute('role', 'option');
    el.dataset.index = String(i);
    el.dataset.value = o.value;
    el.setAttribute('aria-selected', String(i === select.selectedIndex));
    if (o.disabled) el.setAttribute('aria-disabled', 'true');
    if (o.hidden) el.hidden = true;
    const text = document.createElement('span');
    text.className = 'cm-option-text';
    text.textContent = o.textContent;
    el.append(text);
    if (i === select.selectedIndex) el.append(checkIcon());
    return el;
  }));
  if (current.active >= select.options.length) current.active = select.selectedIndex;
  setActive(current.active, true);
  if (button.disabled) close();
}

function setActive(i, scroll = true) {
  const { panel, button } = current;
  current.active = i;
  for (const el of panel.querySelectorAll('[data-active]')) el.removeAttribute('data-active');
  const el = panel.querySelector(`[data-index="${i}"]`);
  if (!el) return button.removeAttribute('aria-activedescendant');
  el.dataset.active = '';
  button.setAttribute('aria-activedescendant', el.id);
  if (scroll) el.scrollIntoView({ block: 'nearest' });
}

/** Places the list under the button (above when there is no room), inside the screen. */
function position() {
  const { button, panel } = current;
  const r = button.getBoundingClientRect();
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  const gap = 6;
  const below = vh - r.bottom - gap - 8;
  const above = r.top - gap - 8;
  const up = below < Math.min(240, panel.scrollHeight) && above > below;
  panel.style.minWidth = `${r.width}px`;
  panel.style.maxWidth = `${Math.max(r.width, vw - 16)}px`;
  panel.style.maxHeight = `${Math.max(120, Math.min(up ? above : below, vh * 0.7))}px`;
  // A transformed ancestor (e.g. an animating dialog) moves position:fixed: measure and compensate.
  panel.style.left = '0px';
  panel.style.top = '0px';
  const origin = panel.getBoundingClientRect();
  const w = panel.offsetWidth;
  const h = panel.offsetHeight;
  const left = Math.max(8, Math.min(r.left, vw - w - 8));
  const top = up ? r.top - gap - h : r.bottom + gap;
  panel.style.left = `${left - origin.left}px`;
  panel.style.top = `${top - origin.top}px`;
}

function choose(i) {
  const { select } = current;
  close({ focus: true });
  if (i === select.selectedIndex) return;
  indexDesc.set.call(select, i);
  select.cmSync?.();
  select.dispatchEvent(new Event('input', { bubbles: true }));
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

// ---- Keyboard ---------------------------------------------------------------------------

/** The nearest usable option from `from` in the direction `step` (then the other way). */
function firstEnabled(select, from, step) {
  const n = select.options.length;
  const usable = (i) => !select.options[i].disabled && !select.options[i].hidden;
  const start = Math.max(0, Math.min(n - 1, from));
  for (let i = start; i >= 0 && i < n; i += step) if (usable(i)) return i;
  for (let i = start; i >= 0 && i < n; i -= step) if (usable(i)) return i;
  return Math.max(0, select.selectedIndex);
}

let typed = '';
let typedAt = 0;
function matchTyped(select, ch, start) {
  const now = Date.now();
  typed = now - typedAt > 600 ? ch : typed + ch;
  typedAt = now;
  const opts = [...select.options];
  const n = opts.length;
  const find = (s, from) => {
    for (let k = 0; k < n; k++) {
      const i = (from + k) % n;
      if (!opts[i].disabled && !opts[i].hidden && opts[i].textContent.trim().toLowerCase().startsWith(s)) return i;
    }
    return -1;
  };
  // Repeating one letter cycles through the options that start with it.
  const same = typed.length > 1 && [...typed].every((c) => c === typed[0]);
  return same ? find(typed[0], start + 1) : find(typed, typed.length === 1 ? start + 1 : start);
}

function onKey(e, select, button) {
  const isOpen = current?.select === select;
  const k = e.key;
  if (!isOpen) {
    if (['ArrowDown', 'ArrowUp', 'Enter', ' ', 'Home', 'End'].includes(k)) {
      e.preventDefault();
      const start = k === 'Home' ? firstEnabled(select, 0, 1) : k === 'End' ? firstEnabled(select, select.options.length - 1, -1) : select.selectedIndex;
      open(select, button, start);
    } else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const i = matchTyped(select, k.toLowerCase(), select.selectedIndex);
      if (i >= 0) open(select, button, i);
    }
    return;
  }
  const last = select.options.length - 1;
  const move = (to, step) => {
    e.preventDefault();
    setActive(firstEnabled(select, to, step));
  };
  switch (k) {
    case 'ArrowDown': return e.altKey ? undefined : move(current.active + 1, 1);
    case 'ArrowUp':
      if (e.altKey) { e.preventDefault(); return choose(current.active); }
      return move(current.active - 1, -1);
    case 'Home': return move(0, 1);
    case 'End': return move(last, -1);
    case 'PageDown': return move(current.active + 10, 1);
    case 'PageUp': return move(current.active - 10, -1);
    case 'Enter':
    case ' ':
      e.preventDefault();
      return choose(current.active);
    case 'Escape':
      // Close only the list, not a surrounding dialog.
      e.preventDefault();
      e.stopPropagation();
      return close({ focus: true });
    case 'Tab':
      return close();
    default:
      if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const i = matchTyped(select, k.toLowerCase(), current.active);
        if (i >= 0) {
          e.preventDefault();
          setActive(i);
        }
      }
  }
  return undefined;
}
