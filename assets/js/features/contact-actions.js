// One set of contact actions shared by every page (dashboard, contacts, …),
// so View / Edit / Call done / Follow-up / Delete behave identically everywhere.
//
// Deleting always follows the same safe process:
//   1. confirmation dialog stating exactly what will be removed
//      (the contact plus its call history and reminders)
//   2. the data layer keeps a previous version before deleting
//   3. a toast offers "Undo" - it puts back only what was deleted, so changes made
//      since are kept; Settings › Demo data also lists previous versions to restore

import { html } from '../ui/dom.js';
import { toast } from '../ui/toast.js';
import { confirmDialog, deleteAskingIfStorageFull } from '../ui/confirm.js';
import { pluralize } from '../core/utilities.js';
import { openContactDetails } from './contact-details.js';
import { openContactForm } from './contact-form.js';
import { openCallDoneDialog } from './call-done.js';
import { openFollowUpDialog } from './follow-up.js';

/**
 * Shows `message` with an Undo button when the action returned an undo id
 * (modes with capabilities.undo). Undo reverses only that action; later changes are kept.
 */
export function undoToast(data, message, undoId) {
  const canUndo = Boolean(undoId && data.capabilities?.undo);
  toast(message, {
    duration: canUndo ? 8000 : 4000,
    action: canUndo
      ? {
        label: 'Undo',
        onClick: async () => {
          try {
            const { skipped } = await data.undo(undoId);
            toast(skipped ? `Change undone, except ${skipped === 1 ? '1 contact that was' : `${skipped} contacts that were`} changed again since.` : 'Change undone.', { type: 'info' });
          } catch (err) {
            toast(err.message, { type: 'error' });
          }
        },
      }
      : null,
  });
}

/** What the delete confirmation may promise - only what this data mode really offers. */
function deleteSafetyNote(caps) {
  if (caps.undo && caps.previousVersions) {
    return html`<p class="mt-2" data-delete-safety>A copy of your data is kept first, so you can undo this straight away or restore it later from <strong>Settings › Demo data</strong>.</p>`;
  }
  if (caps.undo) return html`<p class="mt-2" data-delete-safety>You can undo this straight away.</p>`;
  return html`<p class="mt-2" data-delete-safety>This cannot be undone. Export a backup first if you might need this data again.</p>`;
}

/**
 * Confirms and deletes one or more contacts.
 * @returns {Promise<boolean>} true if deleted
 */
export async function confirmDeleteContacts(data, contacts) {
  const ids = contacts.map((c) => c.id);
  const impact = await data.contacts.deletionImpact(ids);
  const single = contacts.length === 1;
  const what = single ? contacts[0].full_name : pluralize(contacts.length, 'contact');
  const extras = [impact.calls && pluralize(impact.calls, 'call history entry', 'call history entries'), impact.reminders && pluralize(impact.reminders, 'reminder')].filter(Boolean);
  const ok = await confirmDialog({
    title: `Delete ${what}?`,
    message: `${single ? `${what} will be deleted` : `These ${what} will be deleted`}${extras.length ? `, together with ${extras.join(' and ')}` : ''}.`,
    details: deleteSafetyNote(data.capabilities || {}),
    confirmLabel: single ? 'Delete contact' : `Delete ${pluralize(contacts.length, 'contact')}`,
    tone: 'danger',
  });
  if (!ok) return false;
  const run = (opts) => (single ? data.contacts.remove(ids[0], opts) : data.contacts.bulkRemove(ids, opts));
  // Storage full: deleting frees space, but no safety copy fits. Ask before going ahead.
  const { done, result } = await deleteAskingIfStorageFull(run, {
    message: 'No copy of your data can be kept before this delete. To make room, the previous versions in Settings will be removed. Undo will still work for this delete.',
    confirmLabel: 'Delete without a copy',
  });
  if (!done) return false;
  undoToast(data, `${single ? what : pluralize(contacts.length, 'contact')} deleted.`, result?.undoId);
  return true;
}

/**
 * @param {Function} getCtx  () => ({ data, settings, today })
 */
export function createContactActions(getCtx) {
  const actions = {
    view: (c) => openContactDetails({ ...getCtx(), contactId: c.id, actions }),
    edit: (c) => openContactForm({ ...getCtx(), contact: c }),
    callDone: (c) => openCallDoneDialog({ ...getCtx(), contact: c }),
    followUp: (c) => openFollowUpDialog({ ...getCtx(), contact: c }),
    remove: (c) => confirmDeleteContacts(getCtx().data, [c]).catch((err) => toast(err.message, { type: 'error' })),
  };
  return actions;
}

/** Standard "more actions" menu items for a contact row/card. */
export function contactMenuItems(iconFn) {
  return html`
    <button type="button" role="menuitem" class="menu-item" data-value="view">${iconFn('user', 'size-4 text-ink-subtle')} View details</button>
    <button type="button" role="menuitem" class="menu-item" data-value="edit">${iconFn('pencil', 'size-4 text-ink-subtle')} Edit contact</button>
    <button type="button" role="menuitem" class="menu-item" data-value="call-done">${iconFn('check', 'size-4 text-ink-subtle')} Call done</button>
    <button type="button" role="menuitem" class="menu-item" data-value="follow-up">${iconFn('bell', 'size-4 text-ink-subtle')} Add follow-up</button>
    <div class="menu-separator" role="separator"></div>
    <button type="button" role="menuitem" class="menu-item" data-tone="danger" data-value="delete">${iconFn('trash-2', 'size-4')} Delete contact</button>
  `;
}

/** Maps a menu value to an action. */
export const MENU_ACTION = { view: 'view', edit: 'edit', 'call-done': 'callDone', 'follow-up': 'followUp', delete: 'remove' };
