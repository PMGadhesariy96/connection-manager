// Reminder dialogs and actions shared by the Reminders page, the Dashboard
// and contact details: add/edit form, snooze, complete, reopen, delete.

import { html, uniqueId } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { openModal } from '../ui/modal.js';
import { toast } from '../ui/toast.js';
import { confirmDialog } from '../ui/confirm.js';
import { getFormValues, showFieldErrors, clearFieldErrors, setButtonLoading } from '../ui/forms.js';
import { REMINDER_TYPES } from '../domain/constants.js';
import { SNOOZE_OPTIONS } from '../domain/reminders.js';
import { addDays } from '../domain/scheduler.js';
import { formatDate } from '../core/utilities.js';

const EDITABLE_TYPES = REMINDER_TYPES.filter((t) => t.value !== 'birthday');

export const REMINDER_ICON = { follow_up: 'phone-call', birthday: 'cake', important_date: 'calendar-days', custom: 'bell' };

/** "More" menu items for a snooze dropdown. */
export function snoozeMenuItems() {
  return html`
    ${SNOOZE_OPTIONS.map((o) => html`<button type="button" role="menuitem" class="menu-item" data-value="${o.value}">${o.label}</button>`)}
    <div class="menu-separator" role="separator"></div>
    <button type="button" role="menuitem" class="menu-item" data-value="pick">${icon('calendar', 'size-4 text-ink-subtle')} Pick a date…</button>`;
}

export function snoozeMenu(r, { size = 'btn-sm' } = {}) {
  return html`
    <div data-dropdown data-snooze-menu="${r.id}">
      <button type="button" class="btn btn-secondary ${size}" data-dropdown-trigger aria-haspopup="menu" aria-expanded="false" aria-label="Snooze ${r.title}">
        ${icon('clock', 'size-4')}<span class="hidden sm:inline">Snooze</span>
      </button>
      <div data-dropdown-menu role="menu" class="menu" hidden>${snoozeMenuItems()}</div>
    </div>`;
}

/** Runs a snooze choice from a snooze menu ('1' | '3' | '7' | 'pick'). */
export async function snoozeReminder(data, reminder, choice, today) {
  if (choice === 'pick') return openSnoozeDatePicker(data, reminder, today);
  const r = await data.reminders.snooze(reminder.id, { days: Number(choice) });
  toast(`Snoozed until ${formatDate(r.due_date, 'short-weekday')}.`);
  return r;
}

function openSnoozeDatePicker(data, reminder, today) {
  const id = uniqueId('snooze-date');
  return openModal({
    title: 'Snooze until',
    description: reminder.title,
    size: 'sm',
    asForm: true,
    body: html`<div data-field><label class="label" for="${id}">Date</label><input class="input" type="date" id="${id}" name="date" min="${addDays(today, 1)}" value="${addDays(today, 1)}" /></div>`,
    footer: html`<button type="button" class="btn btn-secondary" data-modal-close>Cancel</button><button type="submit" class="btn btn-primary">${icon('clock', 'size-4')} Snooze</button>`,
    onSubmit: async (_e, form, m) => {
      clearFieldErrors(form);
      try {
        const r = await data.reminders.snooze(reminder.id, { date: getFormValues(form).date });
        m.close('saved');
        toast(`Snoozed until ${formatDate(r.due_date, 'short-weekday')}.`);
      } catch (err) {
        if (err.fieldErrors) showFieldErrors(form, err.fieldErrors);
        else toast(err.message, { type: 'error' });
      }
    },
  });
}

const completing = new Set(); // reminder ids being marked done (a quick second click is ignored)

export async function completeReminder(data, reminder) {
  if (completing.has(reminder.id)) return;
  completing.add(reminder.id);
  try {
    const { next } = await data.reminders.complete(reminder.id);
    // Undo: reopen() also takes back the next repeat's copy while it is untouched.
    toast(next ? `Done. Next reminder on ${formatDate(next.due_date)}.` : `Done: ${reminder.title}`, {
      action: { label: 'Undo', onClick: () => data.reminders.reopen(reminder.id) },
    });
  } finally {
    completing.delete(reminder.id);
  }
}

export async function deleteReminder(data, reminder) {
  const ok = await confirmDialog({ title: 'Delete reminder?', message: `"${reminder.title}" will be deleted. This cannot be undone.`, confirmLabel: 'Delete reminder', tone: 'danger' });
  if (!ok) return false;
  await data.reminders.remove(reminder.id);
  toast('Reminder deleted.');
  return true;
}

/**
 * Add or edit a reminder (not birthdays - those follow the contact's birthday).
 * @param p { data, reminder?, contacts, today, presetContactId? }
 */
export function openReminderForm({ data, reminder = null, contacts, today, presetContactId = null }) {
  const isEdit = Boolean(reminder);
  const r = reminder || { type: presetContactId ? 'follow_up' : 'custom', contact_id: presetContactId, title: '', due_date: addDays(today, 1), repeat: 'none', notes: '' };
  const ids = Object.fromEntries(['type', 'contact', 'title', 'date', 'repeat', 'notes'].map((k) => [k, uniqueId(`rf-${k}`)]));
  const sorted = [...contacts].sort((a, b) => a.full_name.localeCompare(b.full_name));
  const m = openModal({
    title: isEdit ? 'Edit reminder' : 'Add reminder',
    description: isEdit ? '' : 'Follow-ups, important dates and other things to remember. Birthdays are added automatically from contacts.',
    asForm: true,
    body: html`
      <div class="grid gap-4 sm:grid-cols-2">
        <div data-field>
          <label class="label" for="${ids.type}">Type</label>
          <select class="select" id="${ids.type}" name="type">${EDITABLE_TYPES.map((t) => html`<option value="${t.value}" ${t.value === r.type ? 'selected' : ''}>${t.label}</option>`)}</select>
        </div>
        <div data-field>
          <label class="label" for="${ids.contact}">Contact <span class="font-normal text-ink-subtle" data-contact-optional>(optional)</span></label>
          <select class="select" id="${ids.contact}" name="contact_id">
            <option value="">No contact</option>
            ${sorted.map((c) => html`<option value="${c.id}" ${c.id === r.contact_id ? 'selected' : ''}>${c.full_name}</option>`)}
          </select>
        </div>
        <div class="sm:col-span-2" data-field>
          <label class="label" for="${ids.title}">What to remember</label>
          <input class="input" id="${ids.title}" name="title" value="${r.title}" maxlength="120" placeholder="e.g. Call back about the job offer" />
        </div>
        <div data-field>
          <label class="label" for="${ids.date}">Date</label>
          <input class="input" type="date" id="${ids.date}" name="due_date" value="${r.due_date}" />
        </div>
        <div data-field>
          <label class="label" for="${ids.repeat}">Repeat</label>
          <select class="select" id="${ids.repeat}" name="repeat">
            <option value="none" ${r.repeat === 'none' ? 'selected' : ''}>Does not repeat</option>
            <option value="yearly" ${r.repeat === 'yearly' ? 'selected' : ''}>Every year</option>
          </select>
        </div>
        <div class="sm:col-span-2" data-field>
          <label class="label" for="${ids.notes}">Notes <span class="font-normal text-ink-subtle">(optional)</span></label>
          <textarea class="textarea" id="${ids.notes}" name="notes" rows="2">${r.notes ?? ''}</textarea>
        </div>
      </div>`,
    footer: html`
      <button type="button" class="btn btn-secondary" data-modal-close>Cancel</button>
      <button type="submit" class="btn btn-primary">${icon('check', 'size-4')} ${isEdit ? 'Save changes' : 'Add reminder'}</button>`,
    initialFocus: `#${ids.title}`,
    onSubmit: async (_e, form, modal) => {
      clearFieldErrors(form);
      const v = getFormValues(form);
      const input = { type: v.type, contact_id: v.contact_id || null, title: v.title, due_date: v.due_date, repeat: v.repeat, notes: v.notes };
      const restore = setButtonLoading(form.querySelector('[type=submit]'), 'Saving…');
      try {
        const saved = isEdit ? await data.reminders.update(reminder.id, input) : await data.reminders.create(input);
        modal.close('saved');
        toast(isEdit ? 'Reminder updated.' : `Reminder added for ${formatDate(saved.due_date)}.`);
      } catch (err) {
        restore();
        if (err.fieldErrors) showFieldErrors(form, err.fieldErrors);
        else toast(err.message, { type: 'error' });
      }
    },
  });
  // Follow-ups need a contact; important dates usually repeat.
  const form = m.form;
  const sync = () => {
    const type = form.elements.type.value;
    form.querySelector('[data-contact-optional]').classList.toggle('hidden', type === 'follow_up');
  };
  form.elements.type.addEventListener('change', () => {
    if (!isEdit && form.elements.type.value === 'important_date') form.elements.repeat.value = 'yearly';
    sync();
  });
  sync();
  return m;
}
