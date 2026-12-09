// Form helpers: read values, show/clear inline validation errors, and
// button loading states. Errors are linked to inputs via aria-describedby
// so screen readers announce them.

import { html, toElement } from './dom.js';
import { icon } from './icons.js';
import { splitTime12, joinTime12 } from '../core/utilities.js';

/** Returns { name: trimmedValue } for every named control. Checkboxes → boolean. */
export function getFormValues(form) {
  const out = {};
  for (const el of form.elements) {
    if (!el.name || el.disabled) continue;
    if (el.type === 'checkbox') out[el.name] = el.checked;
    else if (el.type === 'radio') {
      if (el.checked) out[el.name] = el.value;
    } else out[el.name] = typeof el.value === 'string' ? el.value.trim() : el.value;
  }
  return out;
}

export function clearFieldErrors(form) {
  form.querySelectorAll('[data-field-error]').forEach((el) => el.remove());
  form.querySelectorAll('[aria-invalid="true"]').forEach((el) => {
    el.removeAttribute('aria-invalid');
    const ids = (el.getAttribute('aria-describedby') || '').split(' ').filter((id) => !id.startsWith('err-'));
    if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
    else el.removeAttribute('aria-describedby');
  });
}

/**
 * Shows errors next to fields. `errors` = { fieldName: 'message' }.
 * Focuses the first invalid field. Returns true if there were errors.
 */
export function showFieldErrors(form, errors) {
  clearFieldErrors(form);
  const names = Object.keys(errors || {});
  let first = null;
  for (const name of names) {
    const input = form.elements[name];
    let el = input instanceof RadioNodeList ? input[0] : input;
    if (!el) continue;
    // A 12-hour time picker submits through a hidden input; flag its hour select instead.
    if (el.type === 'hidden') el = el.closest('[data-time12]')?.querySelector('select') ?? el;
    const id = `err-${name}-${Math.random().toString(36).slice(2, 7)}`;
    el.setAttribute('aria-invalid', 'true');
    el.setAttribute('aria-describedby', `${el.getAttribute('aria-describedby') || ''} ${id}`.trim());
    const msg = toElement(html`<p class="field-error" id="${id}" data-field-error>${icon('circle-alert', 'size-3.5')}${errors[name]}</p>`);
    const anchor = el.closest('[data-field]') || el;
    if (anchor === el) el.after(msg);
    else anchor.append(msg);
    first ||= el;
  }
  first?.focus();
  return names.length > 0;
}

/** Puts a button into a loading state; returns a function that restores it. */
export function setButtonLoading(button, loadingLabel = 'Saving…') {
  const original = button.innerHTML;
  const wasDisabled = button.disabled;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  button.innerHTML = '';
  button.append(toElement(html`<span class="spinner" aria-hidden="true"></span>`), document.createTextNode(loadingLabel));
  return () => {
    button.innerHTML = original;
    button.disabled = wasDisabled;
    button.removeAttribute('aria-busy');
  };
}

// ---- 12-hour time picker ---------------------------------------------------------------
//
// Native <input type="time"> follows the operating system's 12/24-hour setting,
// which the app cannot override. This picker always shows hour (1-12), minute
// and AM/PM, and submits `name` as 'HH:MM' (24-hour) - the format the data
// layer stores - through a hidden input, so the form code is unchanged.

const pad2 = (n) => String(n).padStart(2, '0');

/** `id` goes on the hour select, so <label for="id"> works. `value` is 'HH:MM'. */
export function timeField12({ id, name, value }) {
  const t = splitTime12(value) ?? { hour: 12, minute: 0, period: 'PM' };
  const opt = (v, text, sel) => html`<option value="${v}" ${sel ? 'selected' : ''}>${text}</option>`;
  const cls = 'select min-w-0 flex-1 tabular-nums';
  return html`
    <div class="flex gap-1.5" role="group" aria-label="Time" data-time12>
      <input type="hidden" name="${name}" value="${joinTime12(t.hour, t.minute, t.period)}" data-time12-value />
      <select class="${cls}" id="${id}" aria-label="Hour" data-time12-part="hour">
        ${Array.from({ length: 12 }, (_, i) => opt(i + 1, i + 1, i + 1 === t.hour))}
      </select>
      <select class="${cls}" aria-label="Minute" data-time12-part="minute">
        ${Array.from({ length: 60 }, (_, i) => opt(i, pad2(i), i === t.minute))}
      </select>
      <select class="${cls}" aria-label="AM or PM" data-time12-part="period">
        ${['AM', 'PM'].map((p) => opt(p, p, p === t.period))}
      </select>
    </div>`;
}

/** Sets a picker (found by its hidden input's name inside `form`) to 'HH:MM'. */
export function setTime12(form, name, hhmm) {
  const box = form.elements[name]?.closest('[data-time12]');
  const t = splitTime12(hhmm);
  if (!box || !t) return;
  box.querySelector('[data-time12-part="hour"]').value = String(t.hour);
  box.querySelector('[data-time12-part="minute"]').value = String(t.minute);
  box.querySelector('[data-time12-part="period"]').value = t.period;
  box.querySelector('[data-time12-value]').value = joinTime12(t.hour, t.minute, t.period);
}

// Capture phase, so the hidden value is already updated when the form's own
// input/change listeners run.
if (typeof document !== 'undefined') {
  const sync = (e) => {
    const box = e.target.closest?.('[data-time12]');
    if (!box || !e.target.matches('[data-time12-part]')) return;
    const part = (k) => box.querySelector(`[data-time12-part="${k}"]`).value;
    box.querySelector('[data-time12-value]').value = joinTime12(part('hour'), part('minute'), part('period'));
  };
  document.addEventListener('input', sync, true);
  document.addEventListener('change', sync, true);
}
