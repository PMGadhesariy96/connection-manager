// Accessible modal built on the native <dialog> element.
// Native showModal() gives us focus trapping, Esc handling, the top layer
// and inert background for free. On phones it appears as a bottom sheet.
//
//   const m = openModal({
//     title: 'Add contact',
//     description: 'Optional subtitle',
//     body: html`<p>…</p>`,          // SafeHTML or Node
//     footer: html`<button …>`,     // optional
//     size: 'md',                    // 'sm' | 'md' | 'lg'
//     asForm: true,                  // wraps body+footer in a <form>
//     onSubmit: (event, form, m) => {},
//     onClose: (returnValue) => {},
//     dismissible: true,             // Esc / backdrop / × close it
//   });
//   m.close('saved');

import { html, render, uniqueId } from './dom.js';
import { captureFocus, restoreFocus } from './focus.js';
import { icon } from './icons.js';

let openCount = 0;

export function openModal({
  title,
  description = '',
  body = '',
  footer = null,
  size = 'md',
  asForm = false,
  onSubmit = null,
  onClose = null,
  dismissible = true,
  initialFocus = null,
} = {}) {
  const titleId = uniqueId('modal-title');
  const descId = description ? uniqueId('modal-desc') : null;
  const previouslyFocused = document.activeElement;
  // How to find the opener again if the page re-renders it while the dialog is open.
  const openerFocus = captureFocus(document.body);

  const dialog = document.createElement('dialog');
  dialog.className = `modal modal-${size}`;
  dialog.setAttribute('aria-labelledby', titleId);
  if (descId) dialog.setAttribute('aria-describedby', descId);

  const panel = document.createElement(asForm ? 'form' : 'div');
  panel.className = 'modal-panel';
  if (asForm) panel.noValidate = true;

  render(
    panel,
    html`
      <header class="modal-header">
        <div class="min-w-0">
          <h2 id="${titleId}" class="text-lg font-semibold tracking-tight text-ink [overflow-wrap:anywhere]">${title}</h2>
          ${description ? html`<p id="${descId}" class="mt-1 text-sm text-ink-muted [overflow-wrap:anywhere]">${description}</p>` : ''}
        </div>
        ${dismissible
          ? html`<button type="button" class="btn btn-ghost btn-sm btn-icon -mt-1 -mr-2 shrink-0" data-modal-close aria-label="Close">
              ${icon('x', 'size-4')}
            </button>`
          : ''}
      </header>
      <div class="modal-body" data-modal-body></div>
      ${footer ? html`<footer class="modal-footer" data-modal-footer></footer>` : ''}
    `,
  );

  const bodyEl = panel.querySelector('[data-modal-body]');
  if (body instanceof Node) bodyEl.append(body);
  else render(bodyEl, body);

  const footerEl = panel.querySelector('[data-modal-footer]');
  if (footerEl) {
    if (footer instanceof Node) footerEl.append(footer);
    else render(footerEl, footer);
  }

  dialog.append(panel);
  document.body.append(dialog);

  let closed = false;
  const api = {
    el: dialog,
    panel,
    body: bodyEl,
    footer: footerEl,
    form: asForm ? panel : null,
    close(returnValue = '') {
      if (closed) return;
      closed = true;
      dialog.close(returnValue);
    },
  };

  dialog.addEventListener('cancel', (e) => {
    if (!dismissible) e.preventDefault();
  });
  dialog.addEventListener('click', (e) => {
    // A click whose target is the <dialog> itself is on the backdrop.
    if (e.target === dialog && dismissible) api.close('dismiss');
    if (e.target.closest?.('[data-modal-close]')) api.close('dismiss');
  });
  dialog.addEventListener('close', () => {
    closed = true;
    openCount = Math.max(0, openCount - 1);
    if (openCount === 0) document.documentElement.style.removeProperty('overflow');
    dialog.remove();
    if (previouslyFocused instanceof HTMLElement && previouslyFocused.isConnected) previouslyFocused.focus();
    else restoreFocus(openerFocus, document.querySelector('main') || document.body);
    onClose?.(dialog.returnValue);
  });

  if (asForm && onSubmit) {
    // One save at a time: a quick second click (or Enter) while the first is still
    // saving is ignored, so nothing is saved twice.
    let submitting = false;
    panel.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submitting) return;
      submitting = true;
      try {
        await onSubmit(e, panel, api);
      } finally {
        submitting = false;
      }
    });
  }

  openCount += 1;
  document.documentElement.style.overflow = 'hidden';
  dialog.showModal();

  const focusTarget =
    (typeof initialFocus === 'string' ? panel.querySelector(initialFocus) : initialFocus) ||
    panel.querySelector('[autofocus]') ||
    bodyEl.querySelector('input:not([type=hidden]):not([disabled]), select, textarea');
  // Don't pop up the on-screen keyboard on phones just by opening a modal.
  const isTouch = matchMedia('(pointer: coarse)').matches;
  if (focusTarget && !(isTouch && /INPUT|TEXTAREA/.test(focusTarget.tagName) && !initialFocus)) {
    focusTarget.focus();
  } else {
    panel.setAttribute('tabindex', '-1');
    panel.focus({ preventScroll: true });
  }

  return api;
}
