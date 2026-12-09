// Add / edit contact dialog. All validation and saving go through the data
// service; the form shows a live "next call" preview from the scheduling
// engine and warns about possible duplicates before saving.
//
// Editing saves only the fields you changed, and only if the contact has not
// changed elsewhere since the form opened (e.g. a call recorded in another
// tab) - so an open form can never overwrite newer data.

import { html, render, qs, uniqueId } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { openModal } from '../ui/modal.js';
import { toast } from '../ui/toast.js';
import { getFormValues, showFieldErrors, clearFieldErrors, setButtonLoading } from '../ui/forms.js';
import { PRIORITIES, LIMITS, categoryOptions, categoryKey } from '../domain/constants.js';
import {
  FREQUENCY_PRESETS, FREQUENCY_UNITS, frequencyPresetKey, presetToFrequency, initialNextCallDate, recalculateNextCallDate,
  isValidFrequency, isValidISODate,
} from '../domain/scheduler.js';
import { formatDate } from '../core/utilities.js';

const field = (id, label, control, { hint = '', optional = false } = {}) => html`
  <div data-field>
    <label class="label" for="${id}">${label}${optional ? html` <span class="font-normal text-ink-subtle">(optional)</span>` : ''}</label>
    ${control}
    ${hint ? html`<p class="hint">${hint}</p>` : ''}
  </div>`;

// The Category list ends with "+ New category…": it opens a small box to add one of
// your own, which is saved to Settings › Categories and selected.
const NEW_CATEGORY = '__new_category__';
const categorySelectOptions = (selected) => html`${options(categoryOptions(), selected)}<option value="${NEW_CATEGORY}">+ New category…</option>`;

const options = (list, selected) => list.map((o) => html`<option value="${o.value}" ${o.value === selected ? 'selected' : ''}>${o.label}</option>`);

/** Reads the form into the shape the data service expects. */
function toInput(v, isEdit) {
  const freq = v.frequency_preset === 'custom'
    ? { value: v.custom_value, unit: v.custom_unit }
    : presetToFrequency(v.frequency_preset) || { value: '', unit: '' };
  const input = {
    full_name: v.full_name,
    mobile_number: v.mobile_number,
    mobile_number_2: v.mobile_number_2,
    email: v.email,
    category: v.category,
    priority: v.priority,
    call_frequency_value: freq.value,
    call_frequency_unit: freq.unit,
    last_call_date: v.last_call_date || null,
    birthday: v.birthday || null,
    groups: v.groups,
    notes: v.notes,
  };
  if (!v.last_call_date && v.first_call_date) input.next_call_date = v.first_call_date;
  if (isEdit && !v.last_call_date && !v.first_call_date) delete input.next_call_date;
  return input;
}

// Labels for the conflict summary (fields as stored on the contact).
const FIELD_LABELS = {
  full_name: 'Name', mobile_number: 'Mobile number', mobile_number_2: 'Mobile 2', email: 'Email', category: 'Category', priority: 'Priority',
  call_frequency_value: 'Call frequency', call_frequency_unit: 'Call frequency', last_call_date: 'Last call date',
  next_call_date: 'Next call date', birthday: 'Birthday', groups: 'Groups', notes: 'Notes',
};
const labelsOf = (keys) => [...new Set(keys.map((k) => FIELD_LABELS[k]).filter(Boolean))];
const shownValue = (contact, key) => {
  if (key === 'call_frequency_value' || key === 'call_frequency_unit') return `every ${contact.call_frequency_value} ${contact.call_frequency_unit}${contact.call_frequency_value === 1 ? '' : 's'}`;
  if (key === 'groups') return (contact.groups || []).join(', ') || 'none';
  if (['last_call_date', 'next_call_date', 'birthday'].includes(key)) return contact[key] ? formatDate(contact[key]) : 'not set';
  const v = contact[key];
  return v === null || v === undefined || v === '' ? 'empty' : String(v).length > 60 ? `${String(v).slice(0, 60)}…` : String(v);
};

/** Fields of `input` that differ from the form's starting values. */
function changedFields(input, initial) {
  const out = {};
  for (const [k, val] of Object.entries(input)) if (JSON.stringify(val ?? null) !== JSON.stringify(initial[k] ?? null)) out[k] = val;
  // The frequency is one setting: send both parts together.
  if ('call_frequency_value' in out || 'call_frequency_unit' in out) Object.assign(out, { call_frequency_value: input.call_frequency_value, call_frequency_unit: input.call_frequency_unit });
  return out;
}

/**
 * @param {object} p
 * @param {object} p.data
 * @param {object|null} p.contact   existing contact to edit, or null to add
 * @param {object} p.settings
 * @param {string} p.today
 * @param {Function} [p.onSaved]    called with the saved contact
 */
export function openContactForm({ data, contact = null, settings, today, onSaved }) {
  const isEdit = Boolean(contact);
  const c = contact || {
    full_name: '', mobile_number: '', mobile_number_2: '', email: '', category: 'friends', priority: 'medium',
    call_frequency_value: settings.default_frequency_value, call_frequency_unit: settings.default_frequency_unit,
    last_call_date: '', next_call_date: '', birthday: '', groups: [], notes: '',
  };
  const preset = frequencyPresetKey({ value: c.call_frequency_value, unit: c.call_frequency_unit });
  const id = (n) => uniqueId(`cf-${n}`);
  const ids = Object.fromEntries(['name', 'mobile', 'mobile2', 'email', 'newcat', 'cat', 'pri', 'freq', 'cval', 'cunit', 'last', 'first', 'bday', 'groups', 'notes'].map((n) => [n, id(n)]));
  let duplicatesAcknowledged = false;
  // The version of the contact the user's edits are based on. After a conflict
  // the user can choose to save their edits on top of the latest version.
  let expectedVersion = contact ? (contact.version ?? 0) : null;

  const m = openModal({
    title: isEdit ? 'Edit contact' : 'Add contact',
    description: isEdit ? '' : 'Who would you like to keep in touch with?',
    size: 'lg',
    asForm: true,
    body: html`
      <div class="grid gap-4 sm:grid-cols-2">
        <div class="sm:col-span-2 empty:hidden" data-conflict></div>
        <div class="sm:col-span-2">${field(ids.name, 'Full name', html`<input class="input" id="${ids.name}" name="full_name" value="${c.full_name}" autocomplete="off" maxlength="100" />`)}</div>
        ${field(ids.mobile, 'Mobile number', html`<input class="input" id="${ids.mobile}" name="mobile_number" type="tel" inputmode="tel" value="${c.mobile_number}" placeholder="+91 98765 43210" autocomplete="off" />`)}
        ${field(ids.mobile2, 'Mobile 2', html`<input class="input" id="${ids.mobile2}" name="mobile_number_2" type="tel" inputmode="tel" value="${c.mobile_number_2 ?? ''}" placeholder="Second number" autocomplete="off" />`, { optional: true, hint: 'With two numbers, Call asks which one to use.' })}
        <div class="sm:col-span-2">${field(ids.email, 'Email', html`<input class="input" id="${ids.email}" name="email" type="email" value="${c.email ?? ''}" autocomplete="off" />`, { optional: true })}</div>
        <div>
          ${field(ids.cat, 'Category', html`<select class="select" id="${ids.cat}" name="category">${categorySelectOptions(c.category)}</select>`)}
          <div class="mt-2 hidden" data-new-category-box>
            <div class="flex items-start gap-2">
              <div class="min-w-0 flex-1" data-field>
                <label class="sr-only" for="${ids.newcat}">New category name</label>
                <input class="input" id="${ids.newcat}" name="new_category" maxlength="${LIMITS.CATEGORY_NAME}" placeholder="New category, e.g. Job" autocomplete="off" />
              </div>
              <button type="button" class="btn btn-secondary" data-add-category>${icon('plus', 'size-4')} Add</button>
            </div>
            <p class="hint">Also added to Settings › Categories.</p>
          </div>
          <p class="hint text-success-fg empty:hidden" aria-live="polite" data-category-added></p>
        </div>
        ${field(ids.pri, 'Priority', html`<select class="select" id="${ids.pri}" name="priority">${options(PRIORITIES, c.priority)}</select>`)}

        <div class="sm:col-span-2 rounded-xl border border-line p-4">
          <p class="mb-3 flex items-center gap-2 text-sm font-semibold text-ink">${icon('calendar-clock', 'size-4 text-brand-fg')} Call schedule</p>
          <div class="grid gap-4 sm:grid-cols-2">
            <div class="sm:col-span-2">
              ${field(ids.freq, 'Call frequency', html`
                <select class="select" id="${ids.freq}" name="frequency_preset">
                  ${FREQUENCY_PRESETS.map((p) => html`<option value="${p.key}" ${p.key === preset ? 'selected' : ''}>${p.label}</option>`)}
                  <option value="custom" ${preset === 'custom' ? 'selected' : ''}>Custom…</option>
                </select>`)}
              <div class="mt-3 grid grid-cols-[auto_1fr_1fr] items-center gap-2 ${preset === 'custom' ? '' : 'hidden'}" data-custom-frequency data-field>
                <span class="text-sm text-ink-muted">Every</span>
                <input class="input" id="${ids.cval}" name="custom_value" type="number" min="1" step="1" inputmode="numeric" value="${preset === 'custom' ? c.call_frequency_value : 10}" aria-label="Custom frequency number" />
                <select class="select" id="${ids.cunit}" name="custom_unit" aria-label="Custom frequency unit">
                  ${FREQUENCY_UNITS.map((u) => html`<option value="${u}" ${(preset === 'custom' ? c.call_frequency_unit : 'day') === u ? 'selected' : ''}>${u}s</option>`)}
                </select>
              </div>
            </div>
            ${field(ids.last, 'Last call date', html`<input class="input" id="${ids.last}" name="last_call_date" type="date" value="${c.last_call_date ?? ''}" max="${today}" />`, { optional: true, hint: 'When you last actually spoke.' })}
            <div data-first-call>${field(ids.first, 'First call on', html`<input class="input" id="${ids.first}" name="first_call_date" type="date" value="${isEdit ? (c.last_call_date ? '' : c.next_call_date ?? '') : today}" />`, { hint: 'Used only if there is no last call date.' })}</div>
          </div>
          <p class="mt-4 flex items-center gap-2 rounded-lg bg-surface-2 px-3 py-2 text-sm text-ink-muted" aria-live="polite" data-next-preview></p>
        </div>

        ${field(ids.bday, 'Birthday', html`<input class="input" id="${ids.bday}" name="birthday" type="date" value="${c.birthday ?? ''}" max="${today}" />`, { optional: true })}
        ${field(ids.groups, 'Groups', html`<input class="input" id="${ids.groups}" name="groups" value="${(c.groups || []).join(', ')}" placeholder="e.g. College, Clients" />`, { optional: true, hint: 'Separate with commas.' })}
        <div class="sm:col-span-2">${field(ids.notes, 'Notes', html`<textarea class="textarea" id="${ids.notes}" name="notes" rows="3">${c.notes ?? ''}</textarea>`, { optional: true })}</div>
        <div class="sm:col-span-2" data-duplicates aria-live="polite"></div>
      </div>
    `,
    footer: html`
      <button type="button" class="btn btn-secondary" data-modal-close>Cancel</button>
      <button type="submit" class="btn btn-primary" data-save>${icon('check', 'size-4')} ${isEdit ? 'Save changes' : 'Add contact'}</button>
    `,
    onSubmit: async (_e, form, modal) => {
      clearFieldErrors(form);
      render(qs('[data-conflict]', form), '');
      // "+ New category…" still open: add the typed name first (or ask for one).
      if (getFormValues(form).category === NEW_CATEGORY && !(await addCategory())) return;
      const v = getFormValues(form);
      const input = toInput(v, isEdit);
      const saveBtn = form.querySelector('[data-save]');
      const patch = isEdit ? changedFields(input, initialInput) : input;
      if (isEdit && !Object.keys(patch).length) {
        modal.close('unchanged');
        toast('No changes to save.', { type: 'info' });
        return;
      }
      // On edit, check for duplicates only when the name or mobile number changed.
      const identityChanged = !isEdit || 'full_name' in patch || 'mobile_number' in patch;
      if (!duplicatesAcknowledged && identityChanged) {
        let dups;
        try {
          dups = await data.contacts.findDuplicates(input, { excludeId: contact?.id });
        } catch (err) {
          // Batch 2.12: e.g. offline in Supabase mode - say so; the form keeps what was typed.
          toast(err.message, { type: 'error' });
          return;
        }
        if (dups.length) {
          duplicatesAcknowledged = true;
          render(qs('[data-duplicates]', form), html`
            <div class="rounded-xl border border-warning/30 bg-warning-soft p-4 text-sm text-warning-fg" role="alert" data-duplicate-warning>
              <p class="flex items-center gap-2 font-semibold">${icon('triangle-alert', 'size-4')} This may be someone you already have</p>
              <ul class="mt-2 space-y-1">${dups.map((d) => html`<li>${d.contact.full_name} · ${d.contact.mobile_number} <span class="opacity-80">(${d.reasons.join(', ')})</span></li>`)}</ul>
              <p class="mt-2">Check the details, or select <strong>Save anyway</strong> to keep both.</p>
            </div>`);
          render(saveBtn, html`${icon('check', 'size-4')} Save anyway`);
          return;
        }
      }
      const restore = setButtonLoading(saveBtn, 'Saving…');
      try {
        const saved = isEdit
          ? await data.contacts.update(contact.id, patch, { expectedVersion })
          : await data.contacts.create(input);
        modal.close('saved');
        toast(isEdit ? `${saved.full_name} updated.` : `${saved.full_name} added. Next call ${formatDate(saved.next_call_date)}.`);
        onSaved?.(saved);
      } catch (err) {
        restore();
        if (err.code === 'conflict') await showConflict(patch);
        else if (err.fieldErrors) {
          // Map service field names onto form fields.
          const fe = { ...err.fieldErrors };
          if (fe.call_frequency_value) fe[v.frequency_preset === 'custom' ? 'custom_value' : 'frequency_preset'] = fe.call_frequency_value;
          delete fe.call_frequency_value;
          showFieldErrors(form, fe);
        } else toast(err.message, { type: 'error' });
      }
    },
  });

  const form = m.form;
  const initialInput = toInput(getFormValues(form), isEdit);

  /**
   * The contact changed elsewhere while the form was open. Nothing was saved and
   * the user's typed edits stay in the form. They can save their edits on top of
   * the latest version (after seeing what changed), or discard them and reload.
   */
  async function showConflict(patch) {
    const box = qs('[data-conflict]', form);
    let latest = null;
    try {
      latest = await data.contacts.get(contact.id);
    } catch {
      latest = null; // deleted elsewhere
    }
    const mine = labelsOf(Object.keys(patch));
    if (!latest) {
      render(box, html`
        <div class="rounded-xl border border-danger/30 bg-danger-soft p-4 text-sm text-danger-fg" role="alert" tabindex="-1" data-conflict-panel="deleted">
          <p class="font-semibold">This contact was deleted somewhere else</p>
          <p class="mt-1">Your edits were not saved. They are still in the form, so you can copy anything you need before closing it.</p>
        </div>`);
      qs('[data-conflict-panel]', box).focus();
      return;
    }
    const elsewhere = Object.keys(FIELD_LABELS).filter((k) => JSON.stringify(latest[k] ?? null) !== JSON.stringify(contact[k] ?? null));
    const elsewhereLabels = labelsOf(elsewhere);
    const both = mine.filter((l) => elsewhereLabels.includes(l));
    render(box, html`
      <div class="rounded-xl border border-warning/30 bg-warning-soft p-4 text-sm text-warning-fg" role="alert" tabindex="-1" data-conflict-panel="changed">
        <p class="flex items-center gap-2 font-semibold">${icon('triangle-alert', 'size-4')} ${contact.full_name} changed while you were editing</p>
        <p class="mt-1">Nothing was saved. Your edits are still in the form.</p>
        ${elsewhere.length ? html`
          <p class="mt-2 font-medium">Changed somewhere else:</p>
          <ul class="mt-1 list-disc space-y-0.5 ps-5" data-changed-elsewhere>
            ${[...new Set(elsewhere.map((k) => (k.startsWith('call_frequency') ? 'call_frequency_value' : k)))].map((k) => html`<li>${FIELD_LABELS[k]}: now <strong>${shownValue(latest, k)}</strong></li>`)}
          </ul>` : ''}
        <p class="mt-2"><span class="font-medium">Your edits:</span> <span data-my-edits>${mine.join(', ') || 'none'}</span>.</p>
        ${both.length ? html`<p class="mt-2" data-conflict-overlap>You both changed <strong>${both.join(', ')}</strong>. Saving your edits will use your values for these.</p>` : ''}
        <div class="mt-3 flex flex-wrap gap-2">
          <button type="button" class="btn btn-primary btn-sm" data-conflict-action="retry">${icon('check', 'size-4')} Save my edits on the latest version</button>
          <button type="button" class="btn btn-secondary btn-sm" data-conflict-action="reload">${icon('rotate-ccw', 'size-4')} Discard my edits and load the latest</button>
        </div>
      </div>`);
    box.onclick = async (e) => {
      const btn = e.target.closest('[data-conflict-action]');
      if (!btn) return;
      if (btn.dataset.conflictAction === 'retry') {
        expectedVersion = latest.version ?? 0; // the user has reviewed the newer version
        form.requestSubmit();
      } else {
        m.close('reload');
        openContactForm({ data, contact: latest, settings, today, onSaved });
      }
    };
    qs('[data-conflict-panel]', box).focus();
  }

  const update = () => {
    const v = getFormValues(form);
    qs('[data-custom-frequency]', form).classList.toggle('hidden', v.frequency_preset !== 'custom');
    qs('[data-first-call]', form).classList.toggle('hidden', Boolean(v.last_call_date));
    const input = toInput(v, isEdit);
    const freq = { value: input.call_frequency_value, unit: input.call_frequency_unit };
    let text = 'Choose a valid frequency to see the next call date.';
    if (isValidFrequency(freq) && (!v.last_call_date || isValidISODate(v.last_call_date))) {
      const next = isEdit
        ? recalculateNextCallDate({ lastCallDate: v.last_call_date || null, frequency: freq, currentNextCallDate: input.next_call_date || contact.next_call_date, today })
        : initialNextCallDate({ lastCallDate: v.last_call_date || null, frequency: freq, today, firstCallDate: v.first_call_date || null });
      text = html`${icon('calendar', 'size-4 text-brand-fg')}<span>Next call: <strong class="text-ink" data-preview-next="${next}">${formatDate(next, 'full')}</strong></span>`;
    }
    render(qs('[data-next-preview]', form), text);
  };
  form.addEventListener('input', (e) => {
    if (['full_name', 'mobile_number'].includes(e.target.name) && duplicatesAcknowledged) {
      duplicatesAcknowledged = false;
      render(qs('[data-duplicates]', form), '');
      render(form.querySelector('[data-save]'), html`${icon('check', 'size-4')} ${isEdit ? 'Save changes' : 'Add contact'}`);
    }
    update();
  });
  form.addEventListener('change', update);

  // ---- "+ New category…" ----
  const catSelect = form.elements.category;
  const newBox = qs('[data-new-category-box]', form);
  const newInput = form.elements.new_category;
  catSelect.addEventListener('change', () => {
    const adding = catSelect.value === NEW_CATEGORY;
    newBox.classList.toggle('hidden', !adding);
    if (adding) newInput.focus();
  });
  // Enter in the name box adds the category (it does not save the contact).
  newInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    addCategory();
  });
  qs('[data-add-category]', form).addEventListener('click', () => addCategory());

  /** Saves the typed category to Settings › Categories and selects it. @returns {Promise<boolean>} */
  async function addCategory() {
    clearFieldErrors(newBox);
    render(qs('[data-category-added]', form), '');
    const name = String(newInput.value ?? '').trim().replace(/\s+/g, ' ');
    if (!name) {
      showFieldErrors(form, { new_category: 'Enter a category name, or choose one from the list.' });
      return false;
    }
    const existing = categoryOptions().find((o) => o.value === categoryKey(name));
    if (!existing) {
      const btn = qs('[data-add-category]', form);
      const restore = setButtonLoading(btn, 'Adding…');
      try {
        const current = (await data.settings.get()).custom_categories || [];
        await data.settings.update({ custom_categories: [...current, name] });
      } catch (err) {
        restore();
        if (err.fieldErrors?.custom_categories) showFieldErrors(form, { new_category: err.fieldErrors.custom_categories });
        else toast(err.message, { type: 'error' });
        return false;
      }
      restore();
      // Said here, not in a toast: a toast would cover the dialog's Save button.
      render(qs('[data-category-added]', form), html`${icon('check', 'size-3.5 inline')} "${name}" added to your categories (Settings › Categories).`);
    }
    // An existing name (e.g. "family") is simply selected.
    const key = existing ? existing.value : categoryKey(name);
    render(catSelect, categorySelectOptions(key));
    catSelect.value = key;
    newInput.value = '';
    newBox.classList.add('hidden');
    catSelect.focus();
    update();
    return true;
  }
  update();
  return m;
}
