// Dropdown menus via declarative markup + one delegated listener, so menus
// added later (table rows, cards) work automatically.
//
//   <div data-dropdown>
//     <button type="button" data-dropdown-trigger aria-haspopup="menu" aria-expanded="false">…</button>
//     <div data-dropdown-menu role="menu" class="menu" hidden>
//       <button type="button" role="menuitem" class="menu-item" data-value="edit">Edit</button>
//     </div>
//   </div>
//
// Selecting an item dispatches a bubbling `dropdown:select` event on the
// [data-dropdown] element with detail { value, item }.
//
// Menus use position:fixed, so they are never clipped by scrolling tables
// or cards, and flip upwards when there is no room below.
// NOTE: an ancestor with backdrop-filter / transform / filter becomes the
// containing block of a fixed menu, and if that ancestor also scrolls or hides
// overflow, the menu is clipped. Keep such effects off menu containers.

let openRoot = null;
let openedAt = 0;
let installed = false;

function items(menu) {
  return [...menu.querySelectorAll('[role="menuitem"]:not([disabled]), [role="menuitemradio"]:not([disabled])')];
}

function position(trigger, menu) {
  const r = trigger.getBoundingClientRect();
  const align = menu.closest('[data-dropdown]').dataset.dropdownAlign || 'right';
  menu.style.visibility = 'hidden';
  menu.hidden = false;
  const mw = menu.offsetWidth;
  const mh = menu.offsetHeight;
  const gap = 6;
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;

  let left = align === 'left' ? r.left : r.right - mw;
  left = Math.max(8, Math.min(left, vw - mw - 8));
  let top = r.bottom + gap;
  if (top + mh > vh - 8 && r.top - gap - mh > 8) top = r.top - gap - mh;

  // position:fixed is relative to the viewport - unless an ancestor has a
  // backdrop-filter / transform / filter (e.g. the blurred sticky header),
  // which then becomes the containing block. Measure where (0,0) really is
  // and compensate. The pop-in animation is paused so its transform does not
  // skew the measurement.
  menu.style.animation = 'none';
  menu.style.left = '0px';
  menu.style.top = '0px';
  const origin = menu.getBoundingClientRect();
  menu.style.animation = '';

  menu.style.left = `${left - origin.left}px`;
  menu.style.top = `${top - origin.top}px`;
  menu.style.visibility = '';
}

export function openDropdown(root, { focus = 'first' } = {}) {
  if (openRoot && openRoot !== root) closeDropdown(openRoot);
  const trigger = root.querySelector('[data-dropdown-trigger]');
  const menu = root.querySelector('[data-dropdown-menu]');
  position(trigger, menu);
  trigger.setAttribute('aria-expanded', 'true');
  openRoot = root;
  openedAt = performance.now();
  const list = items(menu);
  const checked = list.find((i) => i.getAttribute('aria-checked') === 'true');
  (focus === 'last' ? list.at(-1) : checked || list[0])?.focus({ preventScroll: true });
}

export function closeDropdown(root = openRoot, { returnFocus = false } = {}) {
  if (!root) return;
  const trigger = root.querySelector('[data-dropdown-trigger]');
  const menu = root.querySelector('[data-dropdown-menu]');
  menu.hidden = true;
  trigger.setAttribute('aria-expanded', 'false');
  if (openRoot === root) openRoot = null;
  if (returnFocus) trigger.focus();
}

export function installDropdowns() {
  if (installed) return;
  installed = true;

  document.addEventListener('click', (e) => {
    const trigger = e.target.closest?.('[data-dropdown-trigger]');
    if (trigger) {
      const root = trigger.closest('[data-dropdown]');
      if (openRoot === root) closeDropdown(root);
      else openDropdown(root);
      return;
    }
    const item = e.target.closest?.('[data-dropdown-menu] [role^="menuitem"]');
    if (item && openRoot?.contains(item)) {
      const root = openRoot;
      closeDropdown(root, { returnFocus: true });
      root.dispatchEvent(new CustomEvent('dropdown:select', { bubbles: true, detail: { value: item.dataset.value, item } }));
      return;
    }
    if (openRoot && !openRoot.contains(e.target)) closeDropdown(openRoot);
  });

  document.addEventListener('keydown', (e) => {
    const trigger = e.target.closest?.('[data-dropdown-trigger]');
    if (trigger && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      openDropdown(trigger.closest('[data-dropdown]'), { focus: e.key === 'ArrowUp' ? 'last' : 'first' });
      return;
    }
    if (!openRoot) return;
    const menu = openRoot.querySelector('[data-dropdown-menu]');
    const list = items(menu);
    const idx = list.indexOf(document.activeElement);
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation(); // don't also close a surrounding modal
      closeDropdown(openRoot, { returnFocus: true });
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      list[(idx + 1) % list.length]?.focus({ preventScroll: true });
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      list[(idx - 1 + list.length) % list.length]?.focus({ preventScroll: true });
    } else if (e.key === 'Home') {
      e.preventDefault();
      list[0]?.focus({ preventScroll: true });
    } else if (e.key === 'End') {
      e.preventDefault();
      list.at(-1)?.focus({ preventScroll: true });
    } else if (e.key === 'Tab') {
      closeDropdown(openRoot);
    }
  }, true);

  // Close when the page scrolls or resizes (the fixed menu would drift away
  // from its button) - but ignore scrolls inside the menu itself and the
  // incidental scroll a browser may fire right after opening/focusing.
  const closeOnMove = (e) => {
    if (!openRoot) return;
    if (e?.type === 'scroll' && (performance.now() - openedAt < 250 || openRoot.contains(e.target))) return;
    closeDropdown(openRoot);
  };
  window.addEventListener('resize', closeOnMove);
  window.addEventListener('scroll', closeOnMove, true);
}
