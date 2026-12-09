// Stacked column chart built from plain HTML (no chart library).
//
// Follows the data-viz rules used across the app:
//  - one baseline, columns ≤ 24px wide, 4px rounded data-end, square at the baseline
//  - 2px surface gap between stacked segments (no outlines)
//  - legend always shown for 2+ series; text uses text colours, never series colours
//  - recessive grid (3 lines), integer ticks
//  - every column is focusable and shows a tooltip on hover AND keyboard focus
//  - "Show as table" view with the same numbers
//  - series colours come from validated CSS tokens (light and dark)
//
//   stackedColumns({
//     title: 'Calls per day',
//     buckets: [{ key, label, connected, unanswered, tooltipTitle? }],
//     series: [{ key: 'connected', label: 'Connected', className: 'bg-chart-connected' }, …],
//     labelEvery: (i, n) => boolean,
//     onSelectAttr: 'data-chart-bucket',   // optional: columns become clickable
//   })

import { html } from './dom.js';
import { formatNumber } from '../core/utilities.js';

/** Rounds up to a "nice" axis maximum (1, 2, 4, 5, 10, 20, 40, 50, …). */
export function niceMax(value) {
  if (value <= 4) return 4;
  const pow = 10 ** Math.floor(Math.log10(value));
  for (const m of [1, 2, 4, 5, 10]) if (m * pow >= value) return m * pow;
  return 10 * pow;
}

export function stackedColumns({ title, buckets, series, labelEvery = () => true, onSelectAttr = null, emptyText = 'No calls in this period.' }) {
  const totals = buckets.map((b) => series.reduce((s, x) => s + (b[x.key] || 0), 0));
  const grand = totals.reduce((a, b) => a + b, 0);
  const max = niceMax(Math.max(1, ...totals));
  const ticks = [max, max / 2, 0];
  const seriesTotals = series.map((s) => buckets.reduce((t, b) => t + (b[s.key] || 0), 0));

  const legend = html`
    <ul class="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-ink-muted" data-chart-legend>
      ${series.map((s, i) => html`<li class="flex items-center gap-2"><span class="size-2.5 rounded-sm ${s.className}" aria-hidden="true"></span>${s.label} <span class="font-semibold text-ink tabular-nums">${formatNumber(seriesTotals[i])}</span></li>`)}
    </ul>`;

  const n = buckets.length;
  const columns = buckets.map((b, i) => {
    const total = totals[i];
    const parts = series.map((s) => ({ ...s, value: b[s.key] || 0 })).filter((p) => p.value > 0);
    const summary = `${b.tooltipTitle || b.label}: ${series.map((s) => `${b[s.key] || 0} ${s.label.toLowerCase()}`).join(', ')}`;
    // Tooltip alignment keeps edge tooltips inside the chart. Batch 2.12: by position, not by
    // the first/last 2 columns - with 30 narrow day columns on a phone, a centred tooltip near
    // the edge stuck out past the screen (page scrolled sideways).
    const pos = n > 1 ? i / (n - 1) : 0.5;
    const align = pos < 0.25 ? 'left-0' : pos > 0.75 ? 'right-0' : 'left-1/2 -translate-x-1/2';
    const Tag = onSelectAttr && total ? 'button' : 'div';
    const attrs = onSelectAttr && total ? html`type="button" ${onSelectAttr}="${b.key}"` : html`tabindex="0" role="img"`;
    const inner = html`
      <span class="relative flex h-full w-full max-w-6 flex-col-reverse gap-[2px]" aria-hidden="true">
        ${parts.map((p, j) => html`<span class="block w-full shrink-0 ${p.className} ${j === parts.length - 1 ? 'rounded-t-[4px]' : ''}" style="height: calc(${(p.value / max) * 100}% - ${j === 0 ? 0 : 2}px)"></span>`)}
      </span>
      <span class="pointer-events-none invisible absolute bottom-full z-10 mb-2 w-max max-w-48 rounded-lg border border-line bg-surface px-3 py-2 text-left text-xs shadow-pop group-hover:visible group-focus-visible:visible ${align}" role="tooltip">
        <span class="block font-semibold text-ink">${b.tooltipTitle || b.label}</span>
        ${series.map((s) => html`<span class="mt-0.5 flex items-center gap-1.5 text-ink-muted"><span class="size-2 rounded-sm ${s.className}"></span>${s.label}: <span class="font-medium text-ink tabular-nums">${b[s.key] || 0}</span></span>`)}
      </span>`;
    return Tag === 'button'
      ? html`<button ${attrs} class="group relative flex h-full flex-1 cursor-pointer items-end justify-center rounded-md outline-offset-0 hover:bg-surface-2/70" aria-label="${summary}. Show these calls." data-chart-col="${b.key}">${inner}</button>`
      : html`<div ${attrs} class="group relative flex h-full flex-1 items-end justify-center rounded-md hover:bg-surface-2/70" aria-label="${summary}" data-chart-col="${b.key}">${inner}</div>`;
  });

  return html`
    <figure class="min-w-0" data-chart>
      <figcaption class="mb-3 flex flex-wrap items-center justify-between gap-2">
        <span class="text-sm font-semibold text-ink">${title}</span>
        ${legend}
      </figcaption>
      ${grand === 0
        ? html`<p class="flex h-48 items-center justify-center rounded-xl border border-dashed border-line-strong text-sm text-ink-muted" data-chart-empty>${emptyText}</p>`
        : html`
          <div class="grid grid-cols-[2rem_minmax(0,1fr)] gap-x-2">
            <div class="relative h-48 text-right text-[11px] text-ink-subtle tabular-nums" aria-hidden="true">
              ${ticks.map((t, i) => html`<span class="absolute right-0 -translate-y-1/2" style="top:${(i / (ticks.length - 1)) * 100}%">${t}</span>`)}
            </div>
            <div class="relative h-48">
              ${ticks.map((_, i) => html`<span class="absolute inset-x-0 border-t ${i === ticks.length - 1 ? 'border-line-strong' : 'border-dashed border-line'}" style="top:${(i / (ticks.length - 1)) * 100}%" aria-hidden="true"></span>`)}
              <div class="relative flex h-full items-end gap-px">${columns}</div>
            </div>
            <span></span>
            <div class="mt-1.5 flex gap-px text-[11px] text-ink-subtle" aria-hidden="true">
              ${buckets.map((b, i) => html`<span class="flex min-w-0 flex-1 justify-center overflow-visible whitespace-nowrap">${labelEvery(i, n) ? b.label : ''}</span>`)}
            </div>
          </div>`}
      <details class="mt-3 text-sm" data-chart-table>
        <summary class="inline-flex cursor-pointer items-center gap-1 text-xs font-medium text-brand-fg hover:underline">Show as table</summary>
        <div class="mt-2 max-h-72 overflow-auto rounded-lg border border-line">
          <table class="w-full text-left text-sm">
            <caption class="sr-only">${title}</caption>
            <thead class="sticky top-0 bg-surface-2 text-xs text-ink-subtle"><tr><th scope="col" class="px-3 py-2 font-medium">Period</th>${series.map((s) => html`<th scope="col" class="px-3 py-2 text-right font-medium">${s.label}</th>`)}<th scope="col" class="px-3 py-2 text-right font-medium">Total</th></tr></thead>
            <tbody class="divide-y divide-line">
              ${buckets.map((b, i) => (totals[i] ? html`<tr><th scope="row" class="px-3 py-1.5 font-normal text-ink">${b.tooltipTitle || b.label}</th>${series.map((s) => html`<td class="px-3 py-1.5 text-right tabular-nums">${b[s.key] || 0}</td>`)}<td class="px-3 py-1.5 text-right font-medium tabular-nums">${totals[i]}</td></tr>` : ''))}
            </tbody>
            <tfoot class="border-t border-line-strong font-semibold"><tr><th scope="row" class="px-3 py-2 text-ink">Total</th>${seriesTotals.map((t) => html`<td class="px-3 py-2 text-right tabular-nums">${t}</td>`)}<td class="px-3 py-2 text-right tabular-nums">${grand}</td></tr></tfoot>
          </table>
        </div>
      </details>
    </figure>`;
}
