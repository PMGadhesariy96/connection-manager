// Contacts page - Step 1F.
// Table and card views, advanced search/filters/sorting, groups, duplicate
// detection, bulk selection and bulk actions. All data access goes through
// the data service; the page re-renders on every data change.

import { initLayout } from '../core/layout.js';
import { startApp } from '../core/app.js';
import { getPref, setPref } from '../core/preferences.js';
import { html, render, on, onRowClick, qs, qsa, uniqueId } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { avatar, badge, emptyState, paginate, pagination, bindPagination, PAGE_SIZES } from '../ui/components.js';
import { toast } from '../ui/toast.js';
import { filterButton, openFilterDialog, filterChips } from '../ui/filter-panel.js';
import { openModal } from '../ui/modal.js';
import { getFormValues, showFieldErrors } from '../ui/forms.js';
import { PRIORITIES, labelOf, categoryOptions } from '../domain/constants.js';
import { FREQUENCY_PRESETS, presetToFrequency } from '../domain/scheduler.js';
import { buildContactRows, filterContactRows, sortContactRows, quickCounts, groupCounts, LAST_CONTACTED, SORTS } from '../domain/contacts-query.js';
import { debounce, formatDate, pluralize, formatNumber } from '../core/utilities.js';
import { statusBadge, priorityBadge, categoryLabel, contactFrequencyLabel, dateOrDash, callControl, phoneNumbers } from '../features/display.js';
import { openContactForm } from '../features/contact-form.js';
import { createContactActions, contactMenuItems, MENU_ACTION, confirmDeleteContacts, undoToast } from '../features/contact-actions.js';
import { createRefresher } from '../ui/page-refresh.js';

const { user, data } = await startApp();
const main = document.getElementById('main');

// ---- State ---------------------------------------------------------------------------

const params = new URLSearchParams(location.search);
const FILTER_KEYS = ['q', 'quick', 'category', 'priority', 'group', 'freq', 'last'];
const state = {
  ...Object.fromEntries(FILTER_KEYS.map((k) => [k, params.get(k) || ''])),
  sort: SORTS.some((s) => s.value === params.get('sort')) ? params.get('sort') : 'name',
  view: getPref('contacts.view', null) || (window.innerWidth >= 1024 ? 'table' : 'cards'),
  page: Math.max(1, Number.parseInt(params.get('page'), 10) || 1),
  pageSize: PAGE_SIZES.includes(getPref('contacts.pageSize', null)) ? getPref('contacts.pageSize') : PAGE_SIZES[0],
};
if (state.quick === 'all') state.quick = '';
const selected = new Set();

// The table needs ~920px. Below the lg breakpoint (phones, tablets) every row
// is shown as its own card, whatever view was chosen on a bigger screen.
const wideScreen = window.matchMedia('(min-width: 1024px)');
const activeView = () => (wideScreen.matches ? state.view : 'cards');

function syncUrl() {
  const p = new URLSearchParams();
  for (const k of FILTER_KEYS) if (state[k]) p.set(k, state[k]);
  if (state.sort !== 'name') p.set('sort', state.sort);
  if (state.page > 1) p.set('page', state.page);
  history.replaceState(null, '', `${location.pathname}${p.toString() ? `?${p}` : ''}`);
}

let model = null; // { contacts, rows, settings, today }

async function load() {
  const [contacts, settings, today] = await Promise.all([data.contacts.list(), data.settings.get(), data.settings.today()]);
  const rows = buildContactRows(contacts, { today, upcomingWindowDays: settings.upcoming_window_days });
  return { contacts, rows, settings, today };
}

// ---- Frame -----------------------------------------------------------------------------

const searchId = uniqueId('search');
render(main, html`
  <div class="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
    <div class="min-w-0">
      <h1 class="text-2xl font-semibold tracking-tight text-ink sm:text-[28px]">Contacts</h1>
      <p class="mt-1 text-sm text-ink-muted" data-subtitle></p>
    </div>
    <div class="flex shrink-0 items-center gap-2">
      <div class="hidden rounded-lg bg-surface-2 p-1 lg:flex" role="group" aria-label="View" data-view-toggle>
        <button type="button" class="rounded-md px-2.5 py-1.5 text-sm font-medium" data-view="table" aria-label="Table view">${icon('list-checks', 'size-4')}<span class="sr-only sm:not-sr-only sm:ml-1.5">Table</span></button>
        <button type="button" class="rounded-md px-2.5 py-1.5 text-sm font-medium" data-view="cards" aria-label="Card view">${icon('layout-dashboard', 'size-4')}<span class="sr-only sm:not-sr-only sm:ml-1.5">Cards</span></button>
      </div>
      <button type="button" class="btn btn-primary" data-action="add">${icon('user-plus', 'size-4')} Add contact</button>
    </div>
  </div>

  <section class="card p-4 sm:p-5" aria-label="Search and filters">
    <div class="flex flex-col gap-2 sm:flex-row">
      <div class="relative flex-1">
        <label for="${searchId}" class="sr-only">Search contacts</label>
        <span class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-subtle">${icon('search', 'size-4')}</span>
        <input id="${searchId}" class="input pl-9" type="search" placeholder="Search name, phone, email, group or notes…" data-filter="q" value="${state.q}" autocomplete="off" />
      </div>
      <div class="flex gap-2">
        <select class="select min-w-0 flex-1 sm:w-60 sm:flex-none" aria-label="Sort contacts" data-filter="sort">
          ${SORTS.map((s) => html`<option value="${s.value}">Sort: ${s.label}</option>`)}
        </select>
        <span class="contents" data-filter-button></span>
      </div>
    </div>
    <div class="-mx-1 mt-3 flex gap-1.5 overflow-x-auto px-1 pb-1 sm:flex-wrap sm:overflow-visible" role="group" aria-label="Quick filters" data-quick></div>
    <div class="mt-3 hidden" data-filter-chips></div>
  </section>

  <!-- Bulk bar: above the tab bar on phones/tablets, pinned under the header on desktop. -->
  <div class="fixed inset-x-3 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-30 hidden lg:sticky lg:inset-x-auto lg:top-16 lg:bottom-auto lg:z-20 lg:mt-4" data-bulk-bar></div>

  <div class="mt-4 flex flex-wrap items-center justify-between gap-3 px-1 text-sm text-ink-muted scroll-mt-24" data-results-meta></div>
  <div class="mt-2" data-results></div>
  <p class="sr-only" role="status" data-results-status></p>
`);

const shell = initLayout({ user });
const actions = createContactActions(() => ({ data, settings: model.settings, today: model.today }));

// ---- Rendering -----------------------------------------------------------------------------

const QUICK_LABELS = () => ({
  all: 'All',
  overdue: 'Overdue',
  due_today: 'Due today',
  upcoming: model.settings.upcoming_window_days === 1 ? 'Due tomorrow' : 'Upcoming',
  never: 'Never called',
  duplicates: 'Possible duplicates',
});

function currentRows() {
  return sortContactRows(filterContactRows(model.rows, state), state.sort);
}

const filtersActive = () => FILTER_KEYS.some((k) => state[k]);

function renderSubtitle() {
  const n = model.contacts.length;
  qs('[data-subtitle]', main).textContent = n ? `${pluralize(n, 'person', 'people')} you keep in touch with.` : 'Everyone you want to stay in touch with.';
}

function renderViewToggle() {
  for (const b of qsa('[data-view]', main)) {
    const on_ = b.dataset.view === state.view;
    b.setAttribute('aria-pressed', String(on_));
    b.className = `flex items-center rounded-md px-2.5 py-1.5 text-sm font-medium transition ${on_ ? 'bg-surface text-ink shadow-xs' : 'text-ink-muted hover:text-ink'}`;
  }
}

function renderFilters() {
  const counts = quickCounts(model.rows);
  const labels = QUICK_LABELS();
  render(qs('[data-quick]', main), Object.keys(labels)
    .filter((k) => k !== 'duplicates' || counts.duplicates > 0 || state.quick === 'duplicates')
    .map((k) => {
      const active = (state.quick || 'all') === k;
      const warn = k === 'duplicates';
      return html`<button type="button" class="inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium transition
        ${active ? 'border-brand bg-brand text-white' : warn ? 'border-warning/40 bg-warning-soft text-warning-fg hover:border-warning' : 'border-line bg-surface text-ink-muted hover:border-line-strong hover:text-ink'}"
        aria-pressed="${String(active)}" data-quick-filter="${k}">
        ${warn ? icon('copy', 'size-3.5') : ''}${labels[k]}<span class="rounded-full px-1.5 text-xs tabular-nums ${active ? 'bg-black/25' : 'bg-surface-3'}" data-quick-count="${k}">${counts[k]}</span>
      </button>`;
    }));

  render(qs('[data-filter-button]', main), filterButton(DIALOG_KEYS.filter((k) => state[k]).length));
  qs('[data-filter="sort"]', main).value = state.sort;

  const chips = [];
  const label = {
    q: (v) => `“${v}”`, quick: (v) => labels[v], category: (v) => labelOf(categoryOptions(), v), priority: (v) => `${labelOf(PRIORITIES, v)} priority`,
    group: (v) => `Group: ${v}`, freq: (v) => (v === 'custom' ? 'Custom frequency' : FREQUENCY_PRESETS.find((p) => p.key === v)?.label),
    last: (v) => `Last call: ${LAST_CONTACTED.find((l) => l.value === v)?.label.toLowerCase()}`,
  };
  for (const k of FILTER_KEYS) if (state[k]) chips.push({ key: k, value: state[k], label: label[k](state[k]) });
  const box = qs('[data-filter-chips]', main);
  box.classList.toggle('hidden', !chips.length);
  render(box, filterChips(chips));
}

// The dropdown filters that live in the "Filters" dialog.
const DIALOG_KEYS = ['category', 'priority', 'group', 'freq', 'last'];
function filterFields() {
  return [
    { key: 'category', label: 'Category', options: categoryOptions() },
    { key: 'priority', label: 'Priority', options: PRIORITIES },
    { key: 'group', label: 'Group', options: groupCounts(model.contacts).map((g) => ({ value: g.name, label: `${g.name} (${g.count})` })) },
    { key: 'freq', label: 'Frequency', options: [...FREQUENCY_PRESETS.map((p) => ({ value: p.key, label: p.label })), { value: 'custom', label: 'Custom' }] },
    { key: 'last', label: 'Last call', options: LAST_CONTACTED },
  ];
}

function renderBulkBar() {
  const bar = qs('[data-bulk-bar]', main);
  main.classList.toggle('max-lg:pb-44', selected.size > 0); // keep the last row clear of the floating bar on phones
  if (!selected.size) {
    bar.classList.add('hidden');
    render(bar, '');
    return;
  }
  bar.classList.remove('hidden');
  const menu = (key, label, ic, items) => html`
    <div data-dropdown data-bulk-menu="${key}" data-dropdown-align="left">
      <button type="button" class="btn btn-secondary btn-sm" data-dropdown-trigger aria-haspopup="menu" aria-expanded="false">${icon(ic, 'size-4')} ${label} ${icon('chevron-down', 'size-3.5')}</button>
      <div data-dropdown-menu role="menu" class="menu" hidden>${items}</div>
    </div>`;
  const item = (value, text) => html`<button type="button" role="menuitem" class="menu-item" data-value="${value}">${text}</button>`;
  // No backdrop-filter here: it would make this scrolling bar the containing
  // block of the fixed-position menus and clip them on phones.
  render(bar, html`
    <div class="flex items-center gap-2 overflow-x-auto rounded-xl border border-brand/30 bg-brand-soft px-3 py-2.5 shadow-pop scrollbar-thin sm:px-4 lg:flex-wrap lg:overflow-visible [&>*]:shrink-0" role="region" aria-label="Bulk actions">
      <p class="mr-1 text-sm font-semibold text-brand-fg" data-selected-count>${selected.size} selected</p>
      <button type="button" class="btn btn-ghost btn-sm" data-action="clear-selection">Clear</button>
      <span class="hidden h-5 w-px bg-brand/20 sm:block"></span>
      ${menu('category', 'Category', 'tag', categoryOptions().map((c) => item(c.value, c.label)))}
      ${menu('priority', 'Priority', 'flag', PRIORITIES.map((p) => item(p.value, p.label)))}
      ${menu('frequency', 'Frequency', 'repeat', FREQUENCY_PRESETS.map((p) => item(p.key, p.label)))}
      ${menu('group', 'Group', 'layers', html`${item('add', 'Add to group…')}${item('remove', 'Remove from group…')}`)}
      <button type="button" class="btn btn-danger btn-sm sm:ml-auto" data-action="bulk-delete">${icon('trash-2', 'size-4')} Delete</button>
    </div>`);
}

const groupChips = (groups) => {
  if (!groups?.length) return html`<span class="text-ink-subtle">-</span>`;
  const shown = groups.slice(0, 2);
  return html`<span class="flex flex-wrap gap-1">${shown.map((g) => badge(g, 'neutral'))}${groups.length > 2 ? badge(`+${groups.length - 2}`, 'neutral') : ''}</span>`;
};

const dupBadge = (r) => (r.duplicateReasons.length
  ? html`<span title="Possible duplicate: ${r.duplicateReasons.join(', ')}" data-duplicate-badge>${badge('Possible duplicate', 'warning', { iconName: 'copy' })}</span>` : '');

const checkbox = (c) => html`<input type="checkbox" class="checkbox" data-select="${c.id}" ${selected.has(c.id) ? 'checked' : ''} aria-label="Select ${c.full_name}" />`;

const rowMenu = (c, align = 'right') => html`
  <div data-dropdown data-contact-id="${c.id}" data-dropdown-align="${align}">
    <button type="button" class="btn btn-ghost btn-sm btn-icon" data-dropdown-trigger aria-haspopup="menu" aria-expanded="false" aria-label="Actions for ${c.full_name}">${icon('ellipsis-vertical', 'size-4')}</button>
    <div data-dropdown-menu role="menu" class="menu" hidden>${contactMenuItems(icon)}</div>
  </div>`;

const sinceText = (r) => (r.daysSinceLast === null ? 'Never called' : r.daysSinceLast === 0 ? 'Today' : `${formatNumber(r.daysSinceLast)} days ago`);

const SORT_COLUMNS = { name: ['name', 'name_desc'], priority: ['priority'], last: ['last'], next: ['next'] };
function sortHeader(col, label) {
  const active = SORT_COLUMNS[col].includes(state.sort);
  const ariaSort = !active ? 'none' : state.sort === 'name_desc' ? 'descending' : 'ascending';
  return html`<th scope="col" class="px-3 py-2.5 text-left font-medium" aria-sort="${ariaSort}">
    <button type="button" class="inline-flex items-center gap-1 rounded hover:text-ink ${active ? 'text-ink' : ''}" data-sort-col="${col}">
      ${label} ${icon(active ? (state.sort === 'name_desc' ? 'chevron-up' : 'chevron-down') : 'arrow-up-down', 'size-3.5')}
    </button>
  </th>`;
}

function tableView(rows, matching) {
  const allChecked = matching.length > 0 && matching.every((r) => selected.has(r.contact.id));
  return html`
    <div class="card overflow-hidden">
      <div class="relative overflow-x-auto scrollbar-thin" data-table-scroll>
        <table class="w-full min-w-[920px] text-sm" data-table>
          <thead class="border-b border-line bg-surface-2/60 text-xs text-ink-subtle">
            <tr>
              <th scope="col" class="w-12 py-2.5 pr-1 pl-4 text-left"><input type="checkbox" class="checkbox" data-select-all aria-label="Select all ${matching.length} matching contacts" ${allChecked ? 'checked' : ''} /></th>
              ${sortHeader('name', 'Name')}
              <th scope="col" class="px-3 py-2.5 text-left font-medium">Phone</th>
              ${sortHeader('priority', 'Priority')}
              <th scope="col" class="px-3 py-2.5 text-left font-medium">Frequency</th>
              ${sortHeader('last', 'Last call')}
              ${sortHeader('next', 'Next call')}
              <th scope="col" class="px-3 py-2.5 text-left font-medium">Groups</th>
              <th scope="col" class="w-24 px-3 py-2.5"><span class="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody class="divide-y divide-line">
            ${rows.map((r) => {
              const c = r.contact;
              return html`<tr class="row-clickable align-middle transition-colors ${selected.has(c.id) ? 'bg-brand-soft/50' : 'hover:bg-surface-2/50'}" data-contact-row="${c.id}" data-name="${c.full_name}">
                <td class="py-3 pr-1 pl-4" data-row-ignore>${checkbox(c)}</td>
                <td class="px-3 py-3">
                  <div class="flex min-w-0 items-center gap-3">
                    ${avatar(c.full_name, 'sm')}
                    <div class="min-w-0">
                      <button type="button" class="block max-w-52 truncate text-left font-medium text-ink hover:text-brand-fg hover:underline" data-action="view" data-id="${c.id}">${c.full_name}</button>
                      <div class="text-xs text-ink-subtle"><span data-category="${c.category}">${categoryLabel(c.category)}</span></div>
                      ${r.duplicateReasons.length ? html`<div class="mt-1">${dupBadge(r)}</div>` : ''}
                    </div>
                  </div>
                </td>
                <td class="px-3 py-3 whitespace-nowrap">${phoneNumbers(c, { className: 'text-ink tabular-nums' })}</td>
                <td class="px-3 py-3" data-priority="${c.priority}">${priorityBadge(c.priority)}</td>
                <td class="px-3 py-3 whitespace-nowrap text-ink-muted" data-frequency>${contactFrequencyLabel(c)}</td>
                <td class="px-3 py-3 whitespace-nowrap"><span class="text-ink" data-last="${c.last_call_date ?? ''}">${dateOrDash(c.last_call_date)}</span><span class="block text-xs text-ink-subtle">${sinceText(r)}</span></td>
                <td class="px-3 py-3 whitespace-nowrap"><span class="text-ink" data-next="${c.next_call_date ?? ''}">${dateOrDash(c.next_call_date)}</span><span class="mt-0.5 block">${statusBadge(r.status, r.daysUntil)}</span></td>
                <td class="px-3 py-3" data-groups="${(c.groups || []).join('|')}">${groupChips(c.groups)}</td>
                <td class="px-3 py-3"><div class="flex items-center justify-end gap-1">
                  ${callControl(c, { className: 'btn btn-ghost btn-sm btn-icon', content: icon('phone', 'size-4') })}
                  ${rowMenu(c)}
                </div></td>
              </tr>`;
            })}
          </tbody>
        </table>
      </div>
    </div>`;
}

function cardsView(rows) {
  return html`
    <ul class="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3" data-cards>
      ${rows.map((r) => {
        const c = r.contact;
        return html`<li class="row-clickable card flex min-w-0 flex-col p-4 transition ${selected.has(c.id) ? 'ring-2 ring-brand' : 'hover:border-line-strong'}" data-contact-row="${c.id}" data-name="${c.full_name}">
          <div class="flex items-start gap-3">
            <div class="pt-2.5" data-row-ignore>${checkbox(c)}</div>
            ${avatar(c.full_name)}
            <div class="min-w-0 flex-1">
              <button type="button" class="block max-w-full truncate text-left font-semibold text-ink hover:text-brand-fg hover:underline" data-action="view" data-id="${c.id}">${c.full_name}</button>
              <p class="truncate text-xs text-ink-muted">${categoryLabel(c.category)}${c.email ? ` · ${c.email}` : ''}</p>
            </div>
            ${rowMenu(c)}
          </div>
          <div class="mt-3 flex flex-wrap items-center gap-1.5">${priorityBadge(c.priority)}${statusBadge(r.status, r.daysUntil)}${dupBadge(r)}</div>
          <dl class="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
            <div class="col-span-2"><dt class="sr-only">Phone</dt><dd>${phoneNumbers(c)}</dd></div>
            <div><dt class="text-xs text-ink-subtle">Next call</dt><dd class="text-ink" data-next="${c.next_call_date ?? ''}">${dateOrDash(c.next_call_date)}</dd></div>
            <div><dt class="text-xs text-ink-subtle">Last call</dt><dd class="text-ink" data-last="${c.last_call_date ?? ''}">${c.last_call_date ? formatDate(c.last_call_date) : 'Never'}</dd></div>
            <div class="col-span-2"><dt class="text-xs text-ink-subtle">Frequency</dt><dd class="text-ink-muted" data-frequency>${contactFrequencyLabel(c)}</dd></div>
          </dl>
          ${c.groups?.length ? html`<div class="mt-3" data-groups="${c.groups.join('|')}">${groupChips(c.groups)}</div>` : ''}
          ${c.notes ? html`<p class="mt-3 line-clamp-2 text-sm text-ink-muted" data-notes>${c.notes}</p>` : ''}
          <div class="mt-auto flex items-center gap-2 border-t border-line pt-3 [&:not(:first-child)]:mt-4">
            ${callControl(c, { className: 'btn btn-secondary btn-sm', content: html`${icon('phone', 'size-4')} Call` })}
            <button type="button" class="btn btn-success btn-sm" data-action="call-done" data-id="${c.id}">${icon('check', 'size-4')} Call done</button>
          </div>
        </li>`;
      })}
    </ul>`;
}

function renderResults() {
  const rows = currentRows();
  // Keep only selections that are still visible with the current filters.
  const visible = new Set(rows.map((r) => r.contact.id));
  for (const id of selected) if (!visible.has(id)) selected.delete(id);

  const pg = paginate(rows, state.page, state.pageSize);
  if (pg.page !== state.page) {
    state.page = pg.page; // e.g. the last page emptied after a delete
    syncUrl();
  }
  const shown = pg.rows;
  const total = model.contacts.length;
  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.contact.id));
  render(qs('[data-results-meta]', main), total ? html`
    <label class="flex items-center gap-2 ${activeView() === 'table' ? 'sr-only' : ''}">
      <input type="checkbox" class="checkbox" data-select-all ${allSelected ? 'checked' : ''} ${rows.length ? '' : 'disabled'} aria-label="Select all ${rows.length} matching contacts" />
      Select all ${rows.length}
    </label>` : '');

  const box = qs('[data-results]', main);
  if (!total) {
    render(box, html`<div class="card">${emptyState({
      iconName: 'users', title: 'No contacts yet',
      // Sample data is offered only where the mode has it (Demo Mode).
      message: data.capabilities.sampleData
        ? 'Add the people you want to stay in touch with. You can also restore a backup or load sample data from Settings.'
        : 'Add the people you want to stay in touch with. You can also import a backup or a CSV file from Settings.',
      action: html`<div class="flex flex-wrap justify-center gap-2"><button type="button" class="btn btn-primary" data-action="add">${icon('user-plus', 'size-4')} Add contact</button><a href="settings.html" class="btn btn-secondary" data-empty-settings>${icon('database', 'size-4')} ${data.capabilities.sampleData ? 'Demo data settings' : 'Import data'}</a></div>`,
    })}</div>`);
  } else if (!rows.length) {
    render(box, html`<div class="card">${emptyState({
      iconName: 'search', title: 'No contacts match', message: 'Try a different search, or clear the filters.',
      action: html`<button type="button" class="btn btn-secondary" data-action="clear-filters">Clear filters</button>`,
    })}</div>`);
  } else {
    render(box, html`
      ${activeView() === 'table' ? tableView(shown, rows) : cardsView(shown)}
      ${pagination(pg, { label: 'Contacts pages', className: 'mt-4 px-1' })}`);
  }
  // Indeterminate state when some (not all) are selected.
  for (const cb of qsa('[data-select-all]', main)) cb.indeterminate = selected.size > 0 && !allSelected;
  renderBulkBar();
  announceCount(total ? `${pluralize(rows.length, 'contact')} shown` : 'No contacts yet');
}

// Screen readers hear only the number of results (after a short pause in typing),
// not the whole list again after each change.
let countTimer = 0;
function announceCount(text) {
  clearTimeout(countTimer);
  countTimer = setTimeout(() => {
    const el = qs('[data-results-status]', main);
    if (el && el.textContent !== text) el.textContent = text;
  }, 700);
}

function renderAll() {
  renderSubtitle();
  renderViewToggle();
  renderFilters();
  renderResults();
  shell.setNavBadge('dashboard', model.rows.filter((r) => r.status === 'overdue' || r.status === 'due_today').length);
}

// Ordered refresh; a failure shows a banner with "Try again" (ui/page-refresh.js).
const refresh = createRefresher({
  main,
  load,
  apply: (next) => {
    model = next;
    // Drop selections for contacts that no longer exist.
    for (const id of selected) if (!model.contacts.some((c) => c.id === id)) selected.delete(id);
    renderAll();
  },
});

await refresh();
data.subscribe((e) => refresh({ ifChanged: e.external })); // fix T1: a live echo with the same data does not redraw

// ---- Interactions --------------------------------------------------------------------------

const findContact = (id) => model.contacts.find((c) => c.id === id);

// Clicking a contact row or card (outside its controls) opens the contact's details.
onRowClick(main, '[data-contact-row]', (row) => {
  const c = findContact(row.dataset.contactRow);
  if (c) actions.view(c).catch((err) => toast(err.message, { type: 'error' }));
});
const selectedContacts = () => model.contacts.filter((c) => selected.has(c.id));

function applyFilters() {
  state.page = 1;
  syncUrl();
  renderFilters();
  renderResults();
}

on(main, 'click', '[data-action]', async (e, el) => {
  const id = el.dataset.id;
  try {
    switch (el.dataset.action) {
      case 'add': openContactForm({ data, settings: model.settings, today: model.today }); break;
      case 'open-filters':
        openFilterDialog({
          description: 'Show only the contacts that match.',
          fields: filterFields(),
          values: state,
          onApply: (values) => {
            Object.assign(state, values);
            applyFilters();
            qs('[data-action="open-filters"]', main)?.focus();
          },
        });
        break;
      case 'view': await actions.view(findContact(id)); break;
      case 'call-done': actions.callDone(findContact(id)); break;
      case 'clear-filters':
        for (const k of FILTER_KEYS) state[k] = '';
        qs('[data-filter="q"]', main).value = '';
        applyFilters();
        break;
      case 'clear-selection':
        selected.clear();
        renderResults();
        break;
      case 'bulk-delete':
        if (await confirmDeleteContacts(data, selectedContacts())) selected.clear();
        break;
      default: break;
    }
  } catch (err) {
    toast(err.message, { type: 'error' });
  }
});

// Row / card menus and bulk menus.
main.addEventListener('dropdown:select', async (e) => {
  const bulk = e.target.closest('[data-bulk-menu]')?.dataset.bulkMenu;
  if (bulk) return bulkAction(bulk, e.detail.value);
  const c = findContact(e.target.closest('[data-contact-id]')?.dataset.contactId);
  if (c) actions[MENU_ACTION[e.detail.value]]?.(c);
});

async function runBulk(changes, message) {
  try {
    const n = selected.size;
    const { undoId } = await data.contacts.bulkUpdate([...selected], changes);
    undoToast(data, `${message} for ${pluralize(n, 'contact')}.`, undoId);
  } catch (err) {
    toast(err.message, { type: 'error' });
  }
}

function bulkAction(kind, value) {
  if (kind === 'category') return runBulk({ category: value }, `Category set to ${labelOf(categoryOptions(), value)}`);
  if (kind === 'priority') return runBulk({ priority: value }, `Priority set to ${labelOf(PRIORITIES, value)}`);
  if (kind === 'frequency') {
    const f = presetToFrequency(value);
    return runBulk({ call_frequency_value: f.value, call_frequency_unit: f.unit }, `Frequency set to ${FREQUENCY_PRESETS.find((p) => p.key === value).label.toLowerCase()}`);
  }
  if (kind === 'group') return openGroupDialog(value);
  return null;
}

function openGroupDialog(mode) {
  const adding = mode === 'add';
  const inputId = uniqueId('grp');
  const listId = uniqueId('grp-list');
  const existing = groupCounts(adding ? model.contacts : selectedContacts());
  if (!adding && !existing.length) {
    toast('None of the selected contacts are in a group.', { type: 'info' });
    return;
  }
  openModal({
    title: adding ? 'Add to group' : 'Remove from group',
    description: `${pluralize(selected.size, 'selected contact')}`,
    size: 'sm',
    asForm: true,
    body: adding
      ? html`<div data-field><label class="label" for="${inputId}">Group name</label>
          <input class="input" id="${inputId}" name="group" list="${listId}" maxlength="30" autocomplete="off" placeholder="e.g. College friends" />
          <datalist id="${listId}">${existing.map((g) => html`<option value="${g.name}"></option>`)}</datalist>
          <p class="hint">Pick an existing group or type a new one.</p></div>`
      : html`<div data-field><label class="label" for="${inputId}">Group</label>
          <select class="select" id="${inputId}" name="group">${existing.map((g) => html`<option value="${g.name}">${g.name} (${g.count})</option>`)}</select></div>`,
    footer: html`<button type="button" class="btn btn-secondary" data-modal-close>Cancel</button><button type="submit" class="btn btn-primary">${adding ? 'Add to group' : 'Remove'}</button>`,
    onSubmit: async (_e, form, m) => {
      const { group } = getFormValues(form);
      if (!group) return showFieldErrors(form, { group: 'Enter a group name.' });
      if (group.length > 30) return showFieldErrors(form, { group: 'Group names must be 30 characters or fewer.' });
      m.close('ok');
      await runBulk(adding ? { add_group: group } : { remove_group: group }, adding ? `Added to “${group}”` : `Removed from “${group}”`);
    },
  });
}

// Selection
on(main, 'change', '[data-select]', (_e, cb) => {
  if (cb.checked) selected.add(cb.dataset.select);
  else selected.delete(cb.dataset.select);
  renderResults();
  qs(`[data-select="${cb.dataset.select}"]`, main)?.focus();
});
on(main, 'change', '[data-select-all]', (_e, cb) => {
  const rows = currentRows();
  if (cb.checked) rows.forEach((r) => selected.add(r.contact.id));
  else selected.clear();
  renderResults();
  qs('[data-select-all]', main)?.focus();
});

// Filters & sorting
on(main, 'click', '[data-quick-filter]', (_e, btn) => {
  state.quick = btn.dataset.quickFilter === 'all' ? '' : btn.dataset.quickFilter;
  applyFilters();
});
// × on a chip removes that one filter; focus moves to the next chip (or the Filters button).
on(main, 'click', '[data-remove-filter]', (_e, btn) => {
  state[btn.dataset.removeFilter] = '';
  if (btn.dataset.removeFilter === 'q') qs('[data-filter="q"]', main).value = '';
  applyFilters();
  (qs('[data-remove-filter]', main) || qs('[data-action="open-filters"]', main))?.focus();
});
on(main, 'change', 'select[data-filter]', (_e, sel) => {
  state[sel.dataset.filter] = sel.value;
  applyFilters();
});
const applySearch = debounce(applyFilters, 150);
on(main, 'input', '[data-filter="q"]', (_e, input) => {
  state.q = input.value.trim() ? input.value : '';
  applySearch();
});
on(main, 'click', '[data-sort-col]', (_e, btn) => {
  const col = btn.dataset.sortCol;
  state.sort = col === 'name' ? (state.sort === 'name' ? 'name_desc' : 'name') : col;
  state.page = 1;
  syncUrl();
  renderFilters();
  renderResults();
  qs(`[data-sort-col="${col}"]`, main)?.focus();
});

// Pagination (page in the URL, page size remembered in this browser)
function goToPage() {
  syncUrl();
  renderResults();
  const top = qs('[data-results-meta]', main);
  if (top.getBoundingClientRect().top < 0) top.scrollIntoView({ block: 'start' });
}
bindPagination(main, {
  onPage: (n) => {
    state.page = n;
    goToPage();
  },
  onSize: (size) => {
    state.pageSize = size;
    state.page = 1;
    setPref('contacts.pageSize', size);
    goToPage();
    qs('[data-page-size]', main)?.focus();
  },
});

// Switch between table and cards when the screen crosses the breakpoint
// (rotating a tablet, resizing the window).
wideScreen.addEventListener('change', () => {
  if (model) renderResults();
});

// View toggle (remembered in this browser)
on(main, 'click', '[data-view]', (_e, btn) => {
  state.view = btn.dataset.view;
  setPref('contacts.view', state.view);
  renderViewToggle();
  renderResults();
});
