// Contact details dialog - read-only overview with recent calls and open
// reminders, plus quick actions (call, call done, follow-up, edit).

import { html, telHref, render, on } from '../ui/dom.js';
import { toast } from '../ui/toast.js';
import { snoozeMenu, snoozeReminder, completeReminder, REMINDER_ICON } from './reminder-actions.js';
import { icon } from '../ui/icons.js';
import { openModal } from '../ui/modal.js';
import { dataSignature } from '../ui/page-refresh.js';
import { avatar, badge } from '../ui/components.js';
import { getCallStatus, toLocalISODate } from '../domain/scheduler.js';
import { nextBirthday } from '../domain/stats.js';
import { formatDate, formatTime } from '../core/utilities.js';
import { categoryLabel, priorityBadge, statusBadge, outcomeBadge, contactFrequencyLabel, dateOrDash, fact, callControl } from './display.js';

/**
 * @param {object} p
 * @param {object} p.data, p.settings, p.today
 * @param {string} p.contactId
 * @param {object} p.actions  { callDone, followUp, edit, remove } - each takes the contact
 */
export async function openContactDetails({ data, contactId, settings, today, actions }) {
  const [contact, calls, reminders] = await Promise.all([
    data.contacts.get(contactId),
    data.calls.list({ contact_id: contactId }),
    data.reminders.list({ contact_id: contactId, status: 'pending' }),
  ]);
  const { status, daysUntil } = getCallStatus(contact.next_call_date, today, settings.upcoming_window_days);
  const bday = contact.birthday ? nextBirthday(contact.birthday, today) : null;
  const tel = telHref(contact.mobile_number);
  const tel2 = telHref(contact.mobile_number_2);
  // Calls marked "recorded in error" are shown but not counted.
  const counted = calls.filter((c) => !c.error);
  const connected = counted.filter((c) => c.outcome === 'connected').length;
  const lastAttempt = counted[0] || null;

  const m = openModal({
    title: contact.full_name,
    size: 'lg',
    body: html`
      <div class="flex flex-wrap items-center gap-3" data-contact-details="${contact.id}">
        ${avatar(contact.full_name, 'lg')}
        <div class="flex flex-wrap gap-1.5">
          ${badge(categoryLabel(contact.category), 'neutral')} ${priorityBadge(contact.priority)} ${statusBadge(status, daysUntil)}
        </div>
      </div>
      <dl class="mt-5 grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-3">
        ${fact('Mobile', tel ? html`<a class="text-brand-fg hover:underline" href="${tel}">${contact.mobile_number}</a>` : contact.mobile_number)}
        ${contact.mobile_number_2 ? fact('Mobile 2', tel2 ? html`<a class="text-brand-fg hover:underline" href="${tel2}">${contact.mobile_number_2}</a>` : contact.mobile_number_2) : ''}
        ${fact('Email', contact.email ? html`<a class="text-brand-fg hover:underline" href="mailto:${contact.email.replace(/[?#].*$/, '')}">${contact.email}</a>` : '-')}
        ${fact('Frequency', contactFrequencyLabel(contact))}
        ${fact('Last call', dateOrDash(contact.last_call_date))}
        ${fact('Next call', dateOrDash(contact.next_call_date))}
        ${fact('Birthday', bday ? `${formatDate(contact.birthday)} · turns ${bday.turning} ${bday.daysUntil === 0 ? 'today' : `in ${bday.daysUntil} days`}` : '-')}
        ${fact('Groups', contact.groups?.length ? contact.groups.join(', ') : '-')}
        ${fact('Added', formatDate(toLocalISODate(contact.created_at)))}
      </dl>
      <div class="mt-5 grid grid-cols-3 divide-x divide-line rounded-xl border border-line text-center" data-call-stats>
        <div class="p-3"><p class="text-lg font-semibold text-ink tabular-nums">${counted.length}</p><p class="text-xs text-ink-muted">Calls logged</p></div>
        <div class="p-3"><p class="text-lg font-semibold text-ink tabular-nums">${connected}</p><p class="text-xs text-ink-muted">Connected</p></div>
        <div class="p-3"><p class="truncate text-sm font-semibold text-ink">${lastAttempt ? formatDate(lastAttempt.call_date) : '-'}</p><p class="text-xs text-ink-muted">Last attempt</p></div>
      </div>
      ${contact.notes ? html`<div class="mt-5 rounded-xl bg-surface-2/70 p-3 text-sm whitespace-pre-line text-ink-muted">${contact.notes}</div>` : ''}

      <div data-detail-reminders></div>

      <div class="mt-6 mb-2 flex items-center justify-between gap-3">
        <h3 class="text-sm font-semibold text-ink">Recent calls <span class="font-normal text-ink-subtle">(${calls.length} total)</span></h3>
        ${calls.length ? html`<a href="call-history.html?contact=${contact.id}" class="text-xs font-medium text-brand-fg hover:underline" data-all-calls-link>View all calls</a>` : ''}
      </div>
      ${calls.length
        ? html`<ul class="divide-y divide-line rounded-xl border border-line" data-recent-calls>
            ${calls.slice(0, 5).map((c) => html`
              <li class="flex flex-col gap-1 px-3 py-2.5 sm:flex-row sm:items-center sm:gap-3">
                <span class="w-36 shrink-0 text-sm text-ink">${formatDate(c.call_date)} <span class="text-ink-subtle">${formatTime(c.called_at)}</span></span>
                <span class="flex shrink-0 gap-1">${outcomeBadge(c.outcome)}${c.error ? badge('Recorded in error', 'warning') : ''}</span>
                <span class="min-w-0 truncate text-sm text-ink-muted">${c.notes || ''}</span>
              </li>`)}
          </ul>`
        : html`<p class="rounded-xl border border-dashed border-line-strong p-4 text-center text-sm text-ink-muted">No calls recorded yet.</p>`}
    `,
    footer: html`
      <div class="flex gap-2 sm:mr-auto">
        <button type="button" class="btn btn-ghost flex-1 sm:flex-none" data-detail-action="edit">${icon('pencil', 'size-4')} Edit</button>
        ${actions.remove ? html`<button type="button" class="btn btn-ghost flex-1 text-danger-fg sm:flex-none" data-detail-action="delete">${icon('trash-2', 'size-4')} Delete</button>` : ''}
      </div>
      <button type="button" class="btn btn-secondary" data-detail-action="follow-up">${icon('bell', 'size-4')} Add follow-up</button>
      ${callControl(contact, { className: 'btn btn-secondary w-full sm:w-auto', wrapClass: 'flex', content: html`${icon('phone', 'size-4')} Call` })}
      <button type="button" class="btn btn-success" data-detail-action="call-done">${icon('check', 'size-4')} Call done</button>
    `,
  });

  // Open reminders stay live while the dialog is open (Done / Snooze here or anywhere else).
  const box = m.body.querySelector('[data-detail-reminders]');
  let current = reminders;
  const drawReminders = () => render(box, current.length
    ? html`<h3 class="mt-6 mb-2 text-sm font-semibold text-ink">Open reminders</h3>
      <ul class="divide-y divide-line rounded-xl border border-line">
        ${current.map((r) => html`<li class="flex items-center gap-3 px-3 py-2 text-sm" data-detail-reminder="${r.id}">
          ${icon(REMINDER_ICON[r.type], 'size-4 shrink-0 text-ink-subtle')}
          <span class="min-w-0 flex-1"><span class="block truncate text-ink">${r.title}</span><span class="block text-xs text-ink-muted">${formatDate(r.due_date)}${r.due_date < today ? ' · overdue' : r.due_date === today ? ' · today' : ''}</span></span>
          <button type="button" class="btn btn-ghost btn-sm btn-icon" data-detail-complete="${r.id}" aria-label="Mark ${r.title} done" title="Done">${icon('check', 'size-4')}</button>
          ${snoozeMenu(r)}
        </li>`)}
      </ul>`
    : '');
  drawReminders();
  on(box, 'click', '[data-detail-complete]', (_e, b) => completeReminder(data, current.find((r) => r.id === b.dataset.detailComplete)).catch((err) => toast(err.message, { type: 'error' })));
  box.addEventListener('dropdown:select', (e) => {
    const r = current.find((x) => x.id === e.target.closest('[data-snooze-menu]')?.dataset.snoozeMenu);
    if (r) snoozeReminder(data, r, e.detail.value, today).catch((err) => toast(err.message, { type: 'error' }));
  });
  const unsubscribe = data.subscribe(async () => {
    const next = await data.reminders.list({ contact_id: contactId, status: 'pending' });
    // Fix T1: the live echo of a change brings the same list again; redraw only a real change
    // (a redraw under the pointer would swallow a click on Done or the snooze menu).
    if (dataSignature(next) === dataSignature(current)) return;
    current = next;
    if (m.el.isConnected) drawReminders();
  });
  m.el.addEventListener('close', () => unsubscribe());

  m.footer.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-detail-action]');
    if (!btn) return;
    m.close('action');
    const fn = { edit: actions.edit, 'follow-up': actions.followUp, 'call-done': actions.callDone, delete: actions.remove }[btn.dataset.detailAction];
    // Open the next dialog after this one has closed.
    setTimeout(() => fn?.(contact), 0);
  });
  return m;
}
