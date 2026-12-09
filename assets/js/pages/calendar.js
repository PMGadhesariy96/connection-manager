// Calendar page - month view of scheduled calls, calls made, reminders and birthdays.
//
// No data of its own: events are read through the data service from existing
// contacts, calls and reminders (domain/calendar.js), and the page refreshes when
// any of them change. Clicking an event opens the existing details (contact, call
// or reminder); clicking a date lists everything on it.
// URL: calendar.html?month=YYYY-MM&day=YYYY-MM-DD

import { initLayout } from '../core/layout.js';
import { startApp } from '../core/app.js';
import { html, render, on, qs } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { toast } from '../ui/toast.js';
import { formatDate, pluralize, to12Hour } from '../core/utilities.js';
import { createContactActions } from '../features/contact-actions.js';
import { openCallDetails } from '../features/call-details.js';
import { openReminderForm } from '../features/reminder-actions.js';
import { createRefresher } from '../ui/page-refresh.js';
import { calendarEvents, monthGrid, addMonths, isValidMonth, monthOf } from '../domain/calendar.js';
import { isValidISODate, CALL_OUTCOMES } from '../domain/scheduler.js';

const { user, data } = await startApp();
const main = document.getElementById('main');

const params = new URLSearchParams(location.search);
const state = {
  month: isValidMonth(params.get('month')) ? params.get('month') : null, // null = this month
  day: isValidISODate(params.get('day')) ? params.get('day') : null, // null = today
};
function syncUrl() {
  const p = new URLSearchParams();
  if (state.month) p.set('month', state.month);
  if (state.day) p.set('day', state.day);
  history.replaceState(null, '', `${location.pathname}${p.toString() ? `?${p}` : ''}`);
}

const MAX_IN_CELL = 3; // event labels shown in a date cell (desktop, names only; times are in the date list and the tooltip); the rest → "+ n more"
const WEEKDAYS = [['M', 'Mon', 'Monday'], ['T', 'Tue', 'Tuesday'], ['W', 'Wed', 'Wednesday'], ['T', 'Thu', 'Thursday'], ['F', 'Fri', 'Friday'], ['S', 'Sat', 'Saturday'], ['S', 'Sun', 'Sunday']];

/** Colour, icon and name of each kind of event. */
const KIND = {
  // Each kind has its own icon (shown in the date cells, the day list and the key):
  // calls = phone, reminders = bell (notification), birthdays = cake.
  'call-due': { name: 'Scheduled call', icon: 'phone', chip: 'bg-brand-soft text-brand-fg', dot: 'bg-brand', fg: 'text-brand-fg' },
  overdue: { name: 'Overdue call', icon: 'phone', chip: 'bg-danger-soft text-danger-fg', dot: 'bg-danger', fg: 'text-danger-fg' },
  call: { name: 'Call made', icon: 'phone-call', chip: 'bg-success-soft text-success-fg', dot: 'bg-success', fg: 'text-success-fg' },
  reminder: { name: 'Reminder', icon: 'bell', chip: 'bg-warning-soft text-warning-fg', dot: 'bg-warning', fg: 'text-warning-fg' },
  // Birthdays stand out: a cake, a thin outline, and a cake beside the date.
  birthday: { name: 'Birthday', icon: 'cake', chip: 'bg-info-soft text-info-fg ring-1 ring-inset ring-info/40', dot: 'bg-info', fg: 'text-info-fg' },
};
const kindOf = (e) => KIND[e.type === 'call-due' && e.overdue ? 'overdue' : e.type];

let model = null; // { today, month, grid, contacts, byId, reminders, events (Map date → []), byKey }

async function load() {
  const today = await data.settings.today();
  const month = state.month || monthOf(today);
  const grid = monthGrid(month);
  const [contacts, calls, reminders, settings] = await Promise.all([
    data.contacts.list(), data.calls.list({ from: grid.from, to: grid.to }), data.reminders.list(), data.settings.get(),
  ]);
  const events = calendarEvents({ contacts, calls, reminders, from: grid.from, to: grid.to, today });
  const byKey = new Map([...events.values()].flat().map((e) => [e.key, e]));
  return { today, month, grid, contacts, byId: new Map(contacts.map((c) => [c.id, c])), reminders, settings, events, byKey };
}

render(main, html`
  <div class="mb-6 flex flex-col gap-1">
    <h1 class="text-2xl font-semibold tracking-tight text-ink sm:text-[28px]">Calendar</h1>
    <p class="text-sm text-ink-muted">Scheduled calls, calls made and reminders by date.</p>
  </div>
  <div class="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_21rem] lg:items-start">
    <section class="card overflow-hidden" aria-labelledby="cal-month" data-calendar>
      <div class="flex flex-wrap items-center gap-2 border-b border-line px-3 py-3 sm:px-5">
        <h2 id="cal-month" class="mr-auto text-lg font-semibold tracking-tight text-ink" aria-live="polite" data-month-title></h2>
        <button type="button" class="btn btn-secondary btn-sm" data-nav="today">Today</button>
        <div class="flex items-center">
          <button type="button" class="btn btn-ghost btn-sm btn-icon" data-nav="prev" aria-label="Previous month">${icon('chevron-left', 'size-4')}</button>
          <button type="button" class="btn btn-ghost btn-sm btn-icon" data-nav="next" aria-label="Next month">${icon('chevron-right', 'size-4')}</button>
        </div>
      </div>
      <div class="grid grid-cols-7 border-b border-line bg-surface-2/50 text-center text-xs font-medium text-ink-subtle" aria-hidden="true">
        ${WEEKDAYS.map(([s, m]) => html`<div class="py-2"><span class="sm:hidden">${s}</span><span class="hidden sm:inline">${m}</span></div>`)}
      </div>
      <div data-grid></div>
      <ul class="flex flex-wrap gap-x-4 gap-y-1.5 border-t border-line px-3 py-3 text-xs text-ink-muted sm:px-5" aria-label="Colour key" data-legend>
        ${Object.values(KIND).map((k) => html`<li class="flex items-center gap-1.5"><span class="${k.fg}" aria-hidden="true">${icon(k.icon, 'size-3.5')}</span>${k.name}</li>`)}
      </ul>
    </section>
    <section class="card p-4 sm:p-5 lg:sticky lg:top-20" aria-labelledby="cal-day" data-agenda></section>
  </div>
`);

initLayout({ user });
const ctx = () => ({ data, settings: model.settings, today: model.today });
const actions = createContactActions(ctx);

// ---- Rendering -------------------------------------------------------------------------------

const selectedDay = () => state.day || model.today;
const timeText = (e) => (e.time ? to12Hour(e.time) : '');

function chip(e) {
  const k = kindOf(e);
  return html`<button type="button" class="flex w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-left text-xs leading-4 font-medium ${e.done ? 'bg-surface-2 text-ink-muted line-through' : k.chip} hover:brightness-95"
    data-event="${e.key}" data-type="${e.type}" title="${k.name}: ${e.title}${e.time ? `, ${timeText(e)}` : ''}">
    <span class="shrink-0" aria-hidden="true">${icon(k.icon, 'size-3.5')}</span><span class="truncate">${e.title}</span>
  </button>`;
}

function cell(d) {
  const list = model.events.get(d) || [];
  const inMonth = d.startsWith(model.month);
  const isToday = d === model.today;
  const isSelected = d === selectedDay();
  const extra = list.length - MAX_IN_CELL;
  const birthdays = list.filter((e) => e.type === 'birthday');
  return html`
    <div class="relative flex min-h-16 min-w-0 flex-col gap-1 border-r border-b border-line p-1 last:border-r-0 sm:min-h-36 sm:p-1.5 ${inMonth ? '' : 'bg-surface-2/40'} ${isSelected ? 'bg-brand-soft/40' : ''} cursor-pointer transition-colors hover:bg-surface-2/60"
      data-day-cell="${d}" ${isToday ? html`data-today` : ''} ${isSelected ? html`data-selected` : ''}>
      <button type="button" class="grid size-7 place-items-center self-start rounded-full text-xs font-medium tabular-nums sm:text-sm
        ${isToday ? 'bg-brand text-white' : inMonth ? 'text-ink hover:bg-surface-3' : 'text-ink-subtle hover:bg-surface-3'} ${isSelected && !isToday ? 'ring-2 ring-brand' : ''}"
        data-day="${d}" aria-pressed="${String(isSelected)}" ${isToday ? html`aria-current="date"` : ''}
        aria-label="${formatDate(d, 'full')}${list.length ? `, ${pluralize(list.length, 'item')}` : ', nothing scheduled'}${birthdays.length ? `, ${pluralize(birthdays.length, 'birthday')}` : ''}">${Number(d.slice(8))}</button>
      ${birthdays.length ? html`<span class="pointer-events-none absolute top-1 right-1 text-info-fg sm:top-1.5 sm:right-1.5" title="${birthdays.map((e) => e.title).join(', ')}" aria-hidden="true" data-birthday-mark>${icon('cake', 'size-3.5 sm:size-4')}</span>` : ''}
      <div class="hidden min-w-0 flex-col gap-1 sm:flex">
        ${list.slice(0, MAX_IN_CELL).map(chip)}
        ${extra > 0 ? html`<button type="button" class="self-start rounded px-2 text-xs font-medium text-ink-muted hover:text-brand-fg hover:underline" data-day="${d}" data-more>+ ${extra} more</button>` : ''}
      </div>
      ${list.length ? html`<div class="flex flex-wrap gap-0.5 px-1 sm:hidden" aria-hidden="true">
        ${list.slice(0, 4).map((e) => html`<span class="${kindOf(e).fg} ${e.done ? 'opacity-40' : ''}">${icon(kindOf(e).icon, 'size-3')}</span>`)}
      </div>` : ''}
    </div>`;
}

function agendaItem(e) {
  const k = kindOf(e);
  const sub = e.type === 'call'
    ? `${CALL_OUTCOMES[e.outcome]?.label ?? 'Call'}${e.time ? ` · ${timeText(e)}` : ''}`
    : e.type === 'call-due' ? k.name
      : [e.done ? 'Done' : e.overdue ? 'Overdue' : '', e.detail].filter(Boolean).join(' · ') || k.name;
  return html`<li>
    <button type="button" class="flex w-full items-center gap-3 rounded-xl px-2 py-2.5 text-left transition hover:bg-surface-2" data-event="${e.key}" data-type="${e.type}">
      <span class="grid size-9 shrink-0 place-items-center rounded-lg ${k.chip}" aria-hidden="true">${icon(k.icon, 'size-4')}</span>
      <span class="min-w-0 flex-1">
        <span class="block truncate text-sm font-medium text-ink ${e.done ? 'text-ink-muted line-through' : ''}">${e.title}</span>
        <span class="block truncate text-xs text-ink-muted"><span class="sr-only">${k.name}: </span>${sub}</span>
      </span>
      ${icon('chevron-right', 'size-4 shrink-0 text-ink-subtle')}
    </button>
  </li>`;
}

function renderAgenda() {
  const d = selectedDay();
  const list = model.events.get(d) || [];
  render(qs('[data-agenda]', main), html`
    <h2 id="cal-day" class="text-base font-semibold text-ink" data-agenda-title>${formatDate(d, 'full')}</h2>
    <p class="mt-0.5 text-xs text-ink-muted">${d === model.today ? 'Today · ' : ''}${list.length ? pluralize(list.length, 'item') : 'Nothing scheduled'}</p>
    ${list.length
      ? html`<ul class="-mx-2 mt-3 grid grid-cols-1 gap-0.5" data-agenda-list>${list.map(agendaItem)}</ul>`
      : html`<p class="mt-6 mb-2 text-center text-sm text-ink-subtle" data-agenda-empty>No calls or reminders on this day.</p>`}
  `);
}

function renderAll() {
  qs('[data-month-title]', main).textContent = formatDate(`${model.month}-01`, 'month-year');
  render(qs('[data-grid]', main), html`${model.grid.weeks.map((w) => html`<div class="grid grid-cols-7">${w.map(cell)}</div>`)}`);
  renderAgenda();
}

const refresh = createRefresher({ main, load, apply: (next) => { model = next; renderAll(); } });
await refresh();
data.subscribe((e) => refresh({ ifChanged: e.external })); // fix T1 (same-data live echo: no redraw); records added, edited, completed, rescheduled or deleted (also in another tab)

// ---- Interactions ------------------------------------------------------------------------------

function selectDay(d) {
  state.day = d === model.today ? null : d;
  const month = monthOf(d);
  if (month !== model.month) {
    state.month = month === monthOf(model.today) ? null : month;
    syncUrl();
    refresh();
    return;
  }
  syncUrl();
  renderAll();
  qs(`[data-day="${d}"]:not([data-more])`, main)?.focus();
}

function goToMonth(month) {
  state.month = month === monthOf(model.today) ? null : month;
  state.day = month === monthOf(model.today) ? null : `${month}-01`;
  syncUrl();
  refresh();
}

on(main, 'click', '[data-nav]', (_e, b) => {
  if (b.dataset.nav === 'today') {
    state.month = null;
    state.day = null;
    syncUrl();
    refresh();
  } else goToMonth(addMonths(model.month, b.dataset.nav === 'next' ? 1 : -1));
});

// A date: its number, "+ n more", or anywhere in its cell outside an event.
on(main, 'click', '[data-day-cell]', (e, c) => {
  if (e.target.closest('[data-event]')) return;
  selectDay(e.target.closest('[data-day]')?.dataset.day || c.dataset.dayCell);
  if (e.target.closest('[data-more]')) qs('[data-agenda]', main).scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
});

// An event: open the existing details.
on(main, 'click', '[data-event]', async (_e, b) => {
  const ev = model.byKey.get(b.dataset.event);
  if (!ev) return;
  try {
    const contact = ev.contactId ? model.byId.get(ev.contactId) : null;
    if (ev.type === 'call') await openCallDetails({ ...ctx(), callId: ev.callId, actions });
    else if (contact) await actions.view(contact);
    else if (ev.reminderId) {
      const r = model.reminders.find((x) => x.id === ev.reminderId);
      if (r) openReminderForm({ data, contacts: model.contacts, today: model.today, reminder: r });
    }
  } catch (err) {
    toast(err.message, { type: 'error' });
  }
});
