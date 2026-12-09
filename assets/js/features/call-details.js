// Call details dialog - read-only view of one recorded call plus the related
// contact. Recorded calls cannot be edited (history stays accurate), so this
// dialog has no edit or delete controls. A mistaken entry can be marked as
// "recorded in error" with a reason: that adds a separate note, never changes
// the call, and leaves the call out of statistics.

import { html, telHref, render, qs } from '../ui/dom.js';
import { toast } from '../ui/toast.js';
import { confirmDialog } from '../ui/confirm.js';
import { LIMITS } from '../domain/constants.js';
import { icon } from '../ui/icons.js';
import { openModal } from '../ui/modal.js';
import { avatar, badge } from '../ui/components.js';
import { getCallStatus, toLocalISODate } from '../domain/scheduler.js';
import { formatDate, formatTime, pluralize } from '../core/utilities.js';
import { outcomeBadge, categoryLabel, priorityBadge, statusBadge, contactFrequencyLabel, dateOrDash, fact } from './display.js';

function scheduleEffect(call) {
  if (call.resets_schedule) return html`<span class="text-success-fg">Reset the regular schedule.</span> The next call was planned from this call's date.`;
  if (call.outcome === 'connected') return 'Connected, but a more recent call was already recorded, so the schedule did not change.';
  return 'Logged only. The regular schedule was not changed.';
}

// How a follow-up created by this call is shown. 'dismissed' is only used for
// follow-ups of calls marked as recorded in error (restored if the mark is removed).
const FOLLOW_UP_STATUS = { pending: 'open', done: 'done', dismissed: 'Hidden – Call marked as recorded in error' };

/**
 * @param {object} p
 * @param {object} p.data, p.settings, p.today
 * @param {string} p.callId
 * @param {object} p.actions   shared contact actions (view, callDone)
 */
export async function openCallDetails({ data, settings, today, callId, actions }) {
  const call = await data.calls.get(callId);
  const [contact, reminders] = await Promise.all([
    data.contacts.get(call.contact_id).catch(() => null),
    data.reminders.list({ contact_id: call.contact_id }),
  ]);
  const followUp = reminders.find((r) => r.source_call_id === call.id) || null;
  // Dates of timestamps are taken in India (IST), never as the UTC date.
  const recordedOn = toLocalISODate(call.created_at);
  const recordedLate = recordedOn !== call.call_date;

  const m = openModal({
    title: 'Call details',
    description: `${formatDate(call.call_date, 'full')} at ${formatTime(call.called_at)}`,
    size: 'lg',
    body: html`
      <div data-call-details="${call.id}">
        ${call.error ? html`<div class="mb-4 rounded-xl border border-warning/30 bg-warning-soft p-3 text-sm text-warning-fg" role="status" data-error-note>
            <p class="flex items-center gap-2 font-semibold">${icon('triangle-alert', 'size-4')} Marked as recorded in error on ${formatDate(toLocalISODate(call.error.created_at))}</p>
            <p class="mt-1">Reason: <span data-error-reason>${call.error.reason}</span></p>
            <p class="mt-1 text-xs opacity-90">The original record below is unchanged. This call is not counted in statistics or reports.</p>
          </div>` : ''}
        <div class="flex flex-wrap items-center gap-2">
          ${outcomeBadge(call.outcome)}
          ${call.resets_schedule ? badge('Schedule reset', 'success', { iconName: 'calendar-clock' }) : ''}
          ${recordedLate ? badge(`Recorded later, on ${formatDate(recordedOn)}`, 'neutral') : ''}
        </div>
        <dl class="mt-4 grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-3">
          ${fact('Date', formatDate(call.call_date))}
          ${fact('Time', formatTime(call.called_at))}
          ${fact('Follow-up', followUp ? html`<span data-follow-up-status="${followUp.status}">${formatDate(followUp.due_date)} (${FOLLOW_UP_STATUS[followUp.status] ?? followUp.status})</span>` : call.follow_up_date ? formatDate(call.follow_up_date) : 'None')}
        </dl>
        ${followUp?.status === 'dismissed'
          ? html`<div class="mt-3 flex items-start gap-2 rounded-xl border border-line bg-surface-2/70 p-3 text-sm text-ink-muted" data-hidden-follow-up="${followUp.id}">
              ${icon('eye-off', 'size-4 mt-0.5 shrink-0')}
              <p><span class="font-medium text-ink">Hidden – Call marked as recorded in error.</span> The follow-up "${followUp.title}" is kept but not shown in Reminders. It comes back if you remove the error mark.</p>
            </div>`
          : ''}
        <div class="mt-4 rounded-xl border border-line p-3 text-sm text-ink-muted" data-schedule-effect>
          <p class="mb-1 text-xs font-medium text-ink-subtle">Effect on the call schedule</p>${scheduleEffect(call)}
        </div>
        <div class="mt-4">
          <p class="mb-1 text-xs font-medium text-ink-subtle">Notes</p>
          ${call.notes
            ? html`<p class="rounded-xl bg-surface-2/70 p-3 text-sm whitespace-pre-line text-ink" data-call-notes>${call.notes}</p>`
            : html`<p class="text-sm text-ink-muted" data-call-notes>No notes for this call.</p>`}
        </div>
        <p class="mt-4 flex items-center gap-2 text-xs text-ink-subtle" data-readonly-note>
          ${icon('lock', 'size-3.5')} Recorded calls can't be edited, so your history stays accurate. Record a new call to add more.
        </p>
        <div class="mt-3" data-error-area>
          ${call.error
            ? html`<button type="button" class="btn btn-ghost btn-sm" data-error-action="clear">${icon('rotate-ccw', 'size-4')} Remove error mark</button>`
            : html`<button type="button" class="btn btn-ghost btn-sm text-warning-fg" data-error-action="start">${icon('triangle-alert', 'size-4')} Mark as recorded in error…</button>`}
        </div>

        ${contact
          ? html`<section class="mt-5 rounded-xl border border-line p-4" aria-label="Contact" data-related-contact="${contact.id}">
              <div class="flex items-center gap-3">
                ${avatar(contact.full_name)}
                <div class="min-w-0 flex-1">
                  <p class="truncate font-semibold text-ink">${contact.full_name}</p>
                  <p class="text-xs text-ink-muted">${categoryLabel(contact.category)} · ${contactFrequencyLabel(contact)}</p>
                </div>
                ${priorityBadge(contact.priority)}
              </div>
              <dl class="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-3">
                ${fact('Mobile', html`<a class="text-brand-fg hover:underline" href="${telHref(contact.mobile_number)}">${contact.mobile_number}</a>`)}
                ${contact.mobile_number_2 ? fact('Mobile 2', html`<a class="text-brand-fg hover:underline" href="${telHref(contact.mobile_number_2)}">${contact.mobile_number_2}</a>`) : ''}
                ${fact('Last call', dateOrDash(contact.last_call_date))}
                <div class="min-w-0"><dt class="text-xs font-medium text-ink-subtle">Next call</dt><dd class="mt-0.5 flex flex-wrap items-center gap-1.5 text-sm text-ink">${dateOrDash(contact.next_call_date)} ${statusBadge(...Object.values(getCallStatus(contact.next_call_date, today, settings.upcoming_window_days)))}</dd></div>
              </dl>
            </section>`
          : html`<p class="mt-5 text-sm text-ink-muted">The contact for this call no longer exists.</p>`}
      </div>
    `,
    footer: html`
      ${contact ? html`<a class="btn btn-ghost sm:mr-auto" href="call-history.html?contact=${contact.id}" data-contact-history>${icon('history', 'size-4')} All calls with ${contact.full_name.split(' ')[0]}</a>` : ''}
      ${contact ? html`<button type="button" class="btn btn-secondary" data-call-action="view">${icon('user', 'size-4')} View contact</button>` : ''}
      ${contact ? html`<button type="button" class="btn btn-success" data-call-action="call-done">${icon('check', 'size-4')} Record new call</button>` : html`<button type="button" class="btn btn-primary" data-modal-close>Close</button>`}
    `,
  });
  // "Recorded in error": add or withdraw a separate note (the call itself is never changed).
  const reopen = () => setTimeout(() => openCallDetails({ data, settings, today, callId, actions }), 0);
  const area = qs('[data-error-area]', m.body);
  area.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-error-action]');
    if (!btn) return;
    if (btn.dataset.errorAction === 'start') {
      render(area, html`
        <div class="rounded-xl border border-warning/30 p-3" data-error-form>
          <label class="label" for="err-reason-${call.id}">Why was this call recorded in error?</label>
          <textarea class="textarea" id="err-reason-${call.id}" rows="2" maxlength="${LIMITS.ERROR_REASON}" placeholder="e.g. Logged under the wrong contact" data-error-input></textarea>
          <p class="hint">The original record stays exactly as it is. The call will no longer count in statistics. If it set the call schedule, the schedule goes back to the previous real call, and follow-ups this call completed are reopened and follow-ups it created are hidden (shown here, not in Reminders). You can remove the mark later.</p>
          <p class="field-error hidden" data-error-msg></p>
          <div class="mt-3 flex flex-wrap gap-2">
            <button type="button" class="btn btn-primary btn-sm" data-error-action="save">Mark as recorded in error</button>
            <button type="button" class="btn btn-ghost btn-sm" data-error-action="cancel">Cancel</button>
          </div>
        </div>`);
      qs('[data-error-input]', area).focus();
    } else if (btn.dataset.errorAction === 'cancel') {
      render(area, html`<button type="button" class="btn btn-ghost btn-sm text-warning-fg" data-error-action="start">${icon('triangle-alert', 'size-4')} Mark as recorded in error…</button>`);
    } else if (btn.dataset.errorAction === 'save') {
      try {
        const { schedule, reminders } = await data.calls.markInError(call.id, qs('[data-error-input]', area).value);
        m.close('marked');
        const who = contact?.full_name ?? 'this contact';
        const next = schedule.next_call_date ? formatDate(schedule.next_call_date) : 'not set';
        const scheduleText = {
          recalculated: `Next call for ${who} is now ${next}, from the latest real connected call.`,
          restored: `The schedule for ${who} went back to what it was before this call (next call ${next}).`,
          basis_cleared: `This call was recorded before the app kept the earlier schedule, and there is no other connected call. The last call date was cleared and the next call for ${who} is now due today. To choose another date, edit the contact.`,
        }[schedule.changed || schedule.reason === 'basis_cleared' ? schedule.reason : ''] || 'It no longer counts in statistics.';
        const reminderText = [
          reminders?.reopened?.length ? `${pluralize(reminders.reopened.length, 'follow-up')} reopened` : '',
          reminders?.dismissed?.length ? `${pluralize(reminders.dismissed.length, 'follow-up')} from this call hidden (see the call details)` : '',
        ].filter(Boolean).join(', ');
        toast(`Marked as recorded in error. ${scheduleText}${reminderText ? ` ${reminderText[0].toUpperCase()}${reminderText.slice(1)}.` : ''}`);
        reopen();
      } catch (err) {
        const msg = qs('[data-error-msg]', area);
        msg.textContent = err.fieldErrors?.reason || err.message;
        msg.classList.remove('hidden');
        qs('[data-error-input]', area).setAttribute('aria-invalid', 'true');
      }
    } else if (btn.dataset.errorAction === 'clear') {
      const ok = await confirmDialog({ title: 'Remove the error mark?', message: 'The call will count in statistics again. The note is kept as withdrawn.', confirmLabel: 'Remove error mark' });
      if (!ok) return;
      await data.calls.clearError(call.id);
      m.close('cleared');
      toast('Error mark removed. The call counts again.');
      reopen();
    }
  });

  m.footer.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-call-action]');
    if (!btn) return;
    m.close('action');
    setTimeout(() => (btn.dataset.callAction === 'view' ? actions.view(contact) : actions.callDone(contact)), 0);
  });
  return m;
}
