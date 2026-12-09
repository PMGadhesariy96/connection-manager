// Small presentational building blocks shared across pages.
// Every function returns SafeHTML (escaped) for use inside html`…`.

import { html } from './dom.js';
import { icon } from './icons.js';
import { initials, avatarTone } from '../core/utilities.js';

export function badge(text, tone = 'neutral', { dot = false, iconName = null } = {}) {
  return html`<span class="badge badge-${tone} ${dot ? 'badge-dot' : ''}">${iconName ? icon(iconName, 'size-3.5') : ''}${text}</span>`;
}

const AVATAR_SIZES = { sm: 'size-8 text-xs', md: 'size-10 text-sm', lg: 'size-14 text-lg' };
export function avatar(name, size = 'md') {
  return html`<span class="grid shrink-0 place-items-center rounded-full font-semibold ${AVATAR_SIZES[size]} ${avatarTone(name)}" aria-hidden="true">${initials(name)}</span>`;
}

export function pageHeader({ title, description = '', actions = '' }) {
  return html`
    <div class="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div class="min-w-0">
        <h1 class="text-2xl font-semibold tracking-tight text-ink sm:text-[28px]">${title}</h1>
        ${description ? html`<p class="mt-1 text-sm text-ink-muted">${description}</p>` : ''}
      </div>
      ${actions ? html`<div class="flex shrink-0 flex-wrap items-center gap-2">${actions}</div>` : ''}
    </div>
  `;
}

export function emptyState({ iconName = 'inbox', title, message = '', action = '' }) {
  return html`
    <div class="flex flex-col items-center px-6 py-14 text-center">
      <div class="mb-4 grid size-12 place-items-center rounded-2xl bg-surface-2 text-ink-subtle ring-1 ring-line">
        ${icon(iconName, 'size-6')}
      </div>
      <h3 class="text-base font-semibold text-ink">${title}</h3>
      ${message ? html`<p class="mt-1 max-w-sm text-sm text-ink-muted">${message}</p>` : ''}
      ${action ? html`<div class="mt-5">${action}</div>` : ''}
    </div>
  `;
}

const STAT_TONES = {
  brand: 'bg-brand-soft text-brand-fg',
  success: 'bg-success-soft text-success-fg',
  warning: 'bg-warning-soft text-warning-fg',
  danger: 'bg-danger-soft text-danger-fg',
  info: 'bg-info-soft text-info-fg',
  neutral: 'bg-surface-3 text-ink-muted',
};

export function statCard({ label, value, iconName, tone = 'brand', hint = '', href = '' }) {
  const inner = html`
    <div class="flex items-start justify-between gap-3">
      <p class="text-sm font-medium text-ink-muted">${label}</p>
      <span class="grid size-9 place-items-center rounded-lg ${STAT_TONES[tone]}">${icon(iconName, 'size-[18px]')}</span>
    </div>
    <p class="mt-3 text-3xl font-semibold tracking-tight text-ink tabular-nums">${value}</p>
    ${hint ? html`<p class="mt-1 text-xs text-ink-subtle">${hint}</p>` : ''}
  `;
  return href
    ? html`<a href="${href}" class="card block p-5 transition hover:border-line-strong hover:shadow-pop">${inner}</a>`
    : html`<div class="card p-5">${inner}</div>`;
}

/** Banner explaining that a feature is simulated in demo mode. */
export function demoNotice(message) {
  return html`
    <div class="flex items-start gap-3 rounded-xl border border-warning/30 bg-warning-soft px-4 py-3 text-sm text-warning-fg">
      ${icon('flask-conical', 'mt-0.5 size-4')}
      <p>${message}</p>
    </div>
  `;
}

/** Placeholder used by pages that are built in a later step. */
export function comingSoon({ step, title, items = [] }) {
  return html`
    <div class="card">
      <div class="flex flex-col items-center px-6 py-14 text-center">
        <div class="mb-4 grid size-12 place-items-center rounded-2xl bg-brand-soft text-brand-fg">${icon('layers', 'size-6')}</div>
        <span class="badge badge-brand mb-3">Planned for Step ${step}</span>
        <h2 class="text-lg font-semibold text-ink">${title}</h2>
        <p class="mt-1 max-w-md text-sm text-ink-muted">This section is not built yet. It will include:</p>
        <ul class="mt-4 grid max-w-md gap-2 text-left text-sm text-ink-muted">
          ${items.map((i) => html`<li class="flex gap-2">${icon('check', 'mt-0.5 size-4 text-success-fg')}<span>${i}</span></li>`)}
        </ul>
      </div>
    </div>
  `;
}

// ---- Pagination ----------------------------------------------------------------------
//
//   const p = paginate(rows, state.page, state.pageSize);
//   html`${p.rows.map(row)} ${pagination(p, { label: 'Contacts pages' })}`
//
// Buttons carry data-page="<n>", the size select carries data-page-size; the
// page wires them up with one delegated listener (see bindPagination).

export const PAGE_SIZES = [10, 25, 50, 100];

/** One page of `rows`. The page number is clamped into range (e.g. after deletes). */
export function paginate(rows, page, size) {
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / size));
  const current = Math.min(Math.max(1, Number(page) || 1), pages);
  const start = (current - 1) * size;
  const end = Math.min(start + size, total);
  return { rows: rows.slice(start, end), page: current, pages, start, end, total, size };
}

/** Page numbers to show, with null for a gap: 1 … 4 5 6 … 20 */
export function pageNumbers(page, pages) {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const keep = new Set([1, pages, page - 1, page, page + 1]);
  if (page <= 3) [2, 3, 4].forEach((n) => keep.add(n));
  if (page >= pages - 2) [pages - 3, pages - 2, pages - 1].forEach((n) => keep.add(n));
  const list = [...keep].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
  return list.flatMap((n, i) => (i && n - list[i - 1] > 1 ? [null, n] : [n]));
}

export function pagination({ page, pages, start, end, total, size }, { label = 'Pagination', sizes = PAGE_SIZES, className = '' } = {}) {
  if (!total) return '';
  // data-focus-key: the target page changes on every click, so focus is kept by role (H8).
  const navBtn = (to, iconName, text, disabled) => html`
    <button type="button" class="btn btn-secondary btn-sm btn-icon" data-page="${to}" data-focus-key="page-${iconName.includes('left') ? 'prev' : 'next'}" aria-label="${text}" title="${text}" ${disabled ? 'disabled' : ''}>${icon(iconName, 'size-4')}</button>`;
  return html`
    <nav class="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 text-sm text-ink-muted ${className}" aria-label="${label}" data-pagination="${label}">
      <div class="flex flex-wrap items-center gap-x-4 gap-y-2">
        <label class="flex items-center gap-2 whitespace-nowrap">
          <span>Rows per page</span>
          <select class="select h-8 w-auto pr-8 pl-2.5 text-[13px]" data-page-size aria-label="Rows per page">
            ${sizes.map((s) => html`<option value="${s}" ${s === size ? 'selected' : ''}>${s}</option>`)}
          </select>
        </label>
        <span class="tabular-nums" data-page-range>${start + 1}-${end} of ${total}</span>
      </div>
      <div class="flex items-center gap-1">
        ${navBtn(page - 1, 'chevron-left', 'Previous page', page <= 1)}
        <span class="px-2 tabular-nums sm:hidden" data-page-status>Page ${page} of ${pages}</span>
        <span class="hidden items-center gap-1 sm:flex">
          ${pageNumbers(page, pages).map((n) => (n === null
            ? html`<span class="w-6 text-center text-ink-subtle" aria-hidden="true">…</span>`
            : html`<button type="button" class="btn btn-sm min-w-8 px-2 tabular-nums ${n === page ? 'btn-primary' : 'btn-ghost'}" data-page="${n}" data-focus-key="page-number-${n}" aria-label="Page ${n}" aria-current="${n === page ? 'page' : 'false'}">${n}</button>`))}
        </span>
        ${navBtn(page + 1, 'chevron-right', 'Next page', page >= pages)}
      </div>
    </nav>`;
}

/**
 * Wires the pagination controls inside `root`.
 * onPage(n) is called with the new page; onSize(size) with the new page size.
 */
export function bindPagination(root, { onPage, onSize }) {
  root.addEventListener('click', (e) => {
    const btn = e.target.closest?.('[data-pagination] [data-page]');
    if (!btn || btn.disabled) return;
    onPage(Number(btn.dataset.page));
  });
  root.addEventListener('change', (e) => {
    const sel = e.target.closest?.('[data-pagination] [data-page-size]');
    if (sel) onSize(Number(sel.value));
  });
}
