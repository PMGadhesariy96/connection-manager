// Call History page - Step 1G.
//   Calls tab:   complete, read-only history grouped by day, with filters
//                (date range, outcome, category, contact, text) and a
//                contact-wise view (?contact=<id>).
//   Reports tab: monthly and yearly reports with connected calls and
//                unanswered attempts shown separately.
// All data comes from the data service; the page re-renders on any change.

import { initLayout } from '../core/layout.js';
import { startApp } from '../core/app.js';
import { html, render, on, qs } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { avatar, badge, emptyState, paginate, pagination, bindPagination, PAGE_SIZES } from '../ui/components.js';
import { getPref, setPref } from '../core/preferences.js';
import { toast } from '../ui/toast.js';
import { filterButton, openFilterDialog, filterChips } from '../ui/filter-panel.js';
import { stackedColumns } from '../ui/chart.js';
import { categoryOptions } from '../domain/constants.js';
import { CALL_OUTCOMES, addMonths, getCallStatus, daysBetween } from '../domain/scheduler.js';
import {
  DATE_PRESETS, resolveDateRange, enrichCalls, filterCalls, summarize, groupByDay, monthlyReport, yearlyReport, reportYears, monthEnd,
} from '../domain/call-history.js';
import { debounce, formatDate, formatTime, formatNumber, pluralize } from '../core/utilities.js';
import { outcomeBadge, categoryLabel, contactFrequencyLabel, dateOrDash, statusBadge, OUTCOME_STYLE, phoneChoices } from '../features/display.js';
import { createContactActions } from '../features/contact-actions.js';
import { openCallDetails } from '../features/call-details.js';
import { openRecordCallPicker } from '../features/record-call.js';
import { createRefresher } from '../ui/page-refresh.js';

const { user, data } = await startApp();
const main = document.getElementById('main');
const SERIES = [
  { key: 'connected', label: 'Connected', className: 'bg-chart-connected' },
  { key: 'unanswered', label: 'Unanswered', className: 'bg-chart-unanswered' },
];
const OUTCOME_FILTERS = [
  { value: 'connected', label: 'Connected' },
  { value: 'unanswered', label: 'Unanswered (all)' },
  ...Object.entries(CALL_OUTCOMES).filter(([k]) => k !== 'connected').map(([value, o]) => ({ value, label: o.label })),
];

// ---- State (in the URL) ---------------------------------------------------------------

const p = new URLSearchParams(location.search);
const FILTER_KEYS = ['range', 'from', 'to', 'outcome', 'category', 'contact', 'q'];
const state = {
  tab: p.get('tab') === 'reports' ? 'reports' : 'calls',
  range: DATE_PRESETS.some((d) => d.value === p.get('range')) ? p.get('range') : (p.get('from') || p.get('to') ? 'custom' : 'all'),
  from: p.get('from') || '',
  to: p.get('to') || '',
  outcome: OUTCOME_FILTERS.some((o) => o.value === p.get('outcome')) ? p.get('outcome') : '',
  category: p.get('category') || '',
  contact: p.get('contact') || '',
  q: p.get('q') || '',
  rtype: p.get('rtype') === 'year' ? 'year' : 'month',
  rmonth: /^\d{4}-\d{2}$/.test(p.get('rmonth') || '') ? p.get('rmonth') : '',
  ryear: /^\d{4}$/.test(p.get('ryear') || '') ? p.get('ryear') : '',
  page: 1,
  pageSize: PAGE_SIZES.includes(getPref('history.pageSize', null)) ? getPref('history.pageSize') : PAGE_SIZES[0],
};
if (state.from && state.to && state.from > state.to) [state.from, state.to] = [state.to, state.from]; // a link with From after To

function syncUrl() {
  const q = new URLSearchParams();
  if (state.tab === 'reports') {
    q.set('tab', 'reports');
    q.set('rtype', state.rtype);
    if (state.rtype === 'month') q.set('rmonth', state.rmonth);
    else q.set('ryear', state.ryear);
  } else {
    for (const k of FILTER_KEYS) {
      if (!state[k] || (k === 'range' && state.range === 'all')) continue;
      if ((k === 'from' || k === 'to') && state.range !== 'custom') continue;
      q.set(k, state[k]);
    }
  }
  history.replaceState(null, '', `${location.pathname}${q.toString() ? `?${q}` : ''}`);
}

let model = null; // { calls, contacts, rows, settings, today }

async function load() {
  const [calls, contacts, settings, today] = await Promise.all([data.calls.list(), data.contacts.list(), data.settings.get(), data.settings.today()]);
  return { calls, contacts, rows: enrichCalls(calls, contacts), settings, today };
}

// ---- Frame -----------------------------------------------------------------------------

render(main, html`
  <div class="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
    <div class="min-w-0">
      <h1 class="text-2xl font-semibold tracking-tight text-ink sm:text-[28px]">Call History</h1>
      <p class="mt-1 text-sm text-ink-muted" data-subtitle></p>
    </div>
    <div class="flex shrink-0 items-center gap-2">
      <div class="flex rounded-lg bg-surface-2 p-1" role="tablist" aria-label="Call history views" data-tabs>
        <button type="button" role="tab" data-tab="calls" class="rounded-md px-3 py-1.5 text-sm font-medium">${icon('history', 'mr-1.5 inline size-4')}Calls</button>
        <button type="button" role="tab" data-tab="reports" class="rounded-md px-3 py-1.5 text-sm font-medium">${icon('chart-column', 'mr-1.5 inline size-4')}Reports</button>
      </div>
      <button type="button" class="btn btn-primary" data-action="record">${icon('phone-call', 'size-4')}<span class="hidden sm:inline">Record a call</span><span class="sm:hidden">Record</span></button>
    </div>
  </div>
  <div data-panel-calls></div>
  <div data-panel-reports hidden></div>
`);

const shell = initLayout({ user });
const ctx = () => ({ data, settings: model.settings, today: model.today });
const actions = createContactActions(ctx);

// ---- Shared bits ---------------------------------------------------------------------------

const kpi = (label, value, hint = '', key = '') => html`
  <div class="card p-4">
    <p class="text-xs font-medium text-ink-muted">${label}</p>
    <p class="mt-1 text-2xl font-semibold tracking-tight text-ink tabular-nums" ${key ? html`data-kpi="${key}"` : ''}>${value}</p>
    ${hint ? html`<p class="mt-0.5 text-xs text-ink-subtle">${hint}</p>` : ''}
  </div>`;

function summaryTiles(s, { coverage = null } = {}) {
  return html`
    <div class="grid grid-cols-2 gap-3 lg:grid-cols-4" data-summary>
      ${kpi('Total calls', formatNumber(s.total), pluralize(s.peopleCalled, 'person', 'people') + ' called', 'total')}
      ${kpi('Connected', formatNumber(s.connected), `${pluralize(s.peopleReached, 'person', 'people')} reached`, 'connected')}
      ${kpi('Unanswered attempts', formatNumber(s.unanswered), `${s.byOutcome.no_answer} no answer · ${s.byOutcome.busy} busy · ${s.byOutcome.call_back_required} call back`, 'unanswered')}
      ${coverage
        ? kpi('People reached', `${coverage.percent}%`, `${coverage.reached} of ${pluralize(coverage.total, 'contact')}`, 'coverage')
        : kpi('Connection rate', `${s.connectionRate}%`, 'Connected ÷ all calls', 'rate')}
    </div>`;
}

const dayHeading = (date) => {
  const diff = daysBetween(model.today, date);
  const rel = diff === 0 ? 'Today' : diff === -1 ? 'Yesterday' : '';
  return rel ? `${rel} · ${formatDate(date, 'full')}` : formatDate(date, 'full');
};

// ---- Calls tab -------------------------------------------------------------------------------

function currentRange() {
  return resolveDateRange(state.range, model.today, { from: state.from, to: state.to });
}

function filtered() {
  const { from, to } = currentRange();
  return filterCalls(model.rows, { from, to, outcome: state.outcome, category: state.category, contact: state.contact, q: state.q });
}


function contactFocus() {
  const c = model.contacts.find((x) => x.id === state.contact);
  if (!c) return '';
  const s = summarize(model.calls.filter((x) => x.contact_id === c.id));
  const st = getCallStatus(c.next_call_date, model.today, model.settings.upcoming_window_days);
  return html`
    <section class="card mb-4 p-4 sm:p-5" aria-label="Contact call history" data-contact-focus="${c.id}">
      <div class="flex flex-col gap-4 sm:flex-row sm:items-center">
        <div class="flex min-w-0 flex-1 items-center gap-3">
          ${avatar(c.full_name, 'lg')}
          <div class="min-w-0">
            <p class="text-xs font-medium text-ink-subtle">Call history for</p>
            <h2 class="truncate text-lg font-semibold text-ink">${c.full_name}</h2>
            <p class="text-sm text-ink-muted">${phoneChoices(c).map((p, i) => html`${i ? ' / ' : ''}<a href="${p.href}" class="tabular-nums hover:text-brand-fg" aria-label="${p.label}: ${p.number}">${p.number}</a>`)} · ${categoryLabel(c.category)} · ${contactFrequencyLabel(c)}</p>
          </div>
        </div>
        <div class="flex shrink-0 flex-wrap gap-2">
          <button type="button" class="btn btn-secondary btn-sm" data-action="view-contact" data-id="${c.id}">${icon('user', 'size-4')} View contact</button>
          <button type="button" class="btn btn-success btn-sm" data-action="call-done" data-id="${c.id}">${icon('check', 'size-4')} Call done</button>
          <button type="button" class="btn btn-ghost btn-sm" data-action="clear-contact">${icon('x', 'size-4')} All contacts</button>
        </div>
      </div>
      <dl class="mt-4 grid grid-cols-2 gap-3 border-t border-line pt-4 text-sm sm:grid-cols-5">
        <div><dt class="text-xs text-ink-subtle">Calls logged</dt><dd class="font-semibold text-ink tabular-nums" data-focus-total>${s.total}</dd></div>
        <div><dt class="text-xs text-ink-subtle">Connected</dt><dd class="font-semibold text-ink tabular-nums" data-focus-connected>${s.connected}</dd></div>
        <div><dt class="text-xs text-ink-subtle">Unanswered</dt><dd class="font-semibold text-ink tabular-nums" data-focus-unanswered>${s.unanswered}</dd></div>
        <div><dt class="text-xs text-ink-subtle">Last call</dt><dd class="text-ink">${dateOrDash(c.last_call_date)}</dd></div>
        <div><dt class="text-xs text-ink-subtle">Next call</dt><dd class="flex flex-wrap items-center gap-1.5 text-ink">${dateOrDash(c.next_call_date)} ${statusBadge(st.status, st.daysUntil)}</dd></div>
      </dl>
    </section>`;
}

// The dropdown filters that live in the "Filters" dialog.
const DIALOG_KEYS = ['outcome', 'category', 'contact'];
const filterFields = () => [
  { key: 'outcome', label: 'Outcome', options: OUTCOME_FILTERS },
  { key: 'category', label: 'Category', options: categoryOptions() },
  { key: 'contact', label: 'Contact', options: model.contacts.map((c) => ({ value: c.id, label: c.full_name })) },
];

function activeChips() {
  const chips = [];
  if (state.range !== 'all') {
    const label = state.range === 'custom'
      ? `${state.from ? formatDate(state.from) : 'Start'} to ${state.to ? formatDate(state.to) : 'today'}`
      : DATE_PRESETS.find((d) => d.value === state.range)?.label;
    chips.push({ key: 'range', value: state.range, label });
  }
  if (state.outcome) chips.push({ key: 'outcome', value: state.outcome, label: `Outcome: ${OUTCOME_FILTERS.find((o) => o.value === state.outcome)?.label ?? state.outcome}` });
  if (state.category) chips.push({ key: 'category', value: state.category, label: `Category: ${categoryLabel(state.category)}` });
  if (state.contact) chips.push({ key: 'contact', value: state.contact, label: `Contact: ${model.contacts.find((c) => c.id === state.contact)?.full_name ?? 'Deleted contact'}` });
  if (state.q) chips.push({ key: 'q', value: state.q, label: `“${state.q}”` });
  return chips;
}

function filterBar() {
  const chips = activeChips();
  return html`
    <section class="card p-4 sm:p-5" aria-label="Filters">
      <div class="grid grid-cols-[minmax(0,1fr)_auto] gap-2 md:grid-cols-[minmax(0,1fr)_14rem_auto]">
        <div class="relative col-span-2 md:col-span-1">
          <span class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-subtle">${icon('search', 'size-4')}</span>
          <input class="input pl-9" type="search" placeholder="Search name or notes…" aria-label="Search calls" data-filter="q" value="${state.q}" autocomplete="off" />
        </div>
        <select class="select" aria-label="Date range" data-filter="range">
          ${DATE_PRESETS.map((d) => html`<option value="${d.value}" ${state.range === d.value ? 'selected' : ''}>${d.label}</option>`)}
        </select>
        ${filterButton(DIALOG_KEYS.filter((k) => state[k]).length)}
      </div>
      <div class="mt-3 ${state.range === 'custom' ? 'grid' : 'hidden'} grid-cols-2 gap-2 sm:max-w-md" data-custom-range>
        <label class="text-xs text-ink-muted">From<input class="input mt-1" type="date" data-filter="from" value="${state.from}" max="${model.today}" /></label>
        <label class="text-xs text-ink-muted">To<input class="input mt-1" type="date" data-filter="to" value="${state.to}" max="${model.today}" /></label>
      </div>
      <div class="mt-3 flex flex-wrap items-center gap-1.5" role="group" aria-label="Quick outcome filter">
        ${[['', 'All calls'], ['connected', 'Connected'], ['unanswered', 'Unanswered attempts']].map(([v, l]) => {
          const on_ = state.outcome === v;
          return html`<button type="button" class="rounded-full border px-3 py-1.5 text-sm font-medium transition ${on_ ? 'border-brand bg-brand text-white' : 'border-line bg-surface text-ink-muted hover:border-line-strong hover:text-ink'}" aria-pressed="${String(on_)}" data-outcome-chip="${v}">${l}</button>`;
        })}
      </div>
      ${chips.length ? html`<div class="mt-3">${filterChips(chips)}</div>` : ''}
    </section>`;
}

function callRow({ call, contact }) {
  const s = OUTCOME_STYLE[call.outcome];
  const toneBg = { success: 'bg-success-soft text-success-fg', neutral: 'bg-surface-3 text-ink-muted', warning: 'bg-warning-soft text-warning-fg', info: 'bg-info-soft text-info-fg' }[s.tone];
  return html`
    <li class="overflow-hidden rounded-xl border border-line bg-surface shadow-card lg:rounded-none lg:border-0 lg:bg-transparent lg:shadow-none" data-call-row="${call.id}" data-outcome="${call.outcome}" data-contact="${call.contact_id}" data-error="${call.error ? 'true' : 'false'}" ${call.error ? html`style="opacity:.72"` : ''}>
      <button type="button" class="grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-3 px-4 py-3.5 text-left transition hover:bg-surface-2/60 sm:px-5 lg:grid-cols-[4.5rem_auto_minmax(0,1.2fr)_minmax(0,1.6fr)_auto] lg:items-center" data-action="call-details" data-id="${call.id}" aria-label="Call with ${contact?.full_name ?? 'deleted contact'}, ${CALL_OUTCOMES[call.outcome].label}, ${formatTime(call.called_at)}">
        <span class="hidden text-sm text-ink-muted tabular-nums lg:block" data-call-time>${formatTime(call.called_at)}</span>
        <span class="grid size-9 place-items-center rounded-full ${toneBg}" aria-hidden="true">${icon(s.icon, 'size-4')}</span>
        <span class="min-w-0">
          <span class="block truncate font-medium text-ink" data-call-contact>${contact?.full_name ?? 'Deleted contact'}</span>
          <span class="block truncate text-xs text-ink-muted"><span class="lg:hidden">${formatTime(call.called_at)} · </span>${contact ? `${contact.mobile_number} · ${categoryLabel(contact.category)}` : ''}</span>
          <span class="mt-1.5 flex flex-wrap gap-1.5 lg:hidden">${outcomeBadge(call.outcome)}${call.resets_schedule && !call.error ? badge('Schedule reset', 'success', { iconName: 'calendar-clock' }) : ''}${call.error ? badge('Recorded in error', 'warning', { iconName: 'triangle-alert' }) : ''}</span>
          ${call.notes ? html`<span class="mt-1.5 line-clamp-2 block text-sm text-ink-muted lg:hidden">${call.notes}</span>` : ''}
        </span>
        <span class="hidden min-w-0 lg:block">
          <span class="flex flex-wrap items-center gap-1.5">${outcomeBadge(call.outcome)}${call.resets_schedule && !call.error ? badge('Schedule reset', 'success', { iconName: 'calendar-clock' }) : ''}${call.error ? badge('Recorded in error', 'warning', { iconName: 'triangle-alert' }) : ''}${call.follow_up_date ? badge(`Follow-up ${formatDate(call.follow_up_date, 'short-weekday')}`, 'info', { iconName: 'bell' }) : ''}</span>
          ${call.notes ? html`<span class="mt-1 block truncate text-sm text-ink-muted" data-call-notes>${call.notes}</span>` : ''}
        </span>
        <span class="self-center text-ink-subtle">${icon('chevron-right', 'size-4')}</span>
      </button>
    </li>`;
}

function renderCalls() {
  const panel = qs('[data-panel-calls]', main);
  const all = filtered();
  const pg = paginate(all, state.page, state.pageSize);
  state.page = pg.page; // clamped (e.g. after filters shrink the list)
  const shown = pg.rows;
  const s = summarize(all.map((r) => r.call));

  let list;
  if (!model.calls.length) {
    list = html`<div class="card">${emptyState({ iconName: 'phone', title: 'No calls recorded yet', message: 'When you mark a call as done, it is saved here permanently.', action: html`<button type="button" class="btn btn-primary" data-action="record">${icon('phone-call', 'size-4')} Record a call</button>` })}</div>`;
  } else if (!all.length) {
    list = html`<div class="card">${emptyState({ iconName: 'search', title: 'No calls match', message: 'Try a different date range or clear the filters.', action: html`<button type="button" class="btn btn-secondary" data-action="clear-filters">Clear filters</button>` })}</div>`;
  } else {
    list = html`
      <div class="space-y-5 lg:space-y-0 lg:overflow-hidden lg:rounded-xl lg:border lg:border-line lg:bg-surface lg:shadow-card" data-call-list>
        ${groupByDay(shown).map((g) => html`
          <section aria-label="${dayHeading(g.date)}" data-day="${g.date}">
            <h3 class="flex items-center justify-between gap-3 px-1 pb-2 text-xs font-semibold text-ink-muted lg:border-b lg:border-line lg:bg-surface-2/70 lg:px-5 lg:py-2">
              <span>${dayHeading(g.date)}</span><span class="font-normal">${pluralize(g.rows.length, 'call')}</span>
            </h3>
            <ul class="grid grid-cols-1 gap-3 lg:block lg:divide-y lg:divide-line lg:border-b lg:border-line lg:last:border-b-0">${g.rows.map(callRow)}</ul>
          </section>`)}
      </div>
      ${pagination(pg, { label: 'Call history pages', className: 'mt-4 px-1' })}`;
  }

  const searchFocused = document.activeElement?.dataset?.filter === 'q';
  render(panel, html`
    ${contactFocus()}
    ${filterBar()}
    <div class="mt-4">${summaryTiles(s)}</div>
    <div class="mt-4">${list}</div>
  `);
  if (searchFocused) {
    const input = qs('[data-filter="q"]', panel);
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }
}

// ---- Reports tab ---------------------------------------------------------------------------------

const monthName = (ym) => formatDate(`${ym}-01`, 'month-year');

function breakdown(report) {
  const s = report.summary;
  const maxOutcome = Math.max(1, ...Object.values(s.byOutcome));
  return html`
    <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <section class="card p-5" aria-labelledby="by-outcome">
        <h3 id="by-outcome" class="card-title">By outcome</h3>
        <ul class="mt-4 space-y-3" data-by-outcome>
          ${Object.entries(CALL_OUTCOMES).map(([k, o]) => html`
            <li class="grid grid-cols-[9rem_minmax(0,1fr)_2.5rem] items-center gap-3 text-sm" data-outcome-row="${k}">
              <span class="flex items-center gap-2 text-ink">${icon(OUTCOME_STYLE[k].icon, 'size-4 text-ink-subtle')}${o.label}</span>
              <span class="h-2 rounded-full bg-surface-3"><span class="block h-2 rounded-full ${k === 'connected' ? 'bg-chart-connected' : 'bg-chart-unanswered'}" style="width:${(s.byOutcome[k] / maxOutcome) * 100}%"></span></span>
              <span class="text-right font-medium text-ink tabular-nums">${s.byOutcome[k]}</span>
            </li>`)}
        </ul>
      </section>
      <section class="card overflow-hidden" aria-labelledby="by-cat">
        <h3 id="by-cat" class="card-title px-5 pt-5">By category</h3>
        ${report.byCategory.length
          ? html`<ul class="mt-3 grid gap-3 px-4 pb-4 sm:hidden" data-category-cards>${report.byCategory.map((r) => html`
              <li class="rounded-xl border border-line bg-surface p-3" data-category-card="${r.category}">
                <p class="font-medium text-ink">${r.label}</p>
                <dl class="mt-2 grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
                  <div><dt class="text-xs text-ink-subtle">Calls</dt><dd class="font-medium text-ink tabular-nums">${r.calls}</dd></div>
                  <div><dt class="text-xs text-ink-subtle">Connected</dt><dd class="font-medium text-ink tabular-nums">${r.connected}</dd></div>
                  <div><dt class="text-xs text-ink-subtle">Unanswered</dt><dd class="font-medium text-ink tabular-nums">${r.unanswered}</dd></div>
                  <div><dt class="text-xs text-ink-subtle">People reached</dt><dd class="font-medium text-ink tabular-nums">${r.people}</dd></div>
                </dl>
              </li>`)}</ul>
            <div class="mt-3 hidden overflow-x-auto sm:block"><table class="w-full text-sm" data-by-category>
              <thead class="border-y border-line bg-surface-2/60 text-xs text-ink-subtle"><tr>
                <th scope="col" class="px-5 py-2 text-left font-medium">Category</th><th scope="col" class="px-3 py-2 text-right font-medium">Calls</th>
                <th scope="col" class="px-3 py-2 text-right font-medium">Connected</th><th scope="col" class="px-3 py-2 text-right font-medium">Unanswered</th><th scope="col" class="px-5 py-2 text-right font-medium">People reached</th>
              </tr></thead>
              <tbody class="divide-y divide-line">${report.byCategory.map((r) => html`<tr data-category-row="${r.category}">
                <th scope="row" class="px-5 py-2 text-left font-normal text-ink">${r.label}</th><td class="px-3 py-2 text-right tabular-nums">${r.calls}</td>
                <td class="px-3 py-2 text-right tabular-nums">${r.connected}</td><td class="px-3 py-2 text-right tabular-nums">${r.unanswered}</td><td class="px-5 py-2 text-right tabular-nums">${r.people}</td></tr>`)}</tbody>
            </table></div>`
          : html`<p class="px-5 py-6 text-sm text-ink-muted">No calls in this period.</p>`}
      </section>
    </div>`;
}

function peopleList(title, items, { empty, extra }) {
  return html`
    <section class="card" aria-label="${title}">
      <div class="card-header"><h3 class="card-title">${title}</h3><span class="text-xs text-ink-subtle">${items.length ? pluralize(items.length, 'person', 'people') : ''}</span></div>
      ${items.length
        ? html`<ul class="divide-y divide-line">${items.slice(0, 10).map((it) => html`<li class="flex items-center gap-3 px-5 py-2.5">
            ${avatar(it.contact.full_name, 'sm')}
            <button type="button" class="min-w-0 flex-1 truncate text-left text-sm font-medium text-ink hover:underline" data-action="view-contact" data-id="${it.contact.id}">${it.contact.full_name}</button>
            <span class="shrink-0 text-xs text-ink-muted">${extra(it)}</span></li>`)}</ul>
          ${items.length > 10 ? html`<p class="px-5 py-2 text-xs text-ink-subtle">+${items.length - 10} more</p>` : ''}`
        : html`<p class="px-5 py-6 text-sm text-ink-muted">${empty}</p>`}
    </section>`;
}

function renderReports() {
  const panel = qs('[data-panel-reports]', main);
  const isMonth = state.rtype === 'month';
  const report = isMonth ? monthlyReport(model.calls, model.contacts, state.rmonth) : yearlyReport(model.calls, model.contacts, state.ryear);
  const label = isMonth ? monthName(state.rmonth) : state.ryear;
  const atLatest = isMonth ? state.rmonth >= model.today.slice(0, 7) : state.ryear >= model.today.slice(0, 4);
  const years = reportYears(model.calls, model.today);
  const atEarliest = isMonth ? state.rmonth <= `${years.at(-1)}-01` : state.ryear <= years.at(-1);
  const buckets = report.buckets.map((b) => ({ ...b, tooltipTitle: isMonth ? formatDate(b.key, 'short-weekday') : monthName(b.key) }));
  const today = model.today;

  render(panel, html`
    <div class="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div class="flex rounded-lg bg-surface-2 p-1" role="group" aria-label="Report type">
        ${[['month', 'Monthly'], ['year', 'Yearly']].map(([v, l]) => html`<button type="button" class="rounded-md px-3 py-1.5 text-sm font-medium transition ${state.rtype === v ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'}" aria-pressed="${String(state.rtype === v)}" data-rtype="${v}">${l}</button>`)}
      </div>
      <div class="flex items-center gap-1">
        <button type="button" class="btn btn-secondary btn-sm btn-icon" data-period="-1" aria-label="Previous ${isMonth ? 'month' : 'year'}" ${atEarliest ? 'disabled' : ''}>${icon('chevron-left', 'size-4')}</button>
        <h2 class="min-w-40 text-center text-base font-semibold text-ink" data-report-period>${label}</h2>
        <button type="button" class="btn btn-secondary btn-sm btn-icon" data-period="1" aria-label="Next ${isMonth ? 'month' : 'year'}" ${atLatest ? 'disabled' : ''}>${icon('chevron-right', 'size-4')}</button>
      </div>
    </div>

    ${summaryTiles(report.summary, { coverage: report.coverage })}

    <section class="card mt-4 p-5" aria-label="Chart">
      ${stackedColumns({
        title: isMonth ? 'Calls per day' : 'Calls per month',
        buckets,
        series: SERIES,
        labelEvery: isMonth ? (i, n) => i === 0 || (i + 1) % 5 === 0 || i === n - 1 : () => true,
        onSelectAttr: 'data-chart-bucket',
        emptyText: `No calls recorded in ${label}.`,
      })}
      <p class="mt-2 text-xs text-ink-subtle">Select a ${isMonth ? 'day' : 'month'} to see its calls. ${isMonth ? `Connection rate this month: ${report.summary.connectionRate}%.` : `Connection rate this year: ${report.summary.connectionRate}%.`}</p>
    </section>

    <div class="mt-4">${breakdown(report)}</div>

    <div class="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
      ${peopleList(isMonth ? 'Most conversations this month' : 'Most conversations this year', report.topContacts, {
        empty: 'No connected calls in this period.',
        extra: (t) => pluralize(t.connected, 'conversation'),
      })}
      ${peopleList(isMonth ? 'Not reached this month' : 'Not reached this year', report.notReached.map((c) => ({ contact: c })), {
        empty: isMonth ? 'Everyone was reached this month.' : 'Everyone was reached this year.',
        extra: (it) => (it.contact.last_call_date ? `Last call ${formatDate(it.contact.last_call_date)}` : 'Never called'),
      })}
    </div>
    <p class="mt-4 text-xs text-ink-subtle">"People reached" counts contacts you had at least one connected conversation with${isMonth && report.to >= today ? ' so far this month' : ''}. Unanswered = no answer, busy or call back required.</p>
  `);
}

// ---- Render cycle ---------------------------------------------------------------------------------

function renderTabs() {
  for (const b of main.querySelectorAll('[data-tab]')) {
    const on_ = b.dataset.tab === state.tab;
    b.setAttribute('aria-selected', String(on_));
    b.tabIndex = on_ ? 0 : -1;
    b.className = `flex items-center rounded-md px-3 py-1.5 text-sm font-medium transition ${on_ ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'}`;
  }
  qs('[data-panel-calls]', main).hidden = state.tab !== 'calls';
  qs('[data-panel-reports]', main).hidden = state.tab !== 'reports';
}

function renderAll() {
  const s = summarize(model.calls);
  qs('[data-subtitle]', main).textContent = model.calls.length
    ? `${pluralize(s.total, 'call')} recorded · ${formatNumber(s.connected)} connected · ${formatNumber(s.unanswered)} unanswered attempts`
    : 'Every call you record is kept here.';
  renderTabs();
  if (state.tab === 'calls') renderCalls();
  else renderReports();
  const dueOrOverdue = model.contacts.filter((c) => ['overdue', 'due_today'].includes(getCallStatus(c.next_call_date, model.today, model.settings.upcoming_window_days).status)).length;
  shell.setNavBadge('dashboard', dueOrOverdue);
}

// Ordered refresh; a failure shows a banner with "Try again" (ui/page-refresh.js).
const refresh = createRefresher({
  main,
  load,
  apply: (next) => {
    model = next;
    if (!state.rmonth) state.rmonth = model.today.slice(0, 7);
    if (!state.ryear) state.ryear = model.today.slice(0, 4);
    renderAll();
  },
});

await refresh();
data.subscribe((e) => refresh({ ifChanged: e.external })); // fix T1: a live echo with the same data does not redraw

// ---- Interactions ----------------------------------------------------------------------------------

function setTab(tab) {
  state.tab = tab;
  syncUrl();
  renderAll();
}

on(main, 'click', '[data-tab]', (_e, b) => setTab(b.dataset.tab));
on(main, 'keydown', '[data-tab]', (e, b) => {
  if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  e.preventDefault();
  setTab(b.dataset.tab === 'calls' ? 'reports' : 'calls');
  qs(`[data-tab="${state.tab}"]`, main).focus();
});

on(main, 'click', '[data-action]', async (e, el) => {
  const id = el.dataset.id;
  const contact = id ? model.contacts.find((c) => c.id === id) : null;
  try {
    switch (el.dataset.action) {
      case 'record':
        openRecordCallPicker({ contacts: model.contacts, onPick: (c) => actions.callDone(c) });
        break;
      case 'call-details':
        await openCallDetails({ ...ctx(), callId: id, actions });
        break;
      case 'view-contact': await actions.view(contact); break;
      case 'call-done': actions.callDone(contact); break;
      case 'clear-contact':
        state.contact = '';
        applyFilters();
        break;
      case 'open-filters':
        openFilterDialog({
          description: 'Show only the calls that match.',
          fields: filterFields(),
          values: state,
          onApply: (values) => {
            Object.assign(state, values);
            applyFilters();
            qs('[data-action="open-filters"]', main)?.focus();
          },
        });
        break;
      case 'clear-filters':
        Object.assign(state, { range: 'all', from: '', to: '', outcome: '', category: '', contact: '', q: '' });
        applyFilters();
        break;
      default: break;
    }
  } catch (err) {
    toast(err.message, { type: 'error' });
  }
});

// A custom range entered the wrong way round (From after To) is turned round, so the
// inputs, the chip and the results all show the same range.
function orderRange() {
  if (state.from && state.to && state.from > state.to) [state.from, state.to] = [state.to, state.from];
}

function applyFilters() {
  orderRange();
  for (const k of ['from', 'to']) {
    const input = qs(`input[data-filter="${k}"]`, main);
    if (input && input.value !== state[k]) input.value = state[k];
  }
  state.page = 1;
  syncUrl();
  renderCalls();
}

on(main, 'change', 'select[data-filter], input[type="date"][data-filter]', (_e, el) => {
  state[el.dataset.filter] = el.value;
  if (el.dataset.filter === 'range' && el.value === 'custom' && !state.from && !state.to) {
    state.from = `${model.today.slice(0, 7)}-01`;
    state.to = model.today;
  }
  applyFilters();
});
const applySearch = debounce(applyFilters, 150);
on(main, 'input', '[data-filter="q"]', (_e, el) => {
  state.q = el.value;
  applySearch();
});
// × on a chip removes that one filter; focus moves to the next chip (or the Filters button).
on(main, 'click', '[data-remove-filter]', (_e, b) => {
  const key = b.dataset.removeFilter;
  if (key === 'range') Object.assign(state, { range: 'all', from: '', to: '' });
  else state[key] = '';
  applyFilters();
  (qs('[data-remove-filter]', main) || qs('[data-action="open-filters"]', main))?.focus();
});
on(main, 'click', '[data-outcome-chip]', (_e, b) => {
  state.outcome = b.dataset.outcomeChip;
  applyFilters();
});

bindPagination(main, {
  onPage: (n) => {
    state.page = n;
    renderCalls();
    qs('[data-call-list]', main)?.scrollIntoView({ block: 'start' });
  },
  onSize: (size) => {
    state.pageSize = size;
    state.page = 1;
    setPref('history.pageSize', size);
    renderCalls();
    qs('[data-page-size]', main)?.focus();
  },
});

// Reports
on(main, 'click', '[data-rtype]', (_e, b) => {
  state.rtype = b.dataset.rtype;
  syncUrl();
  renderReports();
});
on(main, 'click', '[data-period]', (_e, b) => {
  const step = Number(b.dataset.period);
  if (state.rtype === 'month') state.rmonth = addMonths(`${state.rmonth}-01`, step).slice(0, 7);
  else state.ryear = String(Number(state.ryear) + step);
  syncUrl();
  renderReports();
  qs(`[data-period="${step}"]`, main)?.focus();
});
on(main, 'click', '[data-chart-bucket]', (_e, b) => {
  const key = b.dataset.chartBucket;
  const day = key.length === 10;
  Object.assign(state, { tab: 'calls', page: 1, range: 'custom', from: day ? key : `${key}-01`, to: day ? key : monthEnd(`${key}-01`), outcome: '', category: '', contact: '', q: '' });
  syncUrl();
  renderAll();
  window.scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
});

