// Reminders page - Step 1H.
// Sections: Overdue, Today, Upcoming (next N days, configurable), Later and
// Completed (last 30 days). Follow-ups, birthdays (automatic from contacts),
// important dates and other reminders. Complete, snooze, reopen, edit, delete.
// Browser-notification status and permission at the top.

import { initLayout } from '../core/layout.js';
import { startApp } from '../core/app.js';
import { html, render, on, onRowClick, qs } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { avatar, badge, emptyState } from '../ui/components.js';
import { toast } from '../ui/toast.js';
import { REMINDER_TYPES, labelOf } from '../domain/constants.js';
import { classifyReminders, filterReminders, occurrenceDate } from '../domain/reminders.js';
import { daysBetween, parseISODate, toLocalISODate } from '../domain/scheduler.js';
import { debounce, formatDate, pluralize } from '../core/utilities.js';
import { createContactActions } from '../features/contact-actions.js';
import { mountNotificationPanel } from '../features/notification-panel.js';
import { createRefresher } from '../ui/page-refresh.js';
import {
  REMINDER_ICON, snoozeMenu, snoozeReminder, completeReminder, deleteReminder, openReminderForm,
} from '../features/reminder-actions.js';

const { user, data } = await startApp();
const main = document.getElementById('main');

const params = new URLSearchParams(location.search);
const state = { q: params.get('q') || '', type: params.get('type') || '', contact: params.get('contact') || '' };
function syncUrl() {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(state)) if (v) p.set(k, v);
  history.replaceState(null, '', `${location.pathname}${p.toString() ? `?${p}` : ''}`);
}

let model = null; // { reminders, contacts, byId, settings, today, calls }

async function load() {
  const [reminders, contacts, settings, today, calls] = await Promise.all([
    data.reminders.list(), data.contacts.list(), data.settings.get(), data.settings.today(), data.calls.list(),
  ]);
  return { reminders, contacts, byId: new Map(contacts.map((c) => [c.id, c])), settings, today, calls: new Map(calls.map((c) => [c.id, c])) };
}

render(main, html`
  <div class="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
    <div class="min-w-0">
      <h1 class="text-2xl font-semibold tracking-tight text-ink sm:text-[28px]">Reminders</h1>
      <p class="mt-1 text-sm text-ink-muted" data-subtitle></p>
    </div>
    <div class="flex shrink-0 gap-2">
      <a href="settings.html#reminder-settings" class="btn btn-secondary" aria-label="Reminder settings">${icon('settings', 'size-4')}<span class="hidden sm:inline" aria-hidden="true">Reminder settings</span></a>
      <button type="button" class="btn btn-primary" data-action="add">${icon('plus', 'size-4')} Add reminder</button>
    </div>
  </div>
  <section class="card p-4 sm:p-5" aria-label="Browser notifications" data-notify-panel></section>
  <section class="card mt-4 p-4 sm:p-5" aria-label="Filters">
    <div class="grid gap-2 sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_minmax(0,1fr)]">
      <div class="relative">
        <span class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-subtle">${icon('search', 'size-4')}</span>
        <input class="input pl-9" type="search" placeholder="Search reminders, notes or names…" aria-label="Search reminders" data-filter="q" value="${state.q}" autocomplete="off" />
      </div>
      <select class="select" aria-label="Type" data-filter="type">
        <option value="">All types</option>
        ${REMINDER_TYPES.map((t) => html`<option value="${t.value}" ${state.type === t.value ? 'selected' : ''}>${t.label}s</option>`)}
      </select>
      <select class="select" aria-label="Contact" data-filter="contact"></select>
    </div>
  </section>
  <div class="mt-4 grid grid-cols-1 gap-4" data-sections></div>
`);

initLayout({ user });
const ctx = () => ({ data, settings: model.settings, today: model.today });
const contactActions = createContactActions(ctx);
mountNotificationPanel({ container: qs('[data-notify-panel]', main), data });

// ---- Rendering -------------------------------------------------------------------------------

function dueText(r) {
  const d = daysBetween(model.today, r.due_date);
  if (d === 0) return 'Today';
  if (d === 1) return 'Tomorrow';
  if (d === -1) return 'Yesterday · 1 day overdue';
  if (d < 0) return `${formatDate(r.due_date)} · ${-d} days overdue`;
  return `${formatDate(r.due_date, 'short-weekday')} · in ${d} days`;
}

function item(r, section) {
  const c = r.contact_id ? model.byId.get(r.contact_id) : null;
  const done = r.status === 'done';
  const sourceCall = r.source_call_id ? model.calls.get(r.source_call_id) : null;
  const turning = r.type === 'birthday' && c?.birthday ? parseISODate(occurrenceDate(r)).year - parseISODate(c.birthday).year : null;
  const tone = { overdue: 'bg-danger-soft text-danger-fg', today: 'bg-warning-soft text-warning-fg', completed: 'bg-success-soft text-success-fg' }[section] || 'bg-brand-soft text-brand-fg';
  return html`
    <li class="row-clickable flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:px-5" data-reminder-row="${r.id}" data-type="${r.type}" data-status="${r.status}">
      <div class="flex min-w-0 flex-1 items-start gap-3">
        <span class="grid size-9 shrink-0 place-items-center rounded-lg ${tone}" aria-hidden="true">${icon(done ? 'circle-check' : REMINDER_ICON[r.type], 'size-[18px]')}</span>
        <div class="min-w-0 flex-1">
          <p class="font-medium text-ink ${done ? 'text-ink-muted line-through decoration-ink-subtle' : ''}" data-reminder-title>${r.title}${turning ? html` <span class="font-normal text-ink-muted">· turns ${turning}</span>` : ''}</p>
          <p class="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-muted">
            <span data-due>${done ? `Done ${formatDate(toLocalISODate(r.completed_at))}` : dueText(r)}</span>
            <span aria-hidden="true">·</span><span>${labelOf(REMINDER_TYPES, r.type)}</span>
            ${r.repeat === 'yearly' ? badge('Yearly', 'neutral', { iconName: 'repeat' }) : ''}
            ${r.snoozed_from && !done ? html`<span data-snoozed>${badge(`Snoozed from ${formatDate(r.snoozed_from, 'short-weekday')}`, 'info', { iconName: 'clock' })}</span>` : ''}
            ${sourceCall ? html`<span>From call on ${formatDate(sourceCall.call_date)}</span>` : ''}
          </p>
          ${c ? html`<button type="button" class="mt-1.5 inline-flex max-w-full items-center gap-2 rounded-full bg-surface-2 py-0.5 pr-2.5 pl-0.5 text-xs font-medium text-ink hover:bg-surface-3" data-action="view-contact" data-id="${c.id}">
              ${avatar(c.full_name, 'sm')}<span class="truncate">${c.full_name}</span></button>` : ''}
          ${r.notes ? html`<p class="mt-1.5 line-clamp-2 text-sm text-ink-muted">${r.notes}</p>` : ''}
        </div>
      </div>
      <div class="flex shrink-0 items-center gap-1.5 pl-12 sm:pl-0">
        ${done
          ? html`<button type="button" class="btn btn-secondary btn-sm" data-action="reopen" data-id="${r.id}">${icon('rotate-ccw', 'size-4')} Reopen</button>`
          : html`<button type="button" class="btn btn-success btn-sm" data-action="complete" data-id="${r.id}">${icon('check', 'size-4')} Done</button>
              ${snoozeMenu(r)}`}
        <div data-dropdown data-reminder-menu="${r.id}">
          <button type="button" class="btn btn-ghost btn-sm btn-icon" data-dropdown-trigger aria-haspopup="menu" aria-expanded="false" aria-label="More actions for ${r.title}">${icon('ellipsis-vertical', 'size-4')}</button>
          <div data-dropdown-menu role="menu" class="menu" hidden>
            ${c ? html`<button type="button" role="menuitem" class="menu-item" data-value="view-contact">${icon('user', 'size-4 text-ink-subtle')} View contact</button>` : ''}
            ${r.type === 'birthday'
              ? (c ? html`<button type="button" role="menuitem" class="menu-item" data-value="edit-contact">${icon('pencil', 'size-4 text-ink-subtle')} Edit birthday in contact</button>` : '')
              : html`<button type="button" role="menuitem" class="menu-item" data-value="edit">${icon('pencil', 'size-4 text-ink-subtle')} Edit reminder</button>
                <div class="menu-separator" role="separator"></div>
                <button type="button" role="menuitem" class="menu-item" data-tone="danger" data-value="delete">${icon('trash-2', 'size-4')} Delete</button>`}
          </div>
        </div>
      </div>
    </li>`;
}

const SECTIONS = [
  { key: 'overdue', title: 'Overdue', empty: 'Nothing overdue.', icon: 'triangle-alert' },
  { key: 'today', title: 'Today', empty: 'Nothing due today.', icon: 'bell-ring' },
  { key: 'upcoming', title: 'Upcoming', empty: 'Nothing coming up.', icon: 'calendar-clock' },
  { key: 'later', title: 'Later', empty: '', icon: 'calendar', collapsed: true },
  { key: 'completed', title: 'Completed', empty: 'No reminders completed in the last 30 days.', icon: 'circle-check', collapsed: true },
];

function renderAll() {
  const filtered = filterReminders(model.reminders, state, model.byId);
  const days = model.settings.reminder_upcoming_days;
  const groups = classifyReminders(filtered, { today: model.today, upcomingDays: days });
  const all = classifyReminders(model.reminders, { today: model.today, upcomingDays: days });
  qs('[data-subtitle]', main).textContent = `${pluralize(all.overdue.length, 'overdue reminder')} · ${all.today.length} due today · ${all.upcoming.length} in the next ${pluralize(days, 'day')}`;

  const contactSelect = qs('[data-filter="contact"]', main);
  const withReminders = new Set(model.reminders.map((r) => r.contact_id).filter(Boolean));
  render(contactSelect, html`<option value="">All contacts</option>${model.contacts.filter((c) => withReminders.has(c.id) || c.id === state.contact).map((c) => html`<option value="${c.id}" ${state.contact === c.id ? 'selected' : ''}>${c.full_name}</option>`)}`);

  const filtersOn = Boolean(state.q || state.type || state.contact);
  const total = SECTIONS.reduce((t, s) => t + groups[s.key].length, 0);
  if (!model.reminders.length) {
    render(qs('[data-sections]', main), html`<div class="card">${emptyState({ iconName: 'bell', title: 'No reminders yet', message: 'Add a follow-up or an important date. Birthdays from your contacts appear here automatically.', action: html`<button type="button" class="btn btn-primary" data-action="add">${icon('plus', 'size-4')} Add reminder</button>` })}</div>`);
    return;
  }
  if (filtersOn && !total) {
    render(qs('[data-sections]', main), html`<div class="card">${emptyState({ iconName: 'search', title: 'No reminders match', message: 'Try a different search or clear the filters.', action: html`<button type="button" class="btn btn-secondary" data-action="clear-filters">Clear filters</button>` })}</div>`);
    return;
  }
  render(qs('[data-sections]', main), SECTIONS.filter((s) => s.key !== 'later' || groups.later.length).map((s) => {
    const list = groups[s.key];
    const title = s.key === 'upcoming' ? `Upcoming · next ${pluralize(days, 'day')}` : s.key === 'completed' ? 'Completed · last 30 days' : s.title;
    const body = list.length
      ? html`<ul class="divide-y divide-line">${list.map((r) => item(r, s.key))}</ul>`
      : html`<p class="px-5 py-5 text-sm text-ink-muted">${s.empty}</p>`;
    const head = html`<span class="flex items-center gap-2">${icon(s.icon, `size-4 ${s.key === 'overdue' && list.length ? 'text-danger-fg' : 'text-ink-subtle'}`)}<span class="card-title">${title}</span>
      <span class="badge ${s.key === 'overdue' && list.length ? 'badge-danger' : 'badge-neutral'} tabular-nums" data-count>${list.length}</span></span>`;
    return s.collapsed
      ? html`<details class="card group" data-section="${s.key}"><summary class="flex cursor-pointer list-none items-center justify-between gap-3 px-5 py-4">${head}${icon('chevron-down', 'size-4 text-ink-subtle transition group-open:rotate-180')}</summary><div class="border-t border-line">${body}</div></details>`
      : html`<section class="card" aria-label="${title}" data-section="${s.key}"><div class="flex items-center justify-between gap-3 border-b border-line px-5 py-4">${head}</div>${body}</section>`;
  }));
}

// Ordered refresh; a failure shows a banner with "Try again" (ui/page-refresh.js).
const refresh = createRefresher({
  main,
  load,
  apply: (next) => {
    model = next;
    // Keep open <details> sections open across re-renders.
    const open = [...main.querySelectorAll('details[data-section][open]')].map((d) => d.dataset.section);
    renderAll();
    for (const k of open) qs(`details[data-section="${k}"]`, main)?.setAttribute('open', '');
  },
});

await refresh();
data.subscribe((e) => refresh({ ifChanged: e.external })); // fix T1: a live echo with the same data does not redraw

// ---- Interactions ------------------------------------------------------------------------------

const findReminder = (id) => model.reminders.find((r) => r.id === id);
const formCtx = () => ({ data, contacts: model.contacts, today: model.today });

on(main, 'click', '[data-action]', async (e, el) => {
  const r = el.dataset.id ? findReminder(el.dataset.id) : null;
  try {
    switch (el.dataset.action) {
      case 'add': openReminderForm({ ...formCtx(), presetContactId: state.contact || null }); break;
      case 'complete': await completeReminder(data, r); break;
      case 'reopen':
        await data.reminders.reopen(r.id);
        toast('Reminder reopened.', { type: 'info' });
        break;
      case 'view-contact': await contactActions.view(model.byId.get(el.dataset.id)); break;
      case 'clear-filters':
        Object.assign(state, { q: '', type: '', contact: '' });
        qs('[data-filter="q"]', main).value = '';
        qs('[data-filter="type"]', main).value = '';
        syncUrl();
        renderAll();
        break;
      default: break;
    }
  } catch (err) {
    toast(err.message, { type: 'error' });
  }
});

// Clicking a reminder row (outside its controls) opens its contact's details, or,
// for a reminder without a contact, the reminder itself (the edit form).
onRowClick(main, '[data-reminder-row]', (row) => {
  const r = findReminder(row.dataset.reminderRow);
  if (!r) return;
  const c = r.contact_id ? model.byId.get(r.contact_id) : null;
  if (c) contactActions.view(c).catch((err) => toast(err.message, { type: 'error' }));
  else if (r.type !== 'birthday') openReminderForm({ ...formCtx(), reminder: r });
});

main.addEventListener('dropdown:select', async (e) => {
  try {
    const snoozeId = e.target.closest('[data-snooze-menu]')?.dataset.snoozeMenu;
    if (snoozeId) return void await snoozeReminder(data, findReminder(snoozeId), e.detail.value, model.today);
    const r = findReminder(e.target.closest('[data-reminder-menu]')?.dataset.reminderMenu);
    if (!r) return undefined;
    const c = r.contact_id ? model.byId.get(r.contact_id) : null;
    if (e.detail.value === 'edit') openReminderForm({ ...formCtx(), reminder: r });
    else if (e.detail.value === 'delete') await deleteReminder(data, r);
    else if (e.detail.value === 'view-contact' && c) await contactActions.view(c);
    else if (e.detail.value === 'edit-contact' && c) contactActions.edit(c);
  } catch (err) {
    toast(err.message, { type: 'error' });
  }
  return undefined;
});

on(main, 'change', 'select[data-filter]', (_e, sel) => {
  state[sel.dataset.filter] = sel.value;
  syncUrl();
  renderAll();
});
const applySearch = debounce(() => { syncUrl(); renderAll(); }, 150);
on(main, 'input', '[data-filter="q"]', (_e, el) => {
  state.q = el.value;
  applySearch();
});

