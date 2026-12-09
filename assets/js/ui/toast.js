// Non-blocking toast notifications, announced to screen readers.
//
//   toast('Contact saved');
//   toast('Could not save', { type: 'error' });
//   toast('Contact deleted', { action: { label: 'Undo', onClick: () => … } });

import { html, toElement } from './dom.js';
import { icon } from './icons.js';

const TYPES = {
  success: { icon: 'circle-check', cls: 'text-success-fg' },
  error: { icon: 'circle-x', cls: 'text-danger-fg' },
  warning: { icon: 'triangle-alert', cls: 'text-warning-fg' },
  info: { icon: 'info', cls: 'text-info-fg' },
};

const REGION_BASE = 'pointer-events-none fixed inset-x-0 top-[calc(4.5rem+env(safe-area-inset-top))] z-[60] flex flex-col items-center gap-2 px-4';

function region() {
  let el = document.getElementById('toast-region');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast-region';
    el.setAttribute('role', 'region');
    el.setAttribute('aria-label', 'Notifications');
    // A live region that already exists is announced reliably when a toast is
    // added to it (a region inserted together with its text often is not).
    el.setAttribute('aria-live', 'polite');
    el.setAttribute('aria-relevant', 'additions');
    // Placement chosen to stay clear of controls the user acts on next
    // (each case is covered by a UI test):
    //  - phones/tablets: top, just below the header (the bulk-action bar and
    //    tab bar live at the bottom there)
    //  - desktop: bottom-centre of the content area (page actions sit top-right,
    //    the bulk bar is pinned at the top, Settings' Restore button is right-aligned)
    document.body.append(el);
  }
  // Keep toasts above any open <dialog> (top layer) by moving the region inside it.
  const openDialog = [...document.querySelectorAll('dialog[open]')].pop();
  const parent = openDialog || document.body;
  if (el.parentElement !== parent) parent.append(el);
  // Batch 2.12: in a dialog the desktop toasts go to the top as well - at the bottom they covered
  // the dialog's Save button (e.g. "Could not reach the server", then Save again did nothing).
  el.className = openDialog ? `${REGION_BASE} lg:top-6` : `${REGION_BASE} lg:top-auto lg:bottom-6 lg:pl-64`;
  el.dataset.place = openDialog ? 'dialog' : 'page';
  return el;
}

export function toast(message, { type = 'success', duration = 4000, action = null } = {}) {
  const t = TYPES[type] || TYPES.info;
  const el = toElement(html`
    <div class="toast" ${type === 'error' ? html`role="alert"` : ''}>
      <span class="mt-0.5 ${t.cls}">${icon(t.icon, 'size-5')}</span>
      <p class="min-w-0 flex-1 pt-0.5 text-ink">${message}</p>
      ${action ? html`<button type="button" class="btn btn-ghost btn-sm text-brand-fg" data-toast-action>${action.label}</button>` : ''}
      <button type="button" class="btn btn-ghost btn-sm btn-icon" data-toast-close aria-label="Dismiss">${icon('x', 'size-4')}</button>
    </div>
  `);

  let timer;
  let hovered = false;
  const dismiss = () => {
    clearTimeout(timer);
    if (el.hasAttribute('data-leaving')) return;
    el.setAttribute('data-leaving', '');
    setTimeout(() => {
      // Keyboard focus was on the toast: move it somewhere sensible, not to <body>.
      const hadFocus = el.contains(document.activeElement);
      el.remove();
      if (hadFocus) (document.querySelector('dialog[open]') || document.querySelector('main'))?.focus({ preventScroll: true });
    }, 170);
  };
  const start = () => {
    clearTimeout(timer);
    if (duration > 0) timer = setTimeout(dismiss, duration);
  };
  const pause = () => clearTimeout(timer);

  el.querySelector('[data-toast-close]').addEventListener('click', dismiss);
  el.querySelector('[data-toast-action]')?.addEventListener('click', async () => {
    dismiss();
    try {
      await action.onClick?.();
    } catch (err) {
      toast(err?.message || 'That did not work. Please try again.', { type: 'error' });
    }
  });
  // Stays open while the pointer is over it or keyboard focus is in it (e.g. on Undo).
  el.addEventListener('mouseenter', () => { hovered = true; pause(); });
  el.addEventListener('mouseleave', () => { hovered = false; if (!el.contains(document.activeElement)) start(); });
  el.addEventListener('focusin', pause);
  el.addEventListener('focusout', (e) => { if (!hovered && !el.contains(e.relatedTarget)) start(); });

  region().append(el);
  start();
  return { dismiss };
}
