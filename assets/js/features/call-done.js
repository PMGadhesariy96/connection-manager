// "Call Done" dialog - records a call through the data service.
// Shows a live preview of how the outcome affects the schedule, using the
// same scheduling engine the data layer uses, so what you see is what is saved.

import { html, render, qs, on, uniqueId } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { openModal } from '../ui/modal.js';
import { toast } from '../ui/toast.js';
import { avatar } from '../ui/components.js';
import { getFormValues, showFieldErrors, clearFieldErrors, setButtonLoading, timeField12 } from '../ui/forms.js';
import { applyCallOutcome, addDays, isValidISODate, CALL_OUTCOMES, frequencyLabel, contactFrequency } from '../domain/scheduler.js';
import { toLocalTime } from '../domain/time.js';
import { formatDate } from '../core/utilities.js';
import { OUTCOME_STYLE } from './display.js';

const OUTCOME_HELP = {
  connected: 'You spoke - resets the regular schedule.',
  no_answer: 'Logged only. Schedule unchanged.',
  busy: 'Logged only. Schedule unchanged.',
  call_back_required: 'Logged only. Add a follow-up below.',
};

function previewMarkup(contact, values, today) {
  if (!isValidISODate(values.call_date) || !CALL_OUTCOMES[values.outcome]) return '';
  let r;
  try {
    r = applyCallOutcome(contact, { call_date: values.call_date, outcome: values.outcome }, { today });
  } catch (err) {
    return html`<p class="flex gap-2 text-danger-fg">${icon('circle-alert', 'mt-0.5 size-4')}${err.message}</p>`;
  }
  const freq = frequencyLabel(contactFrequency(contact)).toLowerCase();
  const next = r.next_call_date ? formatDate(r.next_call_date, 'full') : 'not scheduled';
  if (r.reason === 'connected') {
    return html`<p class="flex gap-2">${icon('calendar-clock', 'mt-0.5 size-4 shrink-0 text-success-fg')}
      <span>Next call: <strong class="text-ink" data-preview-next="${r.next_call_date}">${next}</strong><span class="block text-xs text-ink-muted">${freq} from this call (${formatDate(values.call_date)}).</span></span></p>`;
  }
  if (r.reason === 'older_than_last_call') {
    return html`<p class="flex gap-2">${icon('info', 'mt-0.5 size-4 shrink-0 text-info-fg')}
      <span>A more recent call (${formatDate(contact.last_call_date)}) is already recorded, so the schedule stays: next call <strong class="text-ink" data-preview-next="${r.next_call_date}">${next}</strong>.</span></p>`;
  }
  return html`<p class="flex gap-2">${icon('info', 'mt-0.5 size-4 shrink-0 text-info-fg')}
    <span>The regular schedule doesn't change: next call stays <strong class="text-ink" data-preview-next="${r.next_call_date ?? ''}">${next}</strong>.</span></p>`;
}

/**
 * @param {object} p
 * @param {object} p.data      data service
 * @param {object} p.contact   contact record
 * @param {object} p.settings  user settings (timezone)
 * @param {string} p.today     'YYYY-MM-DD'
 */
export function openCallDoneDialog({ data, contact, settings, today: openedToday }) {
  // "Today" when the dialog opened; kept current if the date changes while it is open.
  let today = openedToday;
  const ids = { date: uniqueId('cd-date'), time: uniqueId('cd-time'), notes: uniqueId('cd-notes'), fu: uniqueId('cd-fu'), fuDate: uniqueId('cd-fudate') };
  const nowTime = toLocalTime(new Date().toISOString()); // current time in India (IST)
  let followUpTouched = false;

  const outcomeOption = (value, i) => {
    const s = OUTCOME_STYLE[value];
    return html`
      <label class="flex cursor-pointer items-start gap-3 rounded-xl border border-line p-3 transition hover:border-line-strong
        has-[:checked]:border-brand has-[:checked]:bg-brand-soft/60 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand/40">
        <input type="radio" name="outcome" value="${value}" class="sr-only" ${i === 0 ? 'checked' : ''} />
        <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-surface-2 text-ink-muted">${icon(s.icon, 'size-4')}</span>
        <span class="min-w-0"><span class="block text-sm font-medium text-ink">${CALL_OUTCOMES[value].label}</span>
          <span class="block text-xs text-ink-muted">${OUTCOME_HELP[value]}</span></span>
      </label>`;
  };

  const m = openModal({
    title: 'Call done',
    description: '',
    size: 'lg',
    asForm: true,
    body: html`
      <div class="mb-5 flex items-center gap-3 rounded-xl bg-surface-2/70 p-3">
        ${avatar(contact.full_name)}
        <div class="min-w-0">
          <p class="truncate font-medium text-ink" data-call-contact>${contact.full_name}</p>
          <p class="truncate text-xs text-ink-muted">${contact.mobile_number} · ${frequencyLabel(contactFrequency(contact))}</p>
        </div>
      </div>
      <fieldset data-field>
        <legend class="label">How did it go?</legend>
        <div class="grid gap-2 sm:grid-cols-2" data-outcomes>${Object.keys(CALL_OUTCOMES).map(outcomeOption)}</div>
      </fieldset>
      <div class="mt-4 grid gap-3 sm:grid-cols-2">
        <div data-field>
          <label class="label" for="${ids.date}">Date</label>
          <input class="input" type="date" id="${ids.date}" name="call_date" value="${today}" max="${today}" required />
        </div>
        <div data-field>
          <label class="label" for="${ids.time}">Time</label>
          ${timeField12({ id: ids.time, name: 'call_time', value: nowTime })}
        </div>
      </div>
      <p class="hint">Recording a call from earlier? Change the date - the schedule uses the actual call date.</p>
      <div class="mt-4" data-field>
        <label class="label" for="${ids.notes}">Notes <span class="font-normal text-ink-subtle">(optional)</span></label>
        <textarea class="textarea" id="${ids.notes}" name="notes" rows="3" placeholder="What did you talk about?"></textarea>
      </div>
      <div class="mt-4 rounded-xl border border-line p-3">
        <label class="flex items-center gap-2 text-sm font-medium text-ink">
          <input type="checkbox" class="checkbox" id="${ids.fu}" name="add_follow_up" /> Add a follow-up reminder
        </label>
        <div class="mt-3 hidden" data-follow-up-fields data-field>
          <label class="label" for="${ids.fuDate}">Follow up on</label>
          <input class="input" type="date" id="${ids.fuDate}" name="follow_up_date" value="${addDays(today, 1)}" min="${today}" />
        </div>
      </div>
      <div class="mt-4 rounded-xl border border-line bg-surface-2/60 p-3 text-sm text-ink-muted" aria-live="polite" data-preview></div>
    `,
    footer: html`
      <button type="button" class="btn btn-secondary" data-modal-close>Cancel</button>
      <button type="submit" class="btn btn-success">${icon('check', 'size-4')} Save call</button>
    `,
    initialFocus: 'input[name="outcome"]:checked',
    onClose: () => stopDayWatch(),
    onSubmit: async (_e, form, modal) => {
      clearFieldErrors(form);
      const v = getFormValues(form);
      const restore = setButtonLoading(form.querySelector('[type=submit]'), 'Saving…');
      try {
        const res = await data.calls.record({
          contact_id: contact.id,
          call_date: v.call_date,
          call_time: v.call_time,
          outcome: v.outcome,
          notes: v.notes,
          follow_up_date: v.add_follow_up ? v.follow_up_date : null,
        });
        modal.close('saved');
        const first = contact.full_name.split(' ')[0];
        const msg = res.schedule.reason === 'connected'
          ? `Call with ${first} saved. Next call ${formatDate(res.contact.next_call_date)}.`
          : `${res.outcomeLabel} logged for ${first}. Schedule unchanged.`;
        toast(res.reminder ? `${msg} Follow-up set for ${formatDate(res.reminder.due_date)}.` : msg);
      } catch (err) {
        restore();
        if (err.fieldErrors) showFieldErrors(form, err.fieldErrors);
        else toast(err.message, { type: 'error' });
      }
    },
  });

  const form = m.form;
  const preview = qs('[data-preview]', form);
  const fuBox = form.elements.add_follow_up;
  const fuFields = qs('[data-follow-up-fields]', form);
  const update = () => {
    const v = getFormValues(form);
    fuFields.classList.toggle('hidden', !fuBox.checked);
    form.elements.follow_up_date.min = v.call_date || today;
    render(preview, previewMarkup(contact, v, today));
  };
  on(form, 'change', 'input[name="outcome"]', (_e, input) => {
    if (!followUpTouched) fuBox.checked = input.value === 'call_back_required';
    update();
  });
  fuBox.addEventListener('change', () => { followUpTouched = true; });
  form.addEventListener('input', update);
  form.addEventListener('change', update);
  // Past midnight while open: the new day becomes selectable and the preview uses it.
  const stopDayWatch = data.subscribe((e) => {
    if (e.action !== 'day-change' || !e.today) return;
    today = e.today;
    form.elements.call_date.max = today;
    update();
  });
  update();
  return m;
}
