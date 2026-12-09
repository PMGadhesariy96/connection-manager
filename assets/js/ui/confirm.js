// Promise-based confirmation dialog.
//
//   if (await confirmDialog({ title: 'Delete contact?', message: '…', tone: 'danger', confirmLabel: 'Delete' })) { … }

import { html } from './dom.js';
import { icon } from './icons.js';
import { openModal } from './modal.js';

const TONES = {
  danger: { btn: 'btn-danger', icon: 'triangle-alert', ring: 'bg-danger-soft text-danger-fg' },
  warning: { btn: 'btn-primary', icon: 'circle-alert', ring: 'bg-warning-soft text-warning-fg' },
  primary: { btn: 'btn-primary', icon: 'info', ring: 'bg-brand-soft text-brand-fg' },
};

export function confirmDialog({
  title = 'Are you sure?',
  message = '',
  details = null, // optional SafeHTML shown under the message
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'primary',
} = {}) {
  const t = TONES[tone] || TONES.primary;
  return new Promise((resolve) => {
    let result = false;
    const m = openModal({
      title,
      size: 'sm',
      body: html`
        <div class="flex gap-4">
          <div class="grid size-10 shrink-0 place-items-center rounded-full ${t.ring}">${icon(t.icon, 'size-5')}</div>
          <div class="min-w-0 pt-1 text-sm leading-relaxed text-ink-muted">
            <p>${message}</p>
            ${details || ''}
          </div>
        </div>
      `,
      footer: html`
        <button type="button" class="btn btn-secondary" data-cancel>${cancelLabel}</button>
        <button type="button" class="btn ${t.btn}" data-confirm>${confirmLabel}</button>
      `,
      // For destructive actions, the safe choice gets initial focus.
      initialFocus: tone === 'danger' ? '[data-cancel]' : '[data-confirm]',
      onClose: () => resolve(result),
    });
    m.footer.querySelector('[data-cancel]').addEventListener('click', () => m.close('cancel'));
    m.footer.querySelector('[data-confirm]').addEventListener('click', () => {
      result = true;
      m.close('confirm');
    });
  });
}

/**
 * Runs a delete. If browser storage is too full to keep a safety copy first
 * (error code 'no_room_for_copy'), asks the user and, on yes, runs it again
 * without the copy. Returns { done: false } if the user said no.
 */
export async function deleteAskingIfStorageFull(run, { message, confirmLabel }) {
  try {
    return { done: true, result: await run() };
  } catch (err) {
    if (err?.code !== 'no_room_for_copy') throw err;
    const go = await confirmDialog({ title: 'Browser storage is full', message, confirmLabel, tone: 'danger' });
    if (!go) return { done: false };
    return { done: true, result: await run({ withoutCopyIfFull: true }) };
  }
}
