// Display helpers for contacts and calls (badges, labels). Pure markup -
// no data access. Shared by the dashboard and later pages.

import { html, telHref } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { badge } from '../ui/components.js';
import { PRIORITIES, labelOf, categoryOptions } from '../domain/constants.js';
import { CALL_OUTCOMES, CALL_STATUS, frequencyLabel, contactFrequency } from '../domain/scheduler.js';
import { formatDate } from '../core/utilities.js';
import { contactPhones } from '../domain/validation.js';

export const categoryLabel = (v) => labelOf(categoryOptions(), v);
export const priorityLabel = (v) => labelOf(PRIORITIES, v);
export const outcomeLabel = (v) => CALL_OUTCOMES[v]?.label ?? v;
export const contactFrequencyLabel = (c) => frequencyLabel(contactFrequency(c));

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function statusText(status, daysUntil) {
  switch (status) {
    case CALL_STATUS.OVERDUE: return `Overdue · ${plural(-daysUntil, 'day')}`;
    case CALL_STATUS.DUE_TODAY: return 'Due today';
    case CALL_STATUS.UPCOMING:
    case CALL_STATUS.SCHEDULED: return daysUntil === 1 ? 'Tomorrow' : `In ${daysUntil} days`;
    default: return 'Not scheduled';
  }
}

export function statusBadge(status, daysUntil) {
  const tone = { overdue: 'danger', due_today: 'warning', upcoming: 'info', scheduled: 'neutral', unscheduled: 'neutral' }[status];
  return html`<span data-status="${status}">${badge(statusText(status, daysUntil), tone, { dot: status !== 'scheduled' && status !== 'unscheduled' })}</span>`;
}

export function priorityBadge(priority) {
  const tone = { high: 'danger', medium: 'brand', low: 'neutral' }[priority] || 'neutral';
  return badge(priorityLabel(priority), tone);
}

export const OUTCOME_STYLE = {
  connected: { tone: 'success', icon: 'phone-call' },
  no_answer: { tone: 'neutral', icon: 'phone-missed' },
  busy: { tone: 'warning', icon: 'phone-off' },
  call_back_required: { tone: 'info', icon: 'repeat' },
};

export function outcomeBadge(outcome) {
  const s = OUTCOME_STYLE[outcome] || { tone: 'neutral', icon: 'phone' };
  return badge(outcomeLabel(outcome), s.tone, { iconName: s.icon });
}

export const dateOrDash = (iso, style = 'medium') => (iso ? formatDate(iso, style) : '-');

/** Small "label: value" row used in detail views. */
export const fact = (label, value) => html`
  <div class="min-w-0">
    <dt class="text-xs font-medium text-ink-subtle">${label}</dt>
    <dd class="mt-0.5 truncate text-sm text-ink">${value}</dd>
  </div>
`;

export const iconText = (name, text) => html`<span class="inline-flex items-center gap-1.5">${icon(name, 'size-3.5 text-ink-subtle')}${text}</span>`;

// ---- Phone numbers and the Call control -----------------------------------------

const PHONE_LABELS = ['Mobile', 'Mobile 2'];

/** The contact's callable numbers: [{ label: 'Mobile' | 'Mobile 2', number, href }]. */
export const phoneChoices = (c) => contactPhones(c)
  .map((number, i) => ({ label: PHONE_LABELS[i], number, href: telHref(number) }))
  .filter((p) => p.href);

/**
 * The Call button/link for a contact. With one number it is a plain tel: link.
 * With two (Mobile and Mobile 2) it opens a small menu that asks which number
 * to call; each choice is a tel: link.
 * @param {object} c          contact
 * @param {object} o
 * @param {string} o.className  classes for the link / button
 * @param {*}      o.content    what the control shows (icon, text)
 * @param {string} o.wrapClass  classes for the menu wrapper (two numbers only)
 */
export function callControl(c, { className = 'btn btn-secondary btn-sm', content = 'Call', wrapClass = 'inline-flex' } = {}) {
  const phones = phoneChoices(c);
  if (!phones.length) return '';
  if (phones.length === 1) {
    return html`<a href="${phones[0].href}" class="${className}" aria-label="Call ${c.full_name}" title="Call" data-call-link>${content}</a>`;
  }
  return html`
    <div class="${wrapClass}" data-dropdown data-call-menu="${c.id}">
      <button type="button" class="${className}" data-dropdown-trigger aria-haspopup="menu" aria-expanded="false" aria-label="Call ${c.full_name}: choose a number" title="Call" data-call-choose>${content}</button>
      <div data-dropdown-menu role="menu" class="menu" aria-label="Which number to call?" hidden>
        <p class="menu-label">Which number?</p>
        ${phones.map((p) => html`<a role="menuitem" class="menu-item" href="${p.href}" data-value="call" data-call-number="${p.label}">
          ${icon('phone', 'size-4 text-ink-subtle')}<span class="flex flex-col"><span class="font-medium tabular-nums">${p.number}</span><span class="text-xs text-ink-subtle">${p.label}</span></span>
        </a>`)}
      </div>
    </div>`;
}

/**
 * The contact's number(s) as plain text (no link - calling is done with the
 * Call control): Mobile (data-phone), then Mobile 2 (data-phone-2) on its own
 * smaller line when there is one. Used in tables and cards.
 */
export function phoneNumbers(c, { className = 'font-medium text-ink tabular-nums' } = {}) {
  const [first, second] = contactPhones(c);
  if (!first) return '';
  return html`<span class="${className}" data-phone>${first}</span>${second
    ? html`<span class="block text-xs text-ink-muted tabular-nums" data-phone-2>${second}</span>`
    : ''}`;
}
