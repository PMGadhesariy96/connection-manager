// Input validation and normalisation - pure functions shared by the UI
// (inline form errors) and the data layer (which always re-validates).
// Each validator returns { value, errors } where `errors` maps field → message
// and `value` is the cleaned record ready to store.

import { CATEGORIES, PRIORITIES, REMINDER_TYPES, REMINDER_REPEATS, REMINDER_STATUSES, LIMITS, valuesOf, APP_TIME_ZONE, categoryKey } from './constants.js';
import { isValidISODate, normalizeFrequency, CALL_OUTCOMES } from './scheduler.js';
import { isValidTime } from './time.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isUUID = (v) => typeof v === 'string' && UUID_RE.test(v);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export const isValidEmail = (v) => typeof v === 'string' && v.length <= LIMITS.EMAIL && EMAIL_RE.test(v);

const str = (v) => (v == null ? '' : String(v)).trim();
const optStr = (v) => str(v) || null;
const optDate = (v) => str(v) || null;

/** Collapses internal whitespace: '  Rahul   Patel ' → 'Rahul Patel'. */
export const normalizeName = (v) => str(v).replace(/\s+/g, ' ');

/** Digits only (keeps a leading +). '+91 98765-43210' → '+919876543210'. */
export function normalizePhone(v) {
  const s = str(v);
  const digits = s.replace(/\D/g, '');
  return s.startsWith('+') ? `+${digits}` : digits;
}

/** Key used for duplicate detection: last 10 digits, so '+91 98765 43210' == '098765 43210'. */
export const phoneMatchKey = (v) => normalizePhone(v).replace(/\D/g, '').slice(-10);

/** Tidy display form: keeps the user's spacing but removes odd characters. */
export const cleanPhoneForDisplay = (v) => str(v).replace(/[^\d+()\-\s]/g, '').replace(/\s+/g, ' ');

export function normalizeGroups(v) {
  const list = Array.isArray(v) ? v : str(v).split(',');
  const seen = new Set();
  const out = [];
  for (const g of list) {
    const name = normalizeName(g);
    const key = name.toLowerCase();
    if (name && !seen.has(key)) {
      seen.add(key);
      out.push(name);
    }
  }
  return out;
}

// ---- Contacts --------------------------------------------------------------

/** Error message for a phone number (already cleaned for display), or '' if it is valid. */
function phoneError(cleaned, raw) {
  const digits = normalizePhone(cleaned).replace(/\D/g, '');
  if (!cleaned) return 'Enter a mobile number.';
  // A number turned into "9.19876543E+11" by a spreadsheet has lost digits - never store it.
  if (/^\d+(\.\d+)?e\+?\d+$/i.test(str(raw))) {
    return 'This number was changed by a spreadsheet (for example 9.19E+11). Format the column as text and export again.';
  }
  if (cleaned.indexOf('+') > 0) return 'A + sign is only allowed at the start of the number.';
  if (digits.length < LIMITS.PHONE_DIGITS_MIN || digits.length > LIMITS.PHONE_DIGITS_MAX) {
    return `Enter a valid phone number (${LIMITS.PHONE_DIGITS_MIN}–${LIMITS.PHONE_DIGITS_MAX} digits).`;
  }
  return '';
}

/** The contact's phone numbers: Mobile first, then Mobile 2 when there is one. */
export const contactPhones = (c) => [c?.mobile_number, c?.mobile_number_2].filter((n) => str(n));

/**
 * @param {object} input  raw form/API values
 * @param {object} opts   { today: 'YYYY-MM-DD', categories: allowed [{ value, label }] - built-in
 *                        only unless the caller passes categoryOptions(user's own categories) }
 */
export function validateContact(input, { today, categories = CATEGORIES }) {
  const errors = {};
  const value = {
    full_name: normalizeName(input.full_name),
    mobile_number: cleanPhoneForDisplay(input.mobile_number),
    mobile_number_2: cleanPhoneForDisplay(input.mobile_number_2) || null,
    email: optStr(input.email)?.toLowerCase() ?? null,
    category: str(input.category).toLowerCase(),
    priority: str(input.priority).toLowerCase(),
    call_frequency_value: input.call_frequency_value,
    call_frequency_unit: str(input.call_frequency_unit).toLowerCase(),
    last_call_date: optDate(input.last_call_date),
    next_call_date: optDate(input.next_call_date),
    birthday: optDate(input.birthday),
    groups: normalizeGroups(input.groups ?? []),
    notes: str(input.notes),
  };

  if (!value.full_name) errors.full_name = 'Enter a name.';
  else if (value.full_name.length > LIMITS.NAME) errors.full_name = `Name must be ${LIMITS.NAME} characters or fewer.`;

  const mobileError = phoneError(value.mobile_number, input.mobile_number);
  if (mobileError) errors.mobile_number = mobileError;
  // Mobile 2 (optional): a second number for the same person.
  if (!value.mobile_number_2 && str(input.mobile_number_2)) errors.mobile_number_2 = 'Enter a valid phone number, or leave Mobile 2 empty.';
  else if (value.mobile_number_2) {
    const err2 = phoneError(value.mobile_number_2, input.mobile_number_2);
    if (err2) errors.mobile_number_2 = err2;
    else if (!mobileError && phoneMatchKey(value.mobile_number_2) === phoneMatchKey(value.mobile_number)) {
      errors.mobile_number_2 = 'Mobile 2 is the same as the mobile number. Enter a different number, or leave it empty.';
    }
  }

  if (value.email && !isValidEmail(value.email)) errors.email = 'Enter a valid email address, or leave it empty.';
  // A value that is not in the list (e.g. "Job" typed in a spreadsheet) is named in the message.
  const notInList = (what, list, typed) => `Choose a ${what}: "${typed}" is not one of ${list.map((o) => o.label).join(', ')}.`;
  // A typed label ("Job", " job ") matches its category the same way as a built-in one.
  value.category = categoryKey(value.category);
  if (!valuesOf(categories).includes(value.category)) {
    errors.category = value.category ? `${notInList('category', categories, str(input.category))} To use it, add it first in Settings › Categories.` : 'Choose a category.';
  }
  if (!valuesOf(PRIORITIES).includes(value.priority)) errors.priority = value.priority ? notInList('priority', PRIORITIES, str(input.priority)) : 'Choose a priority.';

  try {
    const f = normalizeFrequency({ value: value.call_frequency_value, unit: value.call_frequency_unit });
    value.call_frequency_value = f.value;
    value.call_frequency_unit = f.unit;
  } catch (err) {
    errors.call_frequency_value = err.message;
  }

  if (value.last_call_date) {
    if (!isValidISODate(value.last_call_date)) errors.last_call_date = 'Enter a valid date.';
    else if (value.last_call_date > today) errors.last_call_date = 'Last call date cannot be in the future.';
  }
  if (value.next_call_date && !isValidISODate(value.next_call_date)) errors.next_call_date = 'Enter a valid date.';
  if (value.birthday) {
    if (!isValidISODate(value.birthday)) errors.birthday = 'Enter a valid date.';
    else if (value.birthday > today) errors.birthday = 'Birthday cannot be in the future.';
  }

  if (value.groups.length > LIMITS.GROUPS_PER_CONTACT) errors.groups = `Use at most ${LIMITS.GROUPS_PER_CONTACT} groups.`;
  else if (value.groups.some((g) => g.length > LIMITS.GROUP_NAME)) errors.groups = `Group names must be ${LIMITS.GROUP_NAME} characters or fewer.`;

  if (value.notes.length > LIMITS.NOTES) errors.notes = `Notes must be ${LIMITS.NOTES} characters or fewer.`;

  return { value, errors };
}

/**
 * Finds existing contacts that look like the same person:
 * same phone number (last 10 digits) or same name (case-insensitive).
 * @returns {Array<{ contact, reasons: string[] }>}
 */
export function findDuplicateContacts(candidate, contacts, { excludeId = null } = {}) {
  const key = phoneMatchKey(candidate.mobile_number);
  const name = normalizeName(candidate.full_name).toLowerCase();
  const out = [];
  for (const c of contacts) {
    if (c.id === excludeId) continue;
    const reasons = [];
    if (key.length >= LIMITS.PHONE_DIGITS_MIN && phoneMatchKey(c.mobile_number) === key) reasons.push('same mobile number');
    if (name && normalizeName(c.full_name).toLowerCase() === name) reasons.push('same name');
    if (reasons.length) out.push({ contact: c, reasons });
  }
  return out;
}

/**
 * The same rule as findDuplicateContacts, for many look-ups (CSV import):
 * an index built once, so each look-up is fast. find() returns the first
 * matching contact (in the order added) with its reasons, or null.
 * classify() sorts a candidate for CSV import:
 *   'duplicate' - a contact with the same name AND the same mobile number (skipped)
 *   'possible'  - only the name or only the number matches (the user may import it)
 *   null        - no match
 */
export function duplicateIndex(contacts = []) {
  const byPhone = new Map(); // phone key → every entry with that number
  const byName = new Map();
  let n = 0;
  const add = (c) => {
    const entry = { c, order: n++, name: normalizeName(c.full_name).toLowerCase() };
    const key = phoneMatchKey(c.mobile_number);
    if (key.length >= LIMITS.PHONE_DIGITS_MIN) byPhone.set(key, [...(byPhone.get(key) || []), entry]);
    if (entry.name && !byName.has(entry.name)) byName.set(entry.name, entry);
  };
  contacts.forEach(add);
  const find = (candidate) => {
    const key = phoneMatchKey(candidate.mobile_number);
    const p = key.length >= LIMITS.PHONE_DIGITS_MIN ? byPhone.get(key)?.[0] : undefined;
    const name = normalizeName(candidate.full_name).toLowerCase();
    const m = name ? byName.get(name) : undefined;
    const first = p && m ? (p.order <= m.order ? p : m) : p || m;
    if (!first) return null;
    return findDuplicateContacts(candidate, [first.c])[0];
  };
  const classify = (candidate) => {
    const key = phoneMatchKey(candidate.mobile_number);
    const name = normalizeName(candidate.full_name).toLowerCase();
    const exact = key.length >= LIMITS.PHONE_DIGITS_MIN && name ? (byPhone.get(key) || []).find((e) => e.name === name) : null;
    if (exact) return { kind: 'duplicate', ...findDuplicateContacts(candidate, [exact.c])[0] };
    const partial = find(candidate);
    return partial ? { kind: 'possible', ...partial } : null;
  };
  return { add, find, classify };
}

// ---- Calls ------------------------------------------------------------------

export function validateCallInput(input, { today }) {
  const errors = {};
  const value = {
    contact_id: str(input.contact_id),
    call_date: str(input.call_date),
    call_time: str(input.call_time) || null,
    outcome: str(input.outcome),
    notes: str(input.notes),
    follow_up_date: optDate(input.follow_up_date),
  };
  if (!isUUID(value.contact_id)) errors.contact_id = 'Choose a contact.';
  if (!isValidISODate(value.call_date)) errors.call_date = 'Enter the date of the call.';
  else if (value.call_date > today) errors.call_date = 'A call cannot be recorded with a future date.';
  if (value.call_time && !isValidTime(value.call_time)) errors.call_time = 'Enter a valid time (HH:MM).';
  if (!CALL_OUTCOMES[value.outcome]) errors.outcome = 'Choose the call outcome.';
  if (value.notes.length > LIMITS.CALL_NOTES) errors.notes = `Notes must be ${LIMITS.CALL_NOTES} characters or fewer.`;
  if (value.follow_up_date) {
    if (!isValidISODate(value.follow_up_date)) errors.follow_up_date = 'Enter a valid follow-up date.';
    else if (isValidISODate(value.call_date) && value.follow_up_date < value.call_date) errors.follow_up_date = 'Follow-up date must be on or after the call date.';
    else if (value.follow_up_date < today) errors.follow_up_date = 'Choose today or a later date for the follow-up.';
    else if (value.follow_up_date > `${Number(today.slice(0, 4)) + 5}${today.slice(4)}`) errors.follow_up_date = 'Choose a follow-up date within the next 5 years.';
  }
  return { value, errors };
}

// ---- Reminders ----------------------------------------------------------------

export function validateReminder(input) {
  const errors = {};
  const value = {
    contact_id: optStr(input.contact_id),
    type: str(input.type) || 'custom',
    title: normalizeName(input.title),
    notes: str(input.notes),
    due_date: str(input.due_date),
    repeat: str(input.repeat) || 'none',
    status: str(input.status) || 'pending',
    snoozed_from: optDate(input.snoozed_from),
  };
  if (value.contact_id && !isUUID(value.contact_id)) errors.contact_id = 'Invalid contact.';
  if (!valuesOf(REMINDER_TYPES).includes(value.type)) errors.type = 'Choose a reminder type.';
  if (!value.title) errors.title = 'Enter a title.';
  else if (value.title.length > LIMITS.TITLE) errors.title = `Title must be ${LIMITS.TITLE} characters or fewer.`;
  if (!isValidISODate(value.due_date)) errors.due_date = 'Enter a valid date.';
  if (value.snoozed_from && !isValidISODate(value.snoozed_from)) errors.snoozed_from = 'Invalid original date.';
  if (value.type === 'follow_up' && !value.contact_id) errors.contact_id = 'Choose who to follow up with.';
  if (value.type === 'birthday' && !value.contact_id) errors.contact_id = 'A birthday reminder needs a contact.';
  if (!REMINDER_REPEATS.includes(value.repeat)) errors.repeat = 'Invalid repeat option.';
  if (!REMINDER_STATUSES.includes(value.status)) errors.status = 'Invalid status.';
  if (value.notes.length > LIMITS.NOTES) errors.notes = `Notes must be ${LIMITS.NOTES} characters or fewer.`;
  return { value, errors };
}

// ---- Settings -------------------------------------------------------------------

export function validateSettings(input) {
  const errors = {};
  const value = { ...input };
  if ('display_name' in input) {
    value.display_name = normalizeName(input.display_name);
    if (value.display_name.length > LIMITS.NAME) errors.display_name = `Name must be ${LIMITS.NAME} characters or fewer.`;
  }
  // India only: the time zone is fixed and cannot be changed.
  if ('timezone' in input && input.timezone !== APP_TIME_ZONE) errors.timezone = 'Connection Manager uses India Standard Time (Asia/Kolkata) only.';
  if ('default_frequency_value' in input || 'default_frequency_unit' in input) {
    try {
      const f = normalizeFrequency({ value: input.default_frequency_value, unit: input.default_frequency_unit });
      value.default_frequency_value = f.value;
      value.default_frequency_unit = f.unit;
    } catch (err) {
      errors.default_frequency_value = err.message;
    }
  }
  if ('upcoming_window_days' in input) {
    const n = Number(input.upcoming_window_days);
    if (!Number.isInteger(n) || n < 1 || n > 60) errors.upcoming_window_days = 'Choose between 1 and 60 days.';
    else value.upcoming_window_days = n;
  }
  if ('reminder_time' in input && !isValidTime(input.reminder_time)) errors.reminder_time = 'Enter a valid time (HH:MM).';
  if ('reminder_upcoming_days' in input) {
    const n = Number(input.reminder_upcoming_days);
    if (!Number.isInteger(n) || n < 1 || n > 60) errors.reminder_upcoming_days = 'Choose between 1 and 60 days.';
    else value.reminder_upcoming_days = n;
  }
  for (const k of ['notifications_enabled', 'daily_summary_enabled', 'notify_reminders']) {
    if (k in input) value[k] = Boolean(input[k]);
  }
  if ('custom_categories' in input) {
    const { value: list, error } = normalizeCustomCategories(input.custom_categories);
    if (error) errors.custom_categories = error;
    else value.custom_categories = list;
  }
  return { value, errors };
}

/**
 * Your own categories (labels). Names are tidied (spaces collapsed); a name may
 * not repeat (case ignored) or be the same as a built-in category.
 * @returns {{ value: string[], error: string }}
 */
export function normalizeCustomCategories(input) {
  if (!Array.isArray(input)) return { value: [], error: 'Categories must be a list of names.' };
  const builtIn = new Set(valuesOf(CATEGORIES));
  const seen = new Set();
  const out = [];
  for (const raw of input) {
    const label = normalizeName(raw);
    if (!label) return { value: out, error: 'Enter a category name.' };
    if (label.length > LIMITS.CATEGORY_NAME) return { value: out, error: `Category names must be ${LIMITS.CATEGORY_NAME} characters or fewer.` };
    const key = categoryKey(label);
    if (builtIn.has(key)) return { value: out, error: `"${label}" is already a category.` };
    if (seen.has(key)) return { value: out, error: `"${label}" is already in your categories.` };
    seen.add(key);
    out.push(label);
  }
  if (out.length > LIMITS.CUSTOM_CATEGORIES) return { value: out, error: `Use at most ${LIMITS.CUSTOM_CATEGORIES} categories of your own.` };
  return { value: out, error: '' };
}

// ---- Accounts (demo auth) --------------------------------------------------------

export const PASSWORD_MIN = 8;

export function validateRegistration({ full_name, email, password, confirm_password }) {
  const errors = {};
  const value = { full_name: normalizeName(full_name), email: str(email).toLowerCase() };
  if (!value.full_name) errors.full_name = 'Enter your name.';
  else if (value.full_name.length > LIMITS.NAME) errors.full_name = `Name must be ${LIMITS.NAME} characters or fewer.`;
  if (!value.email) errors.email = 'Enter your email address.';
  else if (!isValidEmail(value.email)) errors.email = 'Enter a valid email address.';
  const pw = String(password ?? '');
  if (!pw) errors.password = 'Choose a password.';
  else if (pw.length < PASSWORD_MIN) errors.password = `Use at least ${PASSWORD_MIN} characters.`;
  if (pw && confirm_password !== undefined && pw !== confirm_password) errors.confirm_password = 'Passwords do not match.';
  return { value, errors };
}

/** 0–4 score for the password-strength meter (guidance only). */
export function passwordStrength(pw) {
  const s = String(pw ?? '');
  if (!s) return 0;
  let score = 0;
  if (s.length >= PASSWORD_MIN) score++;
  if (s.length >= 12) score++;
  if (/[a-z]/.test(s) && /[A-Z]/.test(s)) score++;
  if (/\d/.test(s) && /[^A-Za-z0-9]/.test(s)) score++;
  return Math.min(4, score);
}

export function validateEmailOnly(email) {
  const value = { email: str(email).toLowerCase() };
  const errors = {};
  if (!value.email) errors.email = 'Enter your email address.';
  else if (!isValidEmail(value.email)) errors.email = 'Enter a valid email address.';
  return { value, errors };
}
