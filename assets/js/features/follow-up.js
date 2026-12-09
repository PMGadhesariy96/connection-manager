// "Add follow-up" dialog - creates a follow-up reminder for a contact.
import { html, uniqueId } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { openModal } from '../ui/modal.js';
import { toast } from '../ui/toast.js';
import { getFormValues, showFieldErrors, clearFieldErrors, setButtonLoading } from '../ui/forms.js';
import { addDays } from '../domain/scheduler.js';
import { formatDate } from '../core/utilities.js';

export function openFollowUpDialog({ data, contact, today: openedToday }) {
  // "Today" when the dialog opened; refreshed if the date changes while it is open.
  let today = openedToday;
  let stopDayWatch = () => {};
  const ids = { title: uniqueId('fu-title'), date: uniqueId('fu-date'), notes: uniqueId('fu-notes') };
  const quick = [['Tomorrow', 1], ['In 3 days', 3], ['Next week', 7]];
  const m = openModal({
    title: 'Add follow-up',
    onClose: () => stopDayWatch(),
    description: `A reminder for ${contact.full_name}. It does not change the regular call schedule.`,
    asForm: true,
    body: html`
      <div class="grid gap-4">
        <div data-field>
          <label class="label" for="${ids.title}">What to follow up on</label>
          <input class="input" id="${ids.title}" name="title" value="Follow up with ${contact.full_name}" maxlength="120" />
        </div>
        <div data-field>
          <label class="label" for="${ids.date}">Date</label>
          <input class="input" type="date" id="${ids.date}" name="due_date" value="${addDays(today, 1)}" min="${today}" />
          <div class="mt-2 flex flex-wrap gap-1.5">
            ${quick.map(([label, d]) => html`<button type="button" class="btn btn-soft btn-sm" data-quick-days="${d}">${label}</button>`)}
          </div>
        </div>
        <div data-field>
          <label class="label" for="${ids.notes}">Notes <span class="font-normal text-ink-subtle">(optional)</span></label>
          <textarea class="textarea" id="${ids.notes}" name="notes" rows="2"></textarea>
        </div>
      </div>
    `,
    footer: html`
      <button type="button" class="btn btn-secondary" data-modal-close>Cancel</button>
      <button type="submit" class="btn btn-primary">${icon('bell', 'size-4')} Add follow-up</button>
    `,
    initialFocus: `#${ids.date}`,
    onSubmit: async (_e, form, modal) => {
      clearFieldErrors(form);
      const v = getFormValues(form);
      const fieldErrors = {};
      today = await data.settings.today(); // the date may have changed while the dialog was open
      if (v.due_date && v.due_date < today) fieldErrors.due_date = 'Choose today or a later date.';
      if (Object.keys(fieldErrors).length) return showFieldErrors(form, fieldErrors);
      const restore = setButtonLoading(form.querySelector('[type=submit]'), 'Saving…');
      try {
        const r = await data.reminders.create({ type: 'follow_up', contact_id: contact.id, title: v.title, due_date: v.due_date, notes: v.notes });
        modal.close('saved');
        toast(`Follow-up set for ${formatDate(r.due_date)}.`);
      } catch (err) {
        restore();
        if (err.fieldErrors) showFieldErrors(form, err.fieldErrors);
        else toast(err.message, { type: 'error' });
      }
    },
  });
  stopDayWatch = data.subscribe((e) => {
    if (e.action !== 'day-change' || !e.today) return;
    today = e.today;
    const input = m.form.elements.due_date;
    input.min = today;
  });
  return m;
}

// Quick date buttons (delegated once for all follow-up dialogs).
document.addEventListener('click', (e) => {
  const btn = e.target.closest?.('[data-quick-days]');
  if (!btn) return;
  const input = btn.closest('form')?.elements.due_date;
  if (input) {
    input.value = addDays(input.min, Number(btn.dataset.quickDays));
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
});
