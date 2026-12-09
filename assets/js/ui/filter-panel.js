// "Filters" button → dialog with the filter dropdowns → removable chips.
// Shared by Contacts and Call History.
//
//   filterButton(activeCount)                 the toolbar button (data-action="open-filters")
//   openFilterDialog({ fields, values, onApply })
//   filterChips(chips)                        chips with an × each (data-remove-filter="<key>")
//
// The dropdowns live in a dialog and nothing changes until "Apply filters", so
// browsing the options with the keyboard never re-renders the page.

import { html } from './dom.js';
import { icon } from './icons.js';
import { openModal } from './modal.js';
import { getFormValues } from './forms.js';

/** Toolbar button; shows how many dialog filters are applied. */
export function filterButton(activeCount = 0) {
  return html`
    <button type="button" class="btn btn-secondary shrink-0" data-action="open-filters" aria-haspopup="dialog"
      aria-label="Filters${activeCount ? `, ${activeCount} applied` : ''}">
      ${icon('sliders-horizontal', 'size-4')}<span>Filters</span>
      ${activeCount ? html`<span class="grid h-5 min-w-5 place-items-center rounded-full bg-brand px-1.5 text-xs font-semibold text-white tabular-nums" data-filter-count>${activeCount}</span>` : ''}
    </button>`;
}

/**
 * @param {object}   p
 * @param {Array}    p.fields   [{ key, label, options: [{ value, label }] }]
 * @param {object}   p.values   current values by key ('' = all)
 * @param {Function} p.onApply  called with { key: value } for every field
 */
export function openFilterDialog({ title = 'Filters', description = '', fields, values, onApply }) {
  const id = (key) => `flt-${key}`;
  const m = openModal({
    title,
    description,
    size: 'md',
    asForm: true,
    body: html`
      <div class="grid gap-4 sm:grid-cols-2" data-filter-fields>
        ${fields.map((f) => {
          const known = f.options.some((o) => o.value === values[f.key]);
          return html`<div>
            <label class="label" for="${id(f.key)}">${f.label}</label>
            <select class="select" id="${id(f.key)}" name="${f.key}" data-filter-field="${f.key}">
              <option value="">All</option>
              ${f.options.map((o) => html`<option value="${o.value}" ${o.value === values[f.key] ? 'selected' : ''}>${o.label}</option>`)}
              ${values[f.key] && !known ? html`<option value="${values[f.key]}" selected>${values[f.key]}</option>` : ''}
            </select>
          </div>`;
        })}
      </div>`,
    footer: html`
      <button type="button" class="btn btn-ghost mr-auto" data-filter-reset>${icon('rotate-ccw', 'size-4')} Reset</button>
      <button type="button" class="btn btn-secondary" data-modal-close>Cancel</button>
      <button type="submit" class="btn btn-primary" data-filter-apply>Apply filters</button>`,
    initialFocus: 'select',
    onSubmit: (_e, form, modal) => {
      const v = getFormValues(form);
      modal.close('applied');
      onApply(Object.fromEntries(fields.map((f) => [f.key, v[f.key] || ''])));
    },
  });
  m.form.querySelector('[data-filter-reset]').addEventListener('click', () => {
    for (const sel of m.form.querySelectorAll('[data-filter-field]')) sel.value = '';
    m.form.querySelector('[data-filter-field]')?.focus();
  });
  return m;
}

/**
 * Active-filter chips, each with an × button, plus "Clear all".
 * @param {Array} chips [{ key, value, label }]
 */
export function filterChips(chips, { clearAll = true } = {}) {
  if (!chips.length) return '';
  return html`
    <div class="flex flex-wrap items-center gap-1.5" role="group" aria-label="Applied filters" data-active-filters>
      ${chips.map((c) => html`
        <span class="inline-flex max-w-full items-center gap-1 rounded-full bg-brand-soft py-1 pr-1 pl-2.5 text-xs font-medium text-brand-fg" data-active-filter="${c.key}" data-value="${c.value}">
          <span class="truncate">${c.label}</span>
          <button type="button" class="grid size-5 shrink-0 place-items-center rounded-full hover:bg-brand/15" data-remove-filter="${c.key}" aria-label="Remove filter ${c.label}" title="Remove filter">${icon('x', 'size-3')}</button>
        </span>`)}
      ${clearAll ? html`<button type="button" class="ml-1 text-xs font-medium text-brand-fg hover:underline" data-action="clear-filters">Clear all</button>` : ''}
    </div>`;
}
