// Dashboard - today's overview. Every number comes from domain/stats.js over
// the data returned by the data service; nothing is hardcoded. The page
// re-renders whenever data changes (in this tab or another tab), and when
// the date rolls over at midnight in the user's time zone.

import { initLayout } from '../core/layout.js';
import { startApp } from '../core/app.js';
import { html, render, on, onRowClick, qs } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { avatar, emptyState, paginate, pagination, bindPagination, PAGE_SIZES } from '../ui/components.js';
import { getPref, setPref } from '../core/preferences.js';
import { toast } from '../ui/toast.js';
import { computeDashboard, filterRows, sortRows } from '../domain/stats.js';
import { PRIORITIES, categoryOptions } from '../domain/constants.js';
import { daysBetween } from '../domain/scheduler.js';
import { toLocalTime } from '../domain/time.js';
import { debounce, formatDate, formatTime, formatNumber, relativeDayLabel, initials } from '../core/utilities.js';
import { statusBadge, priorityBadge, categoryLabel, outcomeBadge, dateOrDash, contactFrequencyLabel, callControl, phoneNumbers } from '../features/display.js';
import { openContactForm } from '../features/contact-form.js';
import { createContactActions, contactMenuItems, MENU_ACTION } from '../features/contact-actions.js';
import { snoozeMenu, snoozeReminder, completeReminder } from '../features/reminder-actions.js';
import { createRefresher } from '../ui/page-refresh.js';

const { user, data } = await startApp();
const main = document.getElementById('main');

// ---- State (kept in the URL so filters survive refresh and can be bookmarked) ----

const TABS = ['today', 'upcoming', 'done'];
const params = new URLSearchParams(location.search);
const state = {
  tab: TABS.includes(params.get('tab')) ? params.get('tab') : 'today',
  q: params.get('q') || '',
  status: ['overdue', 'due_today'].includes(params.get('status')) ? params.get('status') : '',
  category: params.get('category') || '',
  priority: params.get('priority') || '',
  group: params.get('group') || '',
  sort: params.get('sort') === 'priority' ? 'priority' : 'due',
  page: Math.max(1, Number.parseInt(params.get('page'), 10) || 1),
};
let pageSize = PAGE_SIZES.includes(getPref('dashboard.pageSize', null)) ? getPref('dashboard.pageSize') : PAGE_SIZES[0];
function syncUrl() {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(state)) if (v && !(k === 'tab' && v === 'today') && !(k === 'sort' && v === 'due') && !(k === 'page' && v === 1)) p.set(k, v);
  history.replaceState(null, '', `${location.pathname}${p.toString() ? `?${p}` : ''}`);
}

let model = null; // { dash, contacts, settings, today }

async function load() {
  const [contacts, calls, reminders, settings, today] = await Promise.all([
    data.contacts.list(), data.calls.list(), data.reminders.list(), data.settings.get(), data.settings.today(),
  ]);
  const dash = computeDashboard({ contacts, calls, reminders, today, upcomingWindowDays: settings.upcoming_window_days });
  return { dash, contacts, settings, today };
}

// ---- Static frame -------------------------------------------------------------------

render(
  main,
  html`
    <div class="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div class="min-w-0">
        <h1 class="text-2xl font-semibold tracking-tight text-ink sm:text-[28px]" data-greeting></h1>
        <p class="mt-1 text-sm text-ink-muted" data-summary></p>
      </div>
      <button type="button" class="btn btn-primary shrink-0" data-action="add-contact">${icon('user-plus', 'size-4')} Add contact</button>
    </div>

    <section aria-label="Statistics" class="grid grid-cols-2 gap-3 sm:grid-cols-6 sm:gap-4 xl:grid-cols-5" data-stats></section>

    <section class="card mt-4 grid gap-5 p-5 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)] sm:items-center" aria-label="Progress" data-progress></section>

    <div class="mt-6 grid grid-cols-1 gap-6 2xl:grid-cols-3">
      <section class="card min-w-0 2xl:col-span-2" aria-labelledby="list-title">
        <div class="flex flex-col gap-4 border-b border-line px-4 pt-4 sm:px-5">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <h2 id="list-title" class="card-title scroll-mt-24">Call list</h2>
            <div class="flex w-full flex-wrap rounded-lg bg-surface-2 p-1 sm:w-auto sm:flex-nowrap" role="tablist" aria-label="Call list views" data-tabs></div>
          </div>
          <div class="grid grid-cols-2 gap-2 pb-4 lg:grid-cols-4" data-toolbar>
            <div class="relative col-span-2 lg:col-span-4">
              <span class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-subtle">${icon('search', 'size-4')}</span>
              <input class="input pl-9" type="search" placeholder="Search name, phone, email, group…" aria-label="Search contacts" data-filter="q" value="${state.q}" autocomplete="off" />
            </div>
            <select class="select" aria-label="Filter by status" data-filter="status"></select>
            <select class="select" aria-label="Filter by category" data-filter="category">
              <option value="">All categories</option>
            </select>
            <select class="select" aria-label="Filter by priority" data-filter="priority">
              <option value="">All priorities</option>
              ${PRIORITIES.map((p) => html`<option value="${p.value}">${p.label}</option>`)}
            </select>
            <select class="select" aria-label="Sort" data-filter="sort">
              <option value="due">Sort: due date</option>
              <option value="priority">Sort: priority</option>
            </select>
          </div>
        </div>
        <div data-list-meta class="flex min-h-9 items-center justify-between gap-3 px-4 py-2.5 text-xs text-ink-subtle sm:px-5"></div>
        <div data-list></div>
      </section>

      <div class="grid grid-cols-1 content-start gap-6 lg:grid-cols-2 2xl:grid-cols-1">
        <section class="card" aria-labelledby="rem-title">
          <div class="card-header"><h2 id="rem-title" class="card-title">Reminders due</h2><a href="reminders.html" class="text-xs font-medium text-brand-fg hover:underline">All reminders</a></div>
          <div data-reminders></div>
        </section>
        <section class="card" aria-labelledby="week-title" data-week-ahead-card>
          <div class="card-header"><h2 id="week-title" class="card-title">Week ahead</h2><span class="text-xs text-ink-subtle" data-week-total></span></div>
          <div data-week-ahead></div>
        </section>
        <section class="card" aria-labelledby="bday-title">
          <div class="card-header"><h2 id="bday-title" class="card-title">Birthdays · next 14 days</h2></div>
          <div data-birthdays></div>
        </section>
      </div>
    </div>
  `,
);

const shell = initLayout({ user });

// ---- Renderers ----------------------------------------------------------------------

function greeting() {
  const hour = Number(toLocalTime(new Date().toISOString()).slice(0, 2)); // hour in India (IST)
  const part = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  return `${part}, ${user.full_name.split(' ')[0]}`;
}

function summaryText() {
  const t = model.dash.totals;
  if (!t.contacts) return `${formatDate(model.today, 'full')} · Add the people you want to keep in touch with.`;
  const parts = [];
  if (t.dueToday) parts.push(`${t.dueToday} ${t.dueToday === 1 ? 'call' : 'calls'} due today`);
  if (t.overdue) parts.push(`${t.overdue} overdue`);
  const todo = parts.length ? `You have ${parts.join(' and ')}.` : "You're all caught up for today.";
  return `${formatDate(model.today, 'full')} · ${todo}`;
}

/** 'tomorrow' for the default 1-day window, otherwise 'in the next N days'. */
const upcomingPeriod = () => (model.settings.upcoming_window_days === 1 ? 'tomorrow' : `in the next ${model.settings.upcoming_window_days} days`);

// Order: what needs doing today first, then progress, then the wider picture.
const STAT_DEFS = [
  { key: 'dueToday', label: "Today's calls", icon: 'phone', tone: 'bg-warning-soft text-warning-fg', target: { tab: 'today', status: 'due_today' }, hint: () => 'Next call is today' },
  { key: 'overdue', label: 'Overdue', icon: 'triangle-alert', tone: 'bg-danger-soft text-danger-fg', target: { tab: 'today', status: 'overdue' }, hint: () => 'Past their call date' },
  { key: 'completedToday', label: 'Completed today', icon: 'circle-check', tone: 'bg-success-soft text-success-fg', target: { tab: 'done' }, hint: () => (model.dash.totals.attemptsToday ? `+${model.dash.totals.attemptsToday} unanswered attempt${model.dash.totals.attemptsToday === 1 ? '' : 's'}` : 'Connected conversations') },
  { key: 'upcoming', label: 'Upcoming', icon: 'calendar-clock', tone: 'bg-info-soft text-info-fg', target: { tab: 'upcoming' }, hint: () => `Due ${upcomingPeriod()}` },
  { key: 'contacts', label: 'Total contacts', icon: 'users', tone: 'bg-brand-soft text-brand-fg', target: { href: 'contacts.html' }, hint: () => 'View all contacts' },
];

function renderStats() {
  const t = model.dash.totals;
  render(qs('[data-stats]', main), STAT_DEFS.map((s, i) => {
    const inner = html`
      <div class="flex items-start justify-between gap-2">
        <p class="text-sm font-medium text-ink-muted">${s.label}</p>
        <span class="grid size-9 shrink-0 place-items-center rounded-lg ${s.tone}">${icon(s.icon, 'size-[18px]')}</span>
      </div>
      <p class="mt-2 text-3xl font-semibold tracking-tight text-ink tabular-nums" data-stat-value="${s.key}">${formatNumber(t[s.key])}</p>
      <p class="mt-1 truncate text-xs text-ink-subtle">${s.hint()}</p>`;
    // Phone: 2 per row (first card full width). Tablet: 3 + 2 per row. Desktop: 5 in a row.
    const span = `${i === 0 ? 'col-span-2' : ''} ${i < 3 ? 'sm:col-span-2' : 'sm:col-span-3'} xl:col-span-1`;
    const cls = `card block p-4 text-left transition hover:border-line-strong hover:shadow-pop sm:p-5 ${span}`;
    return s.target.href
      ? html`<a href="${s.target.href}" class="${cls}" data-stat="${s.key}">${inner}</a>`
      : html`<button type="button" class="${cls} cursor-pointer" data-stat="${s.key}" data-stat-target="${JSON.stringify(s.target)}">${inner}</button>`;
  }));
}

function renderProgress() {
  const { progress: p, totals: t } = model.dash;
  render(qs('[data-progress]', main), html`
    <div>
      <div class="flex items-baseline justify-between gap-3">
        <p class="text-sm font-medium text-ink">Today's progress</p>
        <p class="text-sm text-ink-muted" data-progress-text><strong class="text-ink">${p.done}</strong> of ${p.planned} reached</p>
      </div>
      <div class="mt-3 h-2.5 overflow-hidden rounded-full bg-surface-3" role="progressbar" aria-label="Today's progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p.percent}">
        <div class="h-full rounded-full bg-success transition-all duration-500" style="width:${p.percent}%"></div>
      </div>
      <p class="mt-2 text-xs text-ink-subtle">${p.remaining ? `${p.remaining} still to call today (including overdue).` : p.planned ? 'Everyone due today has been reached.' : 'Nobody is due today.'}</p>
    </div>
    <div class="flex items-center gap-3 sm:border-l sm:border-line sm:pl-5">
      <span class="grid size-10 shrink-0 place-items-center rounded-xl bg-success-soft text-success-fg">${icon('chart-column', 'size-5')}</span>
      <div><p class="text-xl font-semibold text-ink tabular-nums" data-stat-value="completedThisMonth">${formatNumber(t.completedThisMonth)}</p><p class="text-xs text-ink-muted">Conversations this month</p></div>
    </div>
    <div class="flex items-center gap-3 sm:border-l sm:border-line sm:pl-5">
      <span class="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-soft text-brand-fg">${icon('phone-call', 'size-5')}</span>
      <div><p class="text-xl font-semibold text-ink tabular-nums" data-stat-value="callsThisYear">${formatNumber(t.callsThisYear)}</p><p class="text-xs text-ink-muted">Calls this year · ${formatNumber(t.connectedThisYear)} connected</p></div>
    </div>
  `);
}

function renderTabs() {
  const l = model.dash.lists;
  const tabs = [['today', 'To call', l.toCall.length], ['upcoming', 'Upcoming', l.upcoming.length], ['done', 'Done today', l.doneToday.length]];
  render(qs('[data-tabs]', main), tabs.map(([key, label, n]) => html`
    <button type="button" role="tab" aria-selected="${String(state.tab === key)}" tabindex="${state.tab === key ? '0' : '-1'}" data-tab="${key}"
      class="flex flex-1 items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 sm:flex-none sm:px-3 text-sm font-medium whitespace-nowrap transition ${state.tab === key ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'}">
      ${label}<span class="rounded-full px-1.5 text-xs tabular-nums ${state.tab === key ? 'bg-brand-soft text-brand-fg' : 'bg-surface-3 text-ink-subtle'}" data-tab-count="${key}">${n}</span>
    </button>`));

  // The status filter only applies to the "To call" tab.
  const status = qs('[data-filter="status"]', main);
  render(status, html`<option value="">${state.tab === 'today' ? 'Overdue + due today' : 'All statuses'}</option>
    ${state.tab === 'today' ? html`<option value="overdue">Overdue only</option><option value="due_today">Due today only</option>` : ''}`);
  status.disabled = state.tab !== 'today';
  if (state.tab !== 'today') state.status = '';
  status.value = state.status;
  // Categories include your own (Settings › Categories), known once settings have loaded.
  render(qs('[data-filter="category"]', main), html`<option value="">All categories</option>${categoryOptions().map((c) => html`<option value="${c.value}">${c.label}</option>`)}`);
  for (const k of ['category', 'priority', 'sort']) qs(`[data-filter="${k}"]`, main).value = state[k];
  qs('[data-filter="sort"]', main).disabled = state.tab === 'done';
}

const rowActions = (c) => {
  return html`
    <div class="flex items-center gap-1.5 lg:justify-end">
      ${callControl(c, { className: 'btn btn-secondary btn-sm btn-icon', content: icon('phone', 'size-4') })}
      <button type="button" class="btn btn-success btn-sm" data-action="call-done" data-id="${c.id}">${icon('check', 'size-4')}<span>Call done</span></button>
      <div data-dropdown data-contact-id="${c.id}">
        <button type="button" class="btn btn-ghost btn-sm btn-icon" data-dropdown-trigger aria-haspopup="menu" aria-expanded="false" aria-label="More actions for ${c.full_name}">${icon('ellipsis-vertical', 'size-4')}</button>
        <div data-dropdown-menu role="menu" class="menu" hidden>${contactMenuItems(icon)}</div>
      </div>
    </div>`;
};

const OUTCOME_WORDS = { no_answer: 'no answer', busy: 'busy', call_back_required: 'call back requested' };

function triedTodayNote(r) {
  if (!r.lastCallToday || r.connectedToday) return '';
  return html`<span class="mt-1 inline-flex items-center gap-1 text-xs text-ink-muted" data-tried-today>${icon('phone-missed', 'size-3.5')} Tried today at ${formatTime(r.lastCallToday.called_at)} · ${OUTCOME_WORDS[r.lastCallToday.outcome]}</span>`;
}

function scheduleRow(r) {
  const c = r.contact;
  return html`
    <li class="row-clickable grid gap-3 px-4 py-4 sm:px-5 rounded-xl border border-line bg-surface shadow-xs lg:rounded-none lg:border-0 lg:bg-transparent lg:shadow-none lg:hover:bg-surface-2/50 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1.1fr)_minmax(0,1fr)_auto] lg:items-center lg:gap-4" data-row="${c.id}" data-name="${c.full_name}">
      <div class="flex min-w-0 items-start gap-3">
        ${avatar(c.full_name)}
        <div class="min-w-0 flex-1">
          <button type="button" class="block max-w-full truncate text-left font-medium text-ink hover:text-brand-fg hover:underline" data-action="view" data-id="${c.id}">${c.full_name}</button>
          <div class="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
            <span>${categoryLabel(c.category)}</span><span aria-hidden="true">·</span>${priorityBadge(c.priority)}
          </div>
          ${triedTodayNote(r)}
        </div>
        <div class="shrink-0 lg:hidden">${statusBadge(r.status, r.daysUntil)}</div>
      </div>
      <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 pl-13 text-sm lg:block lg:pl-0">
        <div>${phoneNumbers(c)}</div>
        <p class="text-xs text-ink-subtle">Last call: ${dateOrDash(c.last_call_date)}</p>
      </div>
      <div class="hidden lg:block">
        ${statusBadge(r.status, r.daysUntil)}
        <p class="mt-1 text-xs text-ink-subtle" data-scheduled="${c.next_call_date ?? ''}">Scheduled ${dateOrDash(c.next_call_date)}</p>
      </div>
      <p class="pl-13 text-xs text-ink-subtle lg:hidden">Scheduled ${dateOrDash(c.next_call_date)} · ${contactFrequencyLabel(c)}</p>
      <div class="pl-13 lg:pl-0">${rowActions(c)}</div>
    </li>`;
}

function doneRow(r) {
  const c = r.contact;
  return html`
    <li class="row-clickable grid gap-3 px-4 py-4 sm:px-5 rounded-xl border border-line bg-surface shadow-xs lg:rounded-none lg:border-0 lg:bg-transparent lg:shadow-none lg:hover:bg-surface-2/50 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1.6fr)_auto] lg:items-center lg:gap-4" data-row="${c.id}" data-name="${c.full_name}">
      <div class="flex min-w-0 items-center gap-3">
        ${avatar(c.full_name)}
        <div class="min-w-0">
          <button type="button" class="block max-w-full truncate text-left font-medium text-ink hover:text-brand-fg hover:underline" data-action="view" data-id="${c.id}">${c.full_name}</button>
          <p class="text-xs text-ink-muted">Next call ${dateOrDash(c.next_call_date)}</p>
        </div>
      </div>
      <ul class="flex flex-wrap gap-2 pl-13 lg:pl-0">
        ${r.callsToday.map((call) => html`<li class="flex items-center gap-1.5 text-xs text-ink-muted"><span class="tabular-nums">${formatTime(call.called_at)}</span>${outcomeBadge(call.outcome)}</li>`)}
      </ul>
      <div class="pl-13 lg:pl-0">${rowActions(c)}</div>
    </li>`;
}

function currentRows() {
  const lists = model.dash.lists;
  const source = { today: lists.toCall, upcoming: lists.upcoming, done: lists.doneToday }[state.tab];
  const filtered = filterRows(source, state);
  return { source, rows: state.tab === 'done' ? filtered : sortRows(filtered, state.sort) };
}

const filtersActive = () => Boolean(state.q || state.status || state.category || state.priority || state.group);

function renderList() {
  const { rows } = currentRows();
  const meta = qs('[data-list-meta]', main);
  meta.classList.toggle('hidden', !filtersActive());
  render(meta, filtersActive() ? html`<button type="button" class="font-medium text-brand-fg hover:underline" data-action="clear-filters">Clear filters</button>` : '');

  const list = qs('[data-list]', main);
  if (!model.dash.totals.contacts) {
    render(list, emptyState({
      iconName: 'users', title: 'No contacts yet',
      // Sample data is offered only where the mode has it (Demo Mode).
      message: data.capabilities.sampleData
        ? 'Add the people you want to stay in touch with, or load sample data from Settings to explore.'
        : 'Add the people you want to stay in touch with, or import a backup or a CSV file from Settings.',
      action: html`<div class="flex flex-wrap justify-center gap-2"><button type="button" class="btn btn-primary" data-action="add-contact">${icon('user-plus', 'size-4')} Add contact</button>
        <a class="btn btn-secondary" href="settings.html" data-empty-settings>${icon('database', 'size-4')} ${data.capabilities.sampleData ? 'Demo data settings' : 'Import data'}</a></div>`,
    }));
    return;
  }
  if (!rows.length) {
    const msg = filtersActive()
      ? { iconName: 'search', title: 'No matches', message: 'No one in this list matches your search or filters.', action: html`<button type="button" class="btn btn-secondary" data-action="clear-filters">Clear filters</button>` }
      : {
        today: { iconName: 'circle-check', title: "You're all caught up", message: 'Nobody is due or overdue today. Nice work keeping in touch!' },
        upcoming: { iconName: 'calendar', title: 'Nothing coming up', message: `No calls are scheduled ${upcomingPeriod()}.` },
        done: { iconName: 'phone', title: 'No calls yet today', message: 'Calls you record today will appear here.' },
      }[state.tab];
    render(list, emptyState(msg));
    return;
  }
  const header = state.tab === 'done'
    ? html`<div class="hidden grid-cols-[minmax(0,1.5fr)_minmax(0,1.6fr)_auto] gap-4 border-y border-line bg-surface-2/60 px-5 py-2 text-xs font-medium text-ink-subtle lg:grid"><span>Contact</span><span>Today's calls</span><span class="w-52"></span></div>`
    : html`<div class="hidden grid-cols-[minmax(0,1.5fr)_minmax(0,1.1fr)_minmax(0,1fr)_auto] gap-4 border-y border-line bg-surface-2/60 px-5 py-2 text-xs font-medium text-ink-subtle lg:grid"><span>Contact</span><span>Phone · last call</span><span>Status · scheduled</span><span class="w-52"></span></div>`;
  const pg = paginate(rows, state.page, pageSize);
  if (pg.page !== state.page) {
    state.page = pg.page; // e.g. the last row of the last page was marked done
    syncUrl();
  }
  render(list, html`${header}<ul class="grid grid-cols-1 gap-3 border-t border-line bg-surface-2/50 p-3 sm:p-4 lg:block lg:divide-y lg:divide-line lg:border-t-0 lg:bg-transparent lg:p-0" data-rows>${pg.rows.map(state.tab === 'done' ? doneRow : scheduleRow)}</ul>
    ${pagination(pg, { label: 'Call list pages', className: 'border-t border-line px-4 py-3 sm:px-5' })}`);
}

function renderSide() {
  const { remindersDue, birthdays } = model.dash;
  const names = new Map(model.contacts.map((c) => [c.id, c.full_name]));
  render(qs('[data-reminders]', main), remindersDue.length
    ? html`<ul class="divide-y divide-line">${remindersDue.slice(0, 6).map((r) => {
      const d = daysBetween(model.today, r.due_date);
      return html`<li class="flex items-start gap-3 px-5 py-3" data-reminder="${r.id}">
        <span class="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg ${d < 0 ? 'bg-danger-soft text-danger-fg' : 'bg-warning-soft text-warning-fg'}">${icon('bell', 'size-4')}</span>
        <div class="min-w-0 flex-1">
          <p class="truncate text-sm font-medium text-ink">${r.title}</p>
          <p class="text-xs text-ink-muted">${r.contact_id && names.get(r.contact_id) ? `${names.get(r.contact_id)} · ` : ''}${d === 0 ? 'Due today' : `${-d} day${d === -1 ? '' : 's'} overdue`}</p>
        </div>
        <div class="flex shrink-0 items-center gap-1">
          <button type="button" class="btn btn-ghost btn-sm" data-action="complete-reminder" data-id="${r.id}" aria-label="Mark ${r.title} done">${icon('check', 'size-4')} Done</button>
          ${snoozeMenu(r)}
        </div>
      </li>`;
    })}</ul>${remindersDue.length > 6 ? html`<p class="px-5 pb-3 text-xs text-ink-subtle">+${remindersDue.length - 6} more</p>` : ''}`
    : html`<p class="flex items-center gap-2 px-5 py-6 text-sm text-ink-muted">${icon('circle-check', 'size-4 text-success-fg')} No reminders due.</p>`);

  render(qs('[data-birthdays]', main), birthdays.length
    ? html`<ul class="divide-y divide-line">${birthdays.map((b) => html`<li class="flex items-center gap-3 px-5 py-3" data-birthday="${b.contact.id}">
        <span class="grid size-8 shrink-0 place-items-center rounded-lg bg-brand-soft text-brand-fg">${icon('cake', 'size-4')}</span>
        <div class="min-w-0 flex-1">
          <button type="button" class="block max-w-full truncate text-left text-sm font-medium text-ink hover:underline" data-action="view" data-id="${b.contact.id}">${b.contact.full_name}</button>
          <p class="text-xs text-ink-muted">${formatDate(b.date, 'short-weekday')} · turns ${b.turning}</p>
        </div>
        <span class="badge ${b.daysUntil === 0 ? 'badge-success' : 'badge-neutral'} shrink-0">${relativeDayLabel(b.daysUntil)}</span>
      </li>`)}</ul>`
    : html`<p class="px-5 py-6 text-sm text-ink-muted">No birthdays in the next two weeks.</p>`);
}

function renderWeekAhead() {
  const week = model.dash.weekAhead;
  const total = week.reduce((n, d) => n + d.contacts.length, 0);
  qs('[data-week-total]', main).textContent = total ? `${formatNumber(total)} ${total === 1 ? 'call' : 'calls'} planned` : '';
  render(qs('[data-week-ahead]', main), !model.dash.totals.contacts
    ? html`<p class="px-5 py-6 text-sm text-ink-muted">Add contacts to see the calls planned for the coming week.</p>`
    : html`<ul class="divide-y divide-line">${week.map((d, i) => {
      const shown = d.contacts.slice(0, 3);
      const more = d.contacts.length - shown.length;
      // 'Wed 25 Nov' (or 'Wed, 25 Nov') → 'Wed' + '25 Nov'
      const [weekday, ...dayMonth] = formatDate(d.date, 'short-weekday').replace(',', '').split(' ');
      return html`<li class="flex items-start gap-3 px-5 py-2.5" data-week-day="${d.date}" data-week-count="${d.contacts.length}">
        <div class="w-20 shrink-0 pt-0.5">
          <p class="text-sm font-medium ${d.contacts.length ? 'text-ink' : 'text-ink-subtle'}">${i === 0 ? 'Tomorrow' : weekday}</p>
          <p class="text-xs text-ink-subtle">${i === 0 ? `${weekday} ${dayMonth.join(' ')}` : dayMonth.join(' ')}</p>
        </div>
        <div class="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          ${d.contacts.length
            ? html`${shown.map((c) => html`<button type="button" class="inline-flex max-w-full items-center gap-1.5 truncate rounded-full border border-line py-0.5 pr-2.5 pl-0.5 text-xs font-medium text-ink transition hover:border-line-strong hover:bg-surface-2" data-action="view" data-id="${c.id}" title="${c.full_name}${c.priority === 'high' ? ' · high priority' : ''}">
                <span class="grid size-5 shrink-0 place-items-center rounded-full ${c.priority === 'high' ? 'bg-danger-soft text-danger-fg' : 'bg-surface-3 text-ink-muted'}" aria-hidden="true">${c.priority === 'high' ? icon('flag', 'size-3') : initials(c.full_name).charAt(0)}</span>
                <span class="truncate">${c.full_name}</span></button>`)}
              ${more > 0 ? html`<span class="text-xs text-ink-subtle">+${more} more</span>` : ''}`
            : html`<span class="pt-0.5 text-xs text-ink-subtle">Nothing due</span>`}
        </div>
        ${d.contacts.length ? html`<span class="badge badge-neutral shrink-0 tabular-nums" aria-label="${d.contacts.length} due">${d.contacts.length}</span>` : ''}
      </li>`;
    })}</ul>`);
}

function renderAll() {
  qs('[data-greeting]', main).textContent = greeting();
  qs('[data-summary]', main).textContent = summaryText();
  renderStats();
  renderProgress();
  renderTabs();
  renderList();
  renderSide();
  renderWeekAhead();
  shell.setNavBadge('dashboard', model.dash.lists.toCall.length);
}

// Ordered refresh; a failure shows a banner with "Try again" (ui/page-refresh.js).
const refresh = createRefresher({ main, load, apply: (next) => { model = next; renderAll(); } });

await refresh();
data.subscribe((e) => refresh({ ifChanged: e.external })); // fix T1: a live echo with the same data does not redraw

// A page left open past midnight is refreshed by the data service's
// day-change event (services/day-watcher.js), like every other page.

// ---- Interactions ---------------------------------------------------------------------

const ctx = () => ({ data, settings: model.settings, today: model.today });
const findContact = (id) => model.contacts.find((c) => c.id === id);

// Clicking a row of the call list (outside its controls) opens the contact's details.
onRowClick(main, '[data-rows] [data-row]', (row) => {
  const c = findContact(row.dataset.row);
  if (c) actions.view(c).catch((err) => toast(err.message, { type: 'error' }));
});

const actions = createContactActions(ctx);

function applyState() {
  state.page = 1;
  qs('[data-filter="q"]', main).value = state.q;
  syncUrl();
  renderTabs();
  renderList();
}

on(main, 'click', '[data-action]', async (e, el) => {
  const id = el.dataset.id;
  try {
    switch (el.dataset.action) {
      case 'add-contact': openContactForm({ ...ctx() }); break;
      case 'view': await actions.view(findContact(id)); break;
      case 'call-done': actions.callDone(findContact(id)); break;
      case 'clear-filters':
        Object.assign(state, { q: '', status: '', category: '', priority: '', group: '' });
        applyState();
        break;
      case 'complete-reminder':
        await completeReminder(data, model.dash.remindersDue.find((r) => r.id === id));
        break;
      default: break;
    }
  } catch (err) {
    toast(err.message, { type: 'error' });
  }
});

main.addEventListener('dropdown:select', (e) => {
  const snoozeId = e.target.closest('[data-snooze-menu]')?.dataset.snoozeMenu;
  if (snoozeId) {
    snoozeReminder(data, model.dash.remindersDue.find((r) => r.id === snoozeId), e.detail.value, model.today).catch((err) => toast(err.message, { type: 'error' }));
    return;
  }
  const c = findContact(e.target.closest('[data-contact-id]')?.dataset.contactId);
  if (!c) return;
  actions[MENU_ACTION[e.detail.value]]?.(c);
});

on(main, 'click', '[data-tab]', (_e, btn) => {
  state.tab = btn.dataset.tab;
  applyState();
});

// Arrow keys move between tabs (WAI-ARIA tabs pattern).
on(main, 'keydown', '[data-tab]', (e, btn) => {
  if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  e.preventDefault();
  const i = TABS.indexOf(btn.dataset.tab) + (e.key === 'ArrowRight' ? 1 : -1);
  state.tab = TABS[(i + TABS.length) % TABS.length];
  applyState();
  qs(`[data-tab="${state.tab}"]`, main).focus();
});

on(main, 'click', '[data-stat-target]', (_e, btn) => {
  const t = JSON.parse(btn.dataset.statTarget);
  Object.assign(state, { q: '', category: '', priority: '', group: '', status: t.status || '', tab: t.tab });
  applyState();
  qs('#list-title', main).scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
});

const applySearch = debounce(() => {
  state.page = 1;
  syncUrl();
  renderList();
}, 120);
on(main, 'input', '[data-filter="q"]', (_e, input) => {
  state.q = input.value;
  applySearch();
});
on(main, 'change', 'select[data-filter]', (_e, sel) => {
  state[sel.dataset.filter] = sel.value;
  state.page = 1;
  syncUrl();
  renderList();
});

bindPagination(main, {
  onPage: (n) => {
    state.page = n;
    syncUrl();
    renderList();
    const title = qs('#list-title', main);
    if (title.getBoundingClientRect().top < 0) title.scrollIntoView({ block: 'start' });
  },
  onSize: (size) => {
    pageSize = size;
    state.page = 1;
    setPref('dashboard.pageSize', size);
    syncUrl();
    renderList();
    qs('[data-page-size]', main)?.focus();
  },
});
