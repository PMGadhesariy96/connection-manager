// Settings page.
//   Step 1A: Appearance (theme)
//   Step 1C: Account summary, Demo data (backup export/import, reset, delete, restore)
//   Step 1I: CSV export (contacts, call history) and CSV import of contacts
//   Step 1J: Preferences (display name, default call frequency, "upcoming" window, time zone shown)
import { initLayout, getThemePreference, setThemePreference, signOutAndLeave } from '../core/layout.js';
import { startApp } from '../core/app.js';
import { html, render, on, qs, qsa } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { pageHeader, avatar, badge } from '../ui/components.js';
import { toast } from '../ui/toast.js';
import { confirmDialog, deleteAskingIfStorageFull } from '../ui/confirm.js';
import { openModal } from '../ui/modal.js';
import { setButtonLoading, timeField12, getFormValues, showFieldErrors, clearFieldErrors } from '../ui/forms.js';
import { mountNotificationPanel } from '../features/notification-panel.js';
import { formatBytes, formatNumber, pluralize, formatDateTime } from '../core/utilities.js';
import { backupFileName, MAX_BACKUP_BYTES } from '../domain/backup.js';
import { MAX_VERSIONS, CATEGORIES, LIMITS, categoryKey } from '../domain/constants.js';
import { FREQUENCY_PRESETS, frequencyPresetKey, presetToFrequency, frequencyLabel } from '../domain/scheduler.js';
import { parseCSV, contactsToCSV, callsToCSV, contactsTemplateCSV, detectColumns, mapRows, CSV_FIELDS } from '../domain/csv.js';
import { authService } from '../services/auth-service.js';

const { user, data } = await startApp();
// Optional features of this data / auth mode (all on in Demo Mode). A feature
// whose capability is off is not shown at all - see data-service.js.
const caps = data.capabilities;
const authCaps = authService.capabilities;

const THEME_OPTIONS = [
  { value: 'light', label: 'Light', icon: 'sun' },
  { value: 'dark', label: 'Dark', icon: 'moon' },
  { value: 'system', label: 'System', icon: 'monitor' },
];

const themeOption = (opt, current) => html`
  <label class="group relative flex cursor-pointer flex-col items-center gap-2 rounded-xl border border-line bg-surface p-4 text-sm font-medium text-ink-muted transition
    hover:border-line-strong has-[:checked]:border-brand has-[:checked]:bg-brand-soft has-[:checked]:text-brand-fg has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-brand/40">
    <input type="radio" name="theme" value="${opt.value}" class="sr-only" ${opt.value === current ? 'checked' : ''} />
    ${icon(opt.icon, 'size-5')}
    ${opt.label}
  </label>
`;

// Phase 3 fix L1: the header wraps, so an extra item (the "Not backed up automatically" badge
// of Demo Mode, which never wraps) goes under the text on a phone instead of squeezing it.
const section = (id, title, description, body, extra = '') => html`
  <section class="card" aria-labelledby="${id}">
    <div class="card-header flex-wrap">
      <div class="min-w-0 flex-[1_1_14rem]">
        <h2 id="${id}" class="card-title">${title}</h2>
        ${description ? html`<p class="mt-0.5 text-sm text-ink-muted">${description}</p>` : ''}
      </div>
      ${extra}
    </div>
    <div class="card-body">${body}</div>
  </section>
`;

const when = (iso) => formatDateTime(iso); // India (IST)
const countsText = (c) => `${pluralize(c.contacts, 'contact')}, ${pluralize(c.call_history, 'call')}, ${pluralize(c.reminders, 'reminder')}`;

const main = document.getElementById('main');
render(
  main,
  html`
    ${pageHeader({ title: 'Settings', description: 'Your account, data and preferences.' })}
    <div class="grid grid-cols-1 gap-6">
      ${section('account-title', 'Account', '', html`
        <div class="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div class="flex min-w-0 items-center gap-3">
            ${avatar(user.full_name, 'lg')}
            <div class="min-w-0">
              <p class="truncate font-semibold text-ink" data-account-name>${user.full_name}</p>
              <p class="truncate text-sm text-ink-muted">${user.email}</p>
              ${authCaps.demoAccounts ? html`<div class="mt-1.5" data-demo-account>${badge(user.is_sample ? 'Sample account · demo mode' : 'Demo account · stored in this browser only', 'warning', { iconName: 'flask-conical' })}</div>` : ''}
            </div>
          </div>
          <button type="button" class="btn btn-secondary" data-action="sign-out">${icon('log-out', 'size-4')} Sign out</button>
        </div>
      `)}

      <section class="card scroll-mt-24" id="preferences" aria-labelledby="prefs-title">
        <div class="card-header">
          <div>
            <h2 id="prefs-title" class="card-title">Preferences</h2>
            <p class="mt-0.5 text-sm text-ink-muted">Your name and how calls are scheduled. Saved with your ${authCaps.demoAccounts ? 'demo ' : ''}data.</p>
          </div>
        </div>
        <div class="card-body">
          <form class="grid gap-5 sm:grid-cols-2" novalidate data-preferences></form>
        </div>
      </section>

      <section class="card scroll-mt-24" id="categories" aria-labelledby="cat-title">
        <div class="card-header">
          <div>
            <h2 id="cat-title" class="card-title">Categories</h2>
            <p class="mt-0.5 text-sm text-ink-muted">Add your own categories (for example Job). They can be chosen for contacts, used in filters, and used in a CSV import.</p>
          </div>
        </div>
        <div class="card-body" data-categories-panel></div>
      </section>

      ${caps.storageSummary
        ? section('data-title', 'Demo data',
          'Saved in this browser’s storage on this device. It stays after you refresh or close the browser, but it is not in a database and is not synced.',
          html`<div data-data-panel><p class="text-sm text-ink-muted">Loading…</p></div>`,
          badge('Not backed up automatically', 'warning'))
        : section('data-title', 'Your data', 'Download a backup of your data, or import one.',
          html`<div data-data-panel><p class="text-sm text-ink-muted">Loading…</p></div>`)}

      <section class="card scroll-mt-24" id="reminder-settings" aria-labelledby="rem-settings-title">
        <div class="card-header">
          <div>
            <h2 id="rem-settings-title" class="card-title">Reminders &amp; notifications</h2>
            <p class="mt-0.5 text-sm text-ink-muted">When and how Connection Manager reminds you. Saved with your ${authCaps.demoAccounts ? 'demo ' : ''}data.</p>
          </div>
        </div>
        <div class="card-body">
          <div class="rounded-xl border border-line p-4" data-notify-panel></div>
          <form class="mt-5 grid gap-5 sm:grid-cols-2" novalidate data-reminder-settings></form>
        </div>
      </section>

      ${section('appearance-title', 'Appearance', 'Choose light, dark, or follow your device setting. Saved in this browser.', html`
        <fieldset>
          <legend class="sr-only">Theme</legend>
          <div class="grid max-w-md grid-cols-3 gap-3" data-theme-options>
            ${THEME_OPTIONS.map((o) => themeOption(o, getThemePreference()))}
          </div>
        </fieldset>
      `)}
    </div>
    <input type="file" accept=".json,application/json" class="hidden" data-import-input aria-hidden="true" tabindex="-1" />
    <input type="file" accept=".csv,text/csv" class="hidden" data-csv-input aria-hidden="true" tabindex="-1" />
  `,
);

initLayout({ user });

// ---- Preferences (Step 1J) ---------------------------------------------------------

const prefsForm = qs('[data-preferences]', main);
const accountName = qs('[data-account-name]', main);

async function renderPreferences() {
  let st;
  try {
    st = await data.settings.get();
  } catch (err) {
    render(prefsForm, html`<p class="text-sm text-danger-fg sm:col-span-2" role="alert">${err.message}</p>`);
    return;
  }
  accountName.textContent = st.display_name || user.full_name;
  const current = { value: st.default_frequency_value, unit: st.default_frequency_unit };
  const preset = frequencyPresetKey(current);
  render(prefsForm, html`
    <div data-field>
      <label class="label" for="pf-name">Display name</label>
      <input class="input" id="pf-name" name="display_name" value="${st.display_name || ''}" placeholder="${user.full_name}" maxlength="100" autocomplete="name" />
      <p class="hint">Shown on this page. Leave empty to use your account name.</p>
    </div>
    <div data-field>
      <p class="label">Time zone</p>
      <p class="rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm text-ink" data-timezone>India Standard Time (IST)</p>
      <p class="hint">Connection Manager is used in India only, so every date and time is IST. This cannot be changed.</p>
    </div>
    <div data-field>
      <label class="label" for="pf-freq">Default call frequency</label>
      <select class="select" id="pf-freq" name="default_frequency">
        ${FREQUENCY_PRESETS.map((p) => html`<option value="${p.key}" ${p.key === preset ? 'selected' : ''}>${p.label}</option>`)}
        ${preset === 'custom' ? html`<option value="custom" selected>${frequencyLabel(current)}</option>` : ''}
      </select>
      <p class="hint">Used for new contacts. Existing contacts keep their own frequency.</p>
    </div>
    <div data-field>
      <label class="label" for="pf-upcoming">"Upcoming" calls window (days)</label>
      <input class="input" id="pf-upcoming" name="upcoming_window_days" type="number" min="1" max="60" step="1" inputmode="numeric" value="${st.upcoming_window_days}" />
      <p class="hint">Calls due within this many days after today are shown as Upcoming on the Dashboard. 1 = tomorrow only.</p>
    </div>
    <div class="sm:col-span-2"><button type="submit" class="btn btn-primary">${icon('check', 'size-4')} Save preferences</button></div>
  `);
  prefsForm.dataset.currentFrequency = JSON.stringify(current);
}
await renderPreferences();
prefsForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearFieldErrors(prefsForm);
  const v = getFormValues(prefsForm);
  const frequency = presetToFrequency(v.default_frequency) || JSON.parse(prefsForm.dataset.currentFrequency);
  const restore = setButtonLoading(prefsForm.querySelector('[type=submit]'), 'Saving…');
  try {
    const saved = await data.settings.update({
      display_name: v.display_name,
      default_frequency_value: frequency.value,
      default_frequency_unit: frequency.unit,
      upcoming_window_days: v.upcoming_window_days,
    });
    accountName.textContent = saved.display_name || user.full_name;
    toast('Preferences saved.');
  } catch (err) {
    if (err.fieldErrors) {
      const { default_frequency_value: freqError, ...rest } = err.fieldErrors;
      showFieldErrors(prefsForm, freqError ? { ...rest, default_frequency: freqError } : rest);
    } else toast(err.message, { type: 'error' });
  } finally {
    restore();
  }
});

// ---- Categories (your own) -------------------------------------------------------

const categoriesPanel = qs('[data-categories-panel]', main);
let customCategories = [];

async function renderCategories() {
  try {
    customCategories = (await data.settings.get()).custom_categories || [];
  } catch (err) {
    render(categoriesPanel, html`<p class="text-sm text-danger-fg" role="alert">${err.message}</p>`);
    return;
  }
  render(categoriesPanel, html`
    <p class="label">Built in</p>
    <ul class="flex flex-wrap gap-1.5" aria-label="Built-in categories">
      ${CATEGORIES.map((c) => html`<li>${badge(c.label, 'neutral')}</li>`)}
    </ul>
    <p class="label mt-5">Your categories</p>
    ${customCategories.length
      ? html`<ul class="flex flex-wrap gap-2" data-custom-categories>
          ${customCategories.map((label) => html`<li class="inline-flex items-center gap-1 rounded-full border border-line bg-surface-2 py-0.5 pr-1 pl-3 text-sm text-ink" data-custom-category="${label}">
            ${label}
            <button type="button" class="btn btn-ghost btn-sm btn-icon size-7" data-remove-category="${label}" aria-label="Remove category ${label}" title="Remove">${icon('x', 'size-3.5')}</button>
          </li>`)}
        </ul>`
      : html`<p class="text-sm text-ink-muted" data-no-custom-categories>None yet.</p>`}
    <form class="mt-4 flex max-w-md items-start gap-2" novalidate data-category-form>
      <div class="min-w-0 flex-1" data-field>
        <label class="sr-only" for="cat-new">New category name</label>
        <input class="input" id="cat-new" name="category_name" maxlength="${LIMITS.CATEGORY_NAME}" placeholder="New category, e.g. Job" autocomplete="off" />
      </div>
      <button type="submit" class="btn btn-primary">${icon('plus', 'size-4')} Add</button>
    </form>
    <p class="hint">A category can be removed only when no contact uses it. Names must be ${LIMITS.CATEGORY_NAME} characters or fewer.</p>
  `);
}
await renderCategories();

async function saveCategories(list, message) {
  const saved = await data.settings.update({ custom_categories: list });
  customCategories = saved.custom_categories || [];
  await renderCategories();
  toast(message);
}

categoriesPanel.addEventListener('submit', async (e) => {
  const form = e.target.closest('[data-category-form]');
  if (!form) return;
  e.preventDefault();
  clearFieldErrors(form);
  const name = String(getFormValues(form).category_name ?? '').trim().replace(/\s+/g, ' ');
  if (!name) return showFieldErrors(form, { category_name: 'Enter a category name.' });
  const restore = setButtonLoading(form.querySelector('[type=submit]'), 'Adding…');
  try {
    await saveCategories([...customCategories, name], `Category "${name}" added.`);
    qs('#cat-new', categoriesPanel)?.focus();
  } catch (err) {
    restore();
    if (err.fieldErrors?.custom_categories) showFieldErrors(form, { category_name: err.fieldErrors.custom_categories });
    else toast(err.message, { type: 'error' });
  }
});

on(categoriesPanel, 'click', '[data-remove-category]', async (_e, btn) => {
  const label = btn.dataset.removeCategory;
  try {
    await saveCategories(customCategories.filter((l) => categoryKey(l) !== categoryKey(label)), `Category "${label}" removed.`);
  } catch (err) {
    toast(err.message, { type: 'error', duration: 8000 });
  }
});

// ---- Reminders & notifications ------------------------------------------------

mountNotificationPanel({ container: qs('[data-notify-panel]', main), data });
const reminderForm = qs('[data-reminder-settings]', main);

async function renderReminderSettings() {
  let st;
  try {
    st = await data.settings.get();
  } catch (err) {
    // Damaged data: say so here too, and let the rest of the page (Demo data) load.
    render(reminderForm, html`<p class="text-sm text-danger-fg sm:col-span-2" role="alert">${err.message}</p>`);
    return;
  }
  const toggle = (name, label, hint) => html`
    <label class="flex items-start gap-3 rounded-xl border border-line p-3">
      <input type="checkbox" class="checkbox mt-0.5" name="${name}" ${st[name] ? 'checked' : ''} />
      <span class="text-sm"><span class="block font-medium text-ink">${label}</span><span class="block text-ink-muted">${hint}</span></span>
    </label>`;
  render(reminderForm, html`
    <div data-field>
      <label class="label" for="rs-time">Reminder time</label>
      ${timeField12({ id: 'rs-time', name: 'reminder_time', value: st.reminder_time })}
      <p class="hint">The daily summary and reminder notifications start from this time, India Standard Time (IST).</p>
    </div>
    <div data-field>
      <label class="label" for="rs-days">"Upcoming" on the Reminders page</label>
      <select class="select" id="rs-days" name="reminder_upcoming_days">
        ${[3, 7, 14, 30].map((d) => html`<option value="${d}" ${st.reminder_upcoming_days === d ? 'selected' : ''}>Next ${d} days</option>`)}
      </select>
      <p class="hint">Reminders due later than this are listed under "Later".</p>
    </div>
    ${toggle('daily_summary_enabled', 'Daily summary', 'Once a day: calls due, overdue calls and reminders (in the app, and as a browser notification if turned on).')}
    ${toggle('notify_reminders', 'Notify each due reminder', 'A browser notification for each reminder when it is due (at most 5 at a time).')}
    <div class="sm:col-span-2"><button type="submit" class="btn btn-primary">${icon('check', 'size-4')} Save reminder settings</button></div>
  `);
}
await renderReminderSettings();
reminderForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearFieldErrors(reminderForm);
  const v = getFormValues(reminderForm);
  const restore = setButtonLoading(reminderForm.querySelector('[type=submit]'), 'Saving…');
  try {
    await data.settings.update({
      reminder_time: v.reminder_time,
      reminder_upcoming_days: Number(v.reminder_upcoming_days),
      daily_summary_enabled: v.daily_summary_enabled,
      notify_reminders: v.notify_reminders,
    });
    toast('Reminder settings saved.');
  } catch (err) {
    if (err.fieldErrors) showFieldErrors(reminderForm, err.fieldErrors);
    else toast(err.message, { type: 'error' });
  } finally {
    restore();
  }
});
if (location.hash === '#reminder-settings') qs('#reminder-settings', main).scrollIntoView();

// ---- Demo data panel ---------------------------------------------------------

const panel = qs('[data-data-panel]', main);

async function renderDataPanel() {
  let summary = null;
  let versions = [];
  try {
    // Demo-only parts are loaded only when this mode has them.
    [summary, versions] = await Promise.all([
      caps.storageSummary ? data.demo.summary() : null,
      caps.previousVersions ? data.demo.versions() : [],
    ]);
  } catch (err) {
    render(panel, html`<div class="rounded-xl border border-danger/30 bg-danger-soft p-4 text-sm text-danger-fg" role="alert">${err.message}</div>`);
    return;
  }
  const c = summary?.counts;
  const stat = (label, value, ic) => html`
    <div class="rounded-xl border border-line bg-surface-2/60 p-4">
      <p class="flex items-center gap-2 text-xs font-medium text-ink-muted">${icon(ic, 'size-4')} ${label}</p>
      <p class="mt-1 text-2xl font-semibold text-ink tabular-nums" data-count="${label.toLowerCase().replace(' ', '_')}">${formatNumber(value)}</p>
    </div>`;
  render(
    panel,
    html`
      ${summary ? html`<div class="grid grid-cols-2 gap-3 sm:grid-cols-4" data-storage-summary>
        ${stat('Contacts', c.contacts, 'users')}
        ${stat('Call history', c.call_history, 'history')}
        ${stat('Reminders', c.reminders, 'bell')}
        <div class="rounded-xl border border-line bg-surface-2/60 p-4">
          <p class="flex items-center gap-2 text-xs font-medium text-ink-muted">${icon('database', 'size-4')} Storage used</p>
          <p class="mt-1 text-2xl font-semibold text-ink tabular-nums">${formatBytes(summary.bytes)}</p>
        </div>
      </div>
      <p class="mt-3 mb-6 text-xs text-ink-subtle">
        Last changed ${when(summary.meta.updated_at)}${summary.meta.last_import_at ? html` · last import ${when(summary.meta.last_import_at)}` : ''}.
      </p>` : ''}

      <div class="grid grid-cols-1 gap-3 ${caps.resetAndClear ? 'sm:grid-cols-2' : ''}">
        <div class="rounded-xl border border-line p-4">
          <p class="font-medium text-ink">Backup</p>
          <p class="mt-1 text-sm text-ink-muted">Download everything as a versioned JSON file, or bring a backup back in. You will see exactly what changes before anything is imported.</p>
          <div class="mt-4 flex flex-wrap gap-2">
            <button type="button" class="btn btn-primary btn-sm" data-action="export">${icon('download', 'size-4')} Export backup</button>
            <button type="button" class="btn btn-secondary btn-sm" data-action="import">${icon('upload', 'size-4')} Import backup…</button>
          </div>
          <p class="mt-4 text-sm text-ink-muted">Spreadsheet (CSV) files open in Excel or Google Sheets. A CSV import only adds new contacts; it never changes or removes the ones you have.</p>
          <div class="mt-3 flex flex-wrap gap-2" data-csv-actions>
            <button type="button" class="btn btn-secondary btn-sm" data-action="export-contacts-csv">${icon('download', 'size-4')} Export contacts (CSV)</button>
            <button type="button" class="btn btn-secondary btn-sm" data-action="export-calls-csv">${icon('download', 'size-4')} Export call history (CSV)</button>
            <button type="button" class="btn btn-secondary btn-sm" data-action="import-csv">${icon('upload', 'size-4')} Import contacts (CSV)…</button>
            <button type="button" class="btn btn-ghost btn-sm" data-action="csv-template">${icon('download', 'size-4')} Download CSV template</button>
          </div>
          <details class="mt-3 text-sm text-ink-muted" data-csv-help>
            <summary class="cursor-pointer font-medium text-ink">How to fill in the CSV template</summary>
            <ul class="mt-2 grid gap-1 pl-4 [list-style:disc]">
              <li><strong class="font-medium text-ink">Name</strong>, <strong class="font-medium text-ink">Mobile</strong> and <strong class="font-medium text-ink">Priority</strong> are required; a row with one of them empty is skipped and listed. Every other column can be left empty (empty Category = Other).</li>
              <li>Category: Family, Friends, Business, Colleagues, Relatives, Other or one of your own (Settings › Categories). Priority: High, Medium or Low.</li>
              <li>Call frequency: a number and day, week, month or year (e.g. 1 and week = weekly). Empty = your default.</li>
              <li>Dates: DD/MM/YYYY (exported files use this too). YYYY-MM-DD and YYYY/MM/DD are also read. Last call date cannot be in the future. Next call date is used only for someone not called yet.</li>
              <li>Groups: separate them with a semicolon (College; Gym).</li>
              <li>Replace the two example rows with your contacts. In Excel, keep the Mobile column as text so numbers are not changed (for example to 9.19E+11).</li>
            </ul>
          </details>
        </div>
        ${caps.resetAndClear ? html`<div class="rounded-xl border border-line p-4" data-reset-card>
          <p class="font-medium text-ink">Reset</p>
          <p class="mt-1 text-sm text-ink-muted">Start again with fresh sample data, or remove all contacts, calls and reminders. You will be asked to confirm.</p>
          <div class="mt-4 flex flex-wrap gap-2">
            <button type="button" class="btn btn-secondary btn-sm" data-action="reset">${icon('rotate-ccw', 'size-4')} Reset to sample data</button>
            <button type="button" class="btn btn-ghost btn-sm text-danger-fg" data-action="clear">${icon('trash-2', 'size-4')} Delete all data</button>
          </div>
        </div>` : ''}
      </div>

      ${caps.previousVersions && versions.length
        ? html`<div class="mt-4 rounded-xl border border-info/30 bg-info-soft p-4 text-info-fg" data-snapshot>
            <p class="text-sm font-semibold">${versions.length === 1 ? 'Previous version available' : `${versions.length} previous versions available`}</p>
            <p class="mt-0.5 text-xs opacity-90">A copy is saved before every delete, bulk change, import, reset and restore. The last ${MAX_VERSIONS} are kept.</p>
            <ul class="mt-3 divide-y divide-info/20">
              ${versions.map((v, i) => html`
                <li class="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:justify-between" data-version="${v.id}">
                  <p class="text-sm">
                    <span class="font-medium">${v.reason}</span> - saved ${when(v.taken_at)}${i === 0 ? ' (newest)' : ''}
                    <span class="block text-xs opacity-90">${countsText(v.counts)}</span>
                  </p>
                  <button type="button" class="btn btn-secondary btn-sm shrink-0" data-action="restore" data-version-id="${v.id}">${icon('history', 'size-4')} Restore${i === 0 ? ' previous version' : ''}</button>
                </li>`)}
            </ul>
          </div>`
        : ''}
    `,
  );
}

await renderDataPanel();
data.subscribe(() => renderDataPanel());

// ---- Actions -------------------------------------------------------------------

function downloadFile(text, type, fileName) {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: fileName });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function exportBackup(btn) {
  const restore = setButtonLoading(btn, 'Preparing…');
  try {
    const backup = await data.backup.export(user);
    downloadFile(JSON.stringify(backup, null, 2), 'application/json', backupFileName());
    toast(`Backup downloaded: ${countsText(backup.counts)}.`);
  } finally {
    restore();
  }
}

// ---- CSV (Step 1I) ---------------------------------------------------------------

async function exportCSV(btn, kind) {
  const restore = setButtonLoading(btn, 'Preparing…');
  try {
    const [contacts, today] = await Promise.all([data.contacts.list(), data.settings.today()]);
    if (kind === 'contacts') {
      downloadFile(contactsToCSV(contacts), 'text/csv;charset=utf-8', `connection-manager-contacts-${today}.csv`);
      toast(`Contacts downloaded: ${pluralize(contacts.length, 'contact')}.`);
    } else {
      const calls = await data.calls.list();
      downloadFile(callsToCSV(calls, contacts), 'text/csv;charset=utf-8', `connection-manager-call-history-${today}.csv`);
      toast(`Call history downloaded: ${pluralize(calls.length, 'call')}.`);
    }
  } finally {
    restore();
  }
}

const SKIPPED_SHOWN = 100;

function showCsvPreview(fileName, rows, ctx) {
  const [headers, ...body] = rows;
  let mapping = detectColumns(headers);
  // Two columns with the same name: show the column number so they can be told apart.
  const repeated = new Set(headers.filter((h, i) => h && headers.indexOf(h) !== i));
  let result;
  const chosen = new Set(); // rows of possible duplicates the user selected
  const toImport = () => [...result.valid, ...result.possible.filter((x) => chosen.has(x.row)).map((x) => x.value)];
  const freqText = frequencyLabel(ctx.defaultFrequency).toLowerCase();
  const m = openModal({
    title: 'Import contacts from CSV',
    description: fileName,
    size: 'lg',
    asForm: true,
    body: html`
      <div class="mb-5" data-csv-result aria-live="polite"></div>
      <fieldset>
        <legend class="text-sm font-medium text-ink">Columns</legend>
        <p class="mt-1 text-sm text-ink-muted">Check which column of the file fills each field. Empty category → Other. Priority is required (an empty cell skips the row). Empty call frequency → your default (${freqText}).</p>
        <div class="mt-3 grid gap-3 sm:grid-cols-2" data-csv-mapping>
          ${CSV_FIELDS.map((f) => html`
            <div>
              <label class="label" for="csv-map-${f.key}">${f.label}${f.required ? ' (required)' : ''}</label>
              <select class="select" id="csv-map-${f.key}" data-map="${f.key}">
                <option value="-1">- Not in file -</option>
                ${headers.map((h, i) => html`<option value="${i}" ${mapping[f.key] === i ? 'selected' : ''}>${h ? (repeated.has(h) ? `${h} (column ${i + 1})` : h) : `Column ${i + 1}`}</option>`)}
              </select>
            </div>`)}
        </div>
      </fieldset>
    `,
    footer: html`
      <button type="button" class="btn btn-secondary" data-modal-close>Cancel</button>
      <button type="submit" class="btn btn-primary" data-csv-confirm>Import</button>
    `,
    onSubmit: async (_e, form, modal) => {
      const rows = toImport();
      if (!rows.length) return;
      const restore = setButtonLoading(form.querySelector('[type=submit]'), 'Importing…');
      try {
        const res = await data.contacts.importMany(rows);
        const skipped = result.invalid.length + result.duplicates.length + result.possible.length - (rows.length - result.valid.length);
        modal.close('imported');
        toast(`Imported ${pluralize(res.added, 'contact')}.${skipped ? ` ${pluralize(skipped, 'row')} skipped.` : ''}`);
      } catch (err) {
        restore();
        toast(err.message, { type: 'error' });
      }
    },
  });
  const resultEl = qs('[data-csv-result]', m.body);
  const confirmBtn = qs('[data-csv-confirm]', m.panel);

  function update() {
    result = mapRows(body, mapping, ctx);
    for (const row of chosen) if (!result.possible.some((x) => x.row === row)) chosen.delete(row);
    const skipped = [
      ...result.invalid.map((x) => ({ row: x.row, kind: 'invalid', text: `Row ${x.row} · ${x.name}: ${x.error}` })),
      ...result.duplicates.map((x) => ({ row: x.row, kind: 'duplicate', text: `Row ${x.row} · ${x.name}: ${x.reason}` })),
    ].sort((a, b) => a.row - b.row);
    render(resultEl, html`
      <p class="rounded-xl border border-line bg-surface-2/60 p-3 text-sm font-medium text-ink" data-csv-summary>
        ${pluralize(result.valid.length, 'contact')} will be added, ${skipped.length} skipped.${result.possible.length ? ` ${pluralize(result.possible.length, 'possible duplicate')} to check.` : ''}
        <span class="block text-xs font-normal text-ink-muted">Your existing contacts are not changed.</span>
      </p>
      ${result.possible.length ? html`
        <fieldset class="mt-4">
          <legend class="text-sm font-medium text-ink">Possible duplicates</legend>
          <p class="mt-1 text-sm text-ink-muted">Only the name or only the mobile number matches. Select the ones to add as new contacts; the others are not imported.</p>
          <ul class="mt-2 max-h-56 space-y-1 overflow-y-auto rounded-xl border border-line bg-surface-2/60 p-3 text-sm" data-csv-possible>
            ${result.possible.slice(0, SKIPPED_SHOWN).map((x) => html`<li><label class="flex items-start gap-2">
              <input type="checkbox" class="checkbox mt-0.5" data-possible-row="${x.row}" ${chosen.has(x.row) ? 'checked' : ''} />
              <span>Row ${x.row} · ${x.name}: ${x.reason}</span></label></li>`)}
            ${result.possible.length > SKIPPED_SHOWN ? html`<li>…and ${result.possible.length - SKIPPED_SHOWN} more (not imported).</li>` : ''}
          </ul>
        </fieldset>` : ''}
      ${skipped.length ? html`
        <p class="mt-4 text-sm font-medium text-ink">Skipped rows (not imported)</p>
        <ul class="mt-2 max-h-56 space-y-1 overflow-y-auto rounded-xl border border-warning/30 bg-warning-soft p-3 text-sm text-warning-fg" data-csv-skipped>
          ${skipped.slice(0, SKIPPED_SHOWN).map((x) => html`<li data-row="${x.row}" data-kind="${x.kind}">${x.text}</li>`)}
          ${skipped.length > SKIPPED_SHOWN ? html`<li>…and ${skipped.length - SKIPPED_SHOWN} more.</li>` : ''}
        </ul>` : ''}
    `);
    renderConfirm();
  }
  function renderConfirm() {
    const n = toImport().length;
    confirmBtn.disabled = !n;
    confirmBtn.textContent = n ? `Import ${pluralize(n, 'contact')}` : 'Nothing to import';
  }
  m.body.addEventListener('change', (e) => {
    const pick = e.target.closest('[data-possible-row]');
    if (pick) {
      const row = Number(pick.dataset.possibleRow);
      if (pick.checked) chosen.add(row); else chosen.delete(row);
      renderConfirm();
      return;
    }
    const sel = e.target.closest('[data-map]');
    if (!sel) return;
    mapping = { ...mapping, [sel.dataset.map]: Number(sel.value) };
    update();
  });
  update();
}

const csvInput = qs('[data-csv-input]', main);
csvInput.addEventListener('change', async () => {
  const file = csvInput.files?.[0];
  csvInput.value = '';
  if (!file) return;
  if (file.size > MAX_BACKUP_BYTES) {
    showImportErrors(file.name, { errors: ['The file is larger than 10 MB, which is too big to import.'] });
    return;
  }
  let rows;
  try {
    rows = parseCSV(await file.text());
  } catch (err) {
    showImportErrors(file.name, { errors: [err.message] });
    return;
  }
  if (rows.length < 2) {
    showImportErrors(file.name, { errors: ['The file has no contact rows. The first row must be the column names, with one contact on each row after it.'] });
    return;
  }
  try {
    const [existing, today, st] = await Promise.all([data.contacts.list(), data.settings.today(), data.settings.get()]);
    showCsvPreview(file.name, rows, { existing, today, defaultFrequency: { value: st.default_frequency_value, unit: st.default_frequency_unit } });
  } catch (err) {
    toast(err.message, { type: 'error' });
  }
});

function showImportErrors(fileName, preview) {
  openModal({
    title: "This file can't be imported",
    description: fileName,
    body: html`
      <p class="text-sm text-ink-muted">Nothing was changed. The file has these problems:</p>
      <ul class="mt-3 max-h-64 list-disc space-y-1.5 overflow-y-auto pl-5 text-sm text-danger-fg" data-import-errors>
        ${preview.errors.map((e) => html`<li>${e}</li>`)}
      </ul>
    `,
    footer: html`<button type="button" class="btn btn-primary" data-modal-close>Close</button>`,
  });
}

/** Supabase mode only (planServerMerge): new calls / reminders / notes that belong to records you already have. */
const notAddedCount = (m) => (m.notAdded ? m.notAdded.contacts + m.notAdded.call_history + m.notAdded.reminders + m.notAdded.call_annotations : 0);

function importChoices(preview) {
  const p = preview.plan;
  const m = p.merge;
  const added = `${pluralize(m.contacts.add, 'new contact')}, ${pluralize(m.call_history.add, 'call')}, ${pluralize(m.reminders.add, 'reminder')}`;
  const skipped = m.contacts.skip + m.call_history.skip + m.reminders.skip;
  const notAdded = notAddedCount(m);
  return html`
    <fieldset class="mt-5 grid grid-cols-1 gap-3">
      <legend class="mb-2 text-sm font-medium text-ink">How should it be imported?</legend>
      <label class="flex cursor-pointer gap-3 rounded-xl border border-line p-4 has-[:checked]:border-brand has-[:checked]:bg-brand-soft/50">
        <input type="radio" name="mode" value="merge" class="mt-1 accent-brand" checked />
        <span class="text-sm">
          <span class="block font-medium text-ink">Add new records only (recommended)</span>
          <span class="block text-ink-muted">Adds ${added}. ${skipped ? `${pluralize(skipped, 'record')} already exist and will not be changed.` : 'Nothing existing is changed.'}</span>
          ${m.possibleDuplicates ? html`<span class="mt-1 block text-warning-fg">${pluralize(m.possibleDuplicates, 'new contact')} may duplicate people you already have (same phone number).</span>` : ''}
          ${notAdded ? html`<span class="mt-1 block text-warning-fg" data-import-not-added>${pluralize(notAdded, 'record')} in this file ${notAdded === 1 ? 'belongs' : 'belong'} to contacts or calls you already have. ${notAdded === 1 ? 'It' : 'They'} can't be added this way and ${notAdded === 1 ? 'is' : 'are'} left out.</span>` : ''}
        </span>
      </label>
      <label class="flex cursor-pointer gap-3 rounded-xl border border-line p-4 has-[:checked]:border-danger has-[:checked]:bg-danger-soft/50">
        <input type="radio" name="mode" value="replace" class="mt-1 accent-danger" />
        <span class="text-sm">
          <span class="block font-medium text-ink">Replace all my data</span>
          <span class="block text-ink-muted">Removes your current ${countsText(p.replace.remove)} and replaces them with the file's contents.</span>
        </span>
      </label>
    </fieldset>
  `;
}

function showImportPreview(fileName, preview) {
  const meta = preview.meta;
  const empty = preview.plan.currentIsEmpty;
  const m = openModal({
    title: 'Import backup',
    description: fileName,
    size: 'lg',
    asForm: true,
    body: html`
      <dl class="grid grid-cols-2 gap-x-4 gap-y-3 rounded-xl border border-line bg-surface-2/60 p-4 text-sm sm:grid-cols-4">
        <div><dt class="text-xs text-ink-subtle">Contacts</dt><dd class="font-semibold text-ink tabular-nums">${preview.counts.contacts}</dd></div>
        <div><dt class="text-xs text-ink-subtle">Calls</dt><dd class="font-semibold text-ink tabular-nums">${preview.counts.call_history}</dd></div>
        <div><dt class="text-xs text-ink-subtle">Reminders</dt><dd class="font-semibold text-ink tabular-nums">${preview.counts.reminders}</dd></div>
        <div><dt class="text-xs text-ink-subtle">Exported</dt><dd class="font-medium text-ink">${meta.exported_at ? when(meta.exported_at) : 'Unknown'}</dd></div>
        ${meta.account?.email ? html`<div class="col-span-2 sm:col-span-4"><dt class="text-xs text-ink-subtle">From account</dt><dd class="truncate text-ink">${meta.account.email}</dd></div>` : ''}
      </dl>
      ${preview.warnings.length
        ? html`<ul class="mt-4 space-y-1 rounded-xl border border-warning/30 bg-warning-soft p-3 text-sm text-warning-fg" data-import-warnings>
            ${preview.warnings.map((w) => html`<li class="flex gap-2">${icon('triangle-alert', 'mt-0.5 size-4')}<span>${w}</span></li>`)}
          </ul>`
        : html`<p class="mt-4 flex items-center gap-2 text-sm text-success-fg">${icon('shield-check', 'size-4')} File checked: format, version, checksum and all records passed the checks.</p>`}
      ${empty ? html`<p class="mt-5 text-sm text-ink-muted">You have no data yet, so the backup will simply be loaded.</p>` : importChoices(preview)}
    `,
    footer: html`
      <button type="button" class="btn btn-secondary" data-modal-close>Cancel</button>
      <button type="submit" class="btn btn-primary">${empty ? 'Import' : 'Continue…'}</button>
    `,
    onSubmit: async (_e, form, modal) => {
      const mode = empty ? 'replace' : form.elements.mode.value;
      let confirmed = empty;
      if (!empty) {
        const p = preview.plan;
        // Nothing new in the file: say so and change nothing (no import, no previous-version slot used).
        if (mode === 'merge' && Object.entries(p.merge).every(([k, v]) => k === 'possibleDuplicates' || !v.add)) {
          toast(notAddedCount(p.merge)
            ? "Nothing can be added: the new records in this file belong to contacts or calls you already have."
            : 'Nothing new to add: every record in this file is already in your data.', { type: 'info' });
          return;
        }
        confirmed = await confirmDialog(mode === 'replace'
          ? {
            title: 'Replace all your data?',
            message: `Your current ${countsText(p.replace.remove)} will be removed and replaced with ${countsText(p.replace.add)} from the file.${caps.previousVersions ? ' A copy of your current data is kept so you can restore it from Settings.' : ' This cannot be undone: export a backup first if you might need your current data.'}`,
            confirmLabel: 'Replace my data',
            tone: 'danger',
          }
          : {
            title: 'Add records from this file?',
            message: `${pluralize(p.merge.contacts.add, 'contact')}, ${pluralize(p.merge.call_history.add, 'call')} and ${pluralize(p.merge.reminders.add, 'reminder')} will be added. Existing records are kept; a contact's next call moves forward only if the file has a newer connected call for them.${caps.previousVersions ? ' A copy of your current data is kept so you can restore it.' : ''}`,
            confirmLabel: 'Add records',
          });
        if (!confirmed) return; // stay in the preview; nothing changed
      }
      const restore = setButtonLoading(form.querySelector('[type=submit]'), 'Importing…');
      try {
        const res = await data.backup.import(preview, { mode, confirmed });
        modal.close('imported');
        toast(mode === 'replace'
          ? `Data replaced: ${countsText(res.total)}.`
          : `Added ${countsText(res.added)}.${res.rescheduled ? ` Next call updated for ${pluralize(res.rescheduled, 'contact')} from newer calls.` : ''}`);
      } catch (err) {
        restore();
        toast(err.message, { type: 'error' });
      }
    },
  });
  return m;
}

const fileInput = qs('[data-import-input]', main);
fileInput.addEventListener('change', async () => {
  const file = fileInput.files?.[0];
  fileInput.value = '';
  if (!file) return;
  if (file.size > MAX_BACKUP_BYTES) {
    showImportErrors(file.name, { errors: ['The file is larger than 10 MB, which is too big for a backup of this app.'] });
    return;
  }
  try {
    const text = await file.text();
    const preview = await data.backup.preview(text);
    if (!preview.ok) showImportErrors(file.name, preview);
    else showImportPreview(file.name, preview);
  } catch (err) {
    toast(`The file could not be read: ${err.message}`, { type: 'error' });
  }
});

on(main, 'click', '[data-action]', async (e, btn) => {
  const action = btn.dataset.action;
  try {
    if (action === 'sign-out') signOutAndLeave();
    else if (action === 'export') await exportBackup(btn);
    else if (action === 'import') fileInput.click();
    else if (action === 'export-contacts-csv') await exportCSV(btn, 'contacts');
    else if (action === 'export-calls-csv') await exportCSV(btn, 'calls');
    else if (action === 'import-csv') csvInput.click();
    else if (action === 'csv-template') {
      downloadFile(contactsTemplateCSV(await data.settings.today()), 'text/csv;charset=utf-8', 'connection-manager-contacts-template.csv');
      toast('CSV template downloaded. Fill it in, then use Import contacts (CSV).');
    }
    else if (action === 'reset' && caps.resetAndClear) {
      const { counts } = await data.demo.summary();
      const ok = await confirmDialog({
        title: 'Reset demo data?',
        message: `Your current ${countsText(counts)} will be replaced with fresh sample data. A copy of your current data is kept so you can restore it.`,
        confirmLabel: 'Reset demo data',
        tone: 'danger',
      });
      if (!ok) return;
      await data.demo.resetToSample({ displayName: user.full_name });
      toast('Demo data reset to fresh sample data.');
    } else if (action === 'clear' && caps.resetAndClear) {
      const { counts } = await data.demo.summary();
      const ok = await confirmDialog({
        title: 'Delete all demo data?',
        message: `This deletes your ${countsText(counts)}. Your account and preferences are kept. A copy is kept so you can restore it.`,
        confirmLabel: 'Delete all data',
        tone: 'danger',
      });
      if (!ok) return;
      const { done } = await deleteAskingIfStorageFull((opts) => data.demo.clearAll(opts), {
        message: 'No copy of your data can be kept before deleting everything. To make room, the previous versions will be removed too, so this cannot be undone. Export a backup first if you may need this data.',
        confirmLabel: 'Delete everything without a copy',
      });
      if (!done) return;
      toast('All demo data deleted.');
    } else if (action === 'restore' && caps.previousVersions) {
      const v = (await data.demo.versions()).find((x) => x.id === btn.dataset.versionId);
      if (!v) throw new Error('That version is no longer available. The list has been refreshed.');
      const ok = await confirmDialog({
        title: 'Restore previous version?',
        message: `Your data will go back to the version saved ${when(v.taken_at)} (${v.reason.toLowerCase()}: ${countsText(v.counts)}). Your current data is saved as a new previous version first, so you can switch back.`,
        confirmLabel: 'Restore',
      });
      if (!ok) return;
      await data.demo.restoreVersion(v.id);
      toast('Previous version restored.');
    }
  } catch (err) {
    toast(err.message, { type: 'error' });
  }
});

// ---- Theme -----------------------------------------------------------------------

on(main, 'change', 'input[name="theme"]', (e, input) => {
  setThemePreference(input.value);
  toast(`Theme set to ${input.value}.`);
});
document.addEventListener('theme:change', (e) => {
  qsa('input[name="theme"]', main).forEach((r) => (r.checked = r.value === e.detail.pref));
});
