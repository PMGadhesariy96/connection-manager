// "Record a call" - pick a contact, then open the Call Done dialog.
import { html, render, on, qs, uniqueId } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { openModal } from '../ui/modal.js';
import { avatar } from '../ui/components.js';
import { matchesSearch } from '../domain/stats.js';
import { categoryLabel } from './display.js';

export function openRecordCallPicker({ contacts, onPick }) {
  const inputId = uniqueId('pick');
  const sorted = [...contacts].sort((a, b) => a.full_name.localeCompare(b.full_name));
  const m = openModal({
    title: 'Record a call',
    description: 'Who did you call?',
    body: html`
      <label class="sr-only" for="${inputId}">Search contacts</label>
      <div class="relative">
        <span class="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-subtle">${icon('search', 'size-4')}</span>
        <input class="input pl-9" id="${inputId}" type="search" placeholder="Search by name or number…" autocomplete="off" data-pick-search autofocus />
      </div>
      <ul class="mt-3 max-h-80 divide-y divide-line overflow-y-auto rounded-xl border border-line" data-pick-list></ul>
    `,
  });
  const list = qs('[data-pick-list]', m.body);
  const draw = (q = '') => {
    const shown = sorted.filter((c) => matchesSearch(c, q));
    render(list, shown.length
      ? shown.map((c) => html`<li><button type="button" class="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-surface-2 focus-visible:bg-surface-2" data-pick="${c.id}">
          ${avatar(c.full_name, 'sm')}<span class="min-w-0 flex-1"><span class="block truncate text-sm font-medium text-ink">${c.full_name}</span><span class="block text-xs text-ink-muted">${categoryLabel(c.category)} · ${c.mobile_number}</span></span>${icon('chevron-right', 'size-4 text-ink-subtle')}
        </button></li>`)
      : html`<li class="p-4 text-center text-sm text-ink-muted">No contacts match.</li>`);
  };
  draw();
  qs('[data-pick-search]', m.body).addEventListener('input', (e) => draw(e.target.value));
  on(list, 'click', '[data-pick]', (_e, btn) => {
    const c = contacts.find((x) => x.id === btn.dataset.pick);
    m.close('picked');
    setTimeout(() => onPick(c), 0);
  });
  return m;
}
