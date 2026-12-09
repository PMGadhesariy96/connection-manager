// ============================================================================
// Smart Call Scheduling Engine
// ============================================================================
//
// Pure functions only - no DOM, no storage, no network. The same module is
// used by the browser and by the automated tests (tests/unit/), and it stays
// unchanged when the app moves to Supabase in Phase 2.
//
// CORE RULE
//   Next Call Date = ACTUAL successful call date + the contact's frequency.
//   The previously scheduled date is never used to calculate the next one.
//
// DATE REPRESENTATION
//   All calendar dates are ISO strings 'YYYY-MM-DD' (no time, no zone) -
//   the same format as a PostgreSQL `date` column. Arithmetic is done on
//   year/month/day numbers (or UTC day counts), so the machine's time zone
//   and daylight-saving changes can never shift a date by one day.
//   Only `todayISO()` / `toLocalISODate()` look at a time zone, and they
//   take it explicitly.
//
// MONTH ARITHMETIC
//   Adding months keeps the day of the month, clamped to the last valid day:
//     2027-01-31 + 1 month  → 2027-02-28
//     2028-01-31 + 1 month  → 2028-02-29 (leap year)
//     2027-01-31 + 2 months → 2027-03-31 (always computed from the original date)
//     2028-02-29 + 12 months → 2029-02-28
// ============================================================================

import { APP_TIME_ZONE } from './constants.js';

const MS_PER_DAY = 86_400_000;
const MIN_YEAR = 1900;
const MAX_YEAR = 2999;

// ---- Reference data --------------------------------------------------------

/** Units a frequency can be expressed in. */
export const FREQUENCY_UNITS = Object.freeze(['day', 'week', 'month', 'year']);

/** Upper limits keep custom values sensible (≈10 years). */
const UNIT_LIMITS = Object.freeze({ day: 3650, week: 520, month: 120, year: 10 });

/** The standard frequencies offered in the UI. Anything else is "custom". */
export const FREQUENCY_PRESETS = Object.freeze([
  Object.freeze({ key: '1w', label: 'Weekly', value: 1, unit: 'week' }),
  Object.freeze({ key: '15d', label: 'Every 15 days', value: 15, unit: 'day' }),
  Object.freeze({ key: '1m', label: 'Every month', value: 1, unit: 'month' }),
  Object.freeze({ key: '2m', label: 'Every 2 months', value: 2, unit: 'month' }),
  Object.freeze({ key: '3m', label: 'Every 3 months', value: 3, unit: 'month' }),
  Object.freeze({ key: '6m', label: 'Every 6 months', value: 6, unit: 'month' }),
  Object.freeze({ key: '12m', label: 'Every 12 months', value: 12, unit: 'month' }),
]);

/**
 * Call outcomes. Only a connected conversation resets the regular
 * relationship schedule; the others are logged in history and may create a
 * follow-up reminder, but leave Last/Next Call Date untouched.
 */
export const CALL_OUTCOMES = Object.freeze({
  connected: Object.freeze({ label: 'Connected', resetsSchedule: true }),
  no_answer: Object.freeze({ label: 'No answer', resetsSchedule: false }),
  busy: Object.freeze({ label: 'Busy', resetsSchedule: false }),
  call_back_required: Object.freeze({ label: 'Call back required', resetsSchedule: false }),
});

export const PRIORITY_RANK = Object.freeze({ high: 0, medium: 1, low: 2 });

/** Status of a contact's next call relative to today. */
export const CALL_STATUS = Object.freeze({
  OVERDUE: 'overdue',
  DUE_TODAY: 'due_today',
  UPCOMING: 'upcoming', // within the "upcoming" window after today (default 1 day = tomorrow)
  SCHEDULED: 'scheduled', // further in the future
  UNSCHEDULED: 'unscheduled', // no next call date
});

// ---- Calendar primitives ---------------------------------------------------

export function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** month is 1–12. */
export function daysInMonth(year, month) {
  return [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True only for a real calendar date in strict 'YYYY-MM-DD' form. */
export function isValidISODate(value) {
  if (typeof value !== 'string') return false;
  const m = ISO_RE.exec(value);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  return year >= MIN_YEAR && year <= MAX_YEAR && month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

/** 'YYYY-MM-DD' → { year, month, day }. Throws RangeError if invalid. */
export function parseISODate(value) {
  if (!isValidISODate(value)) throw new RangeError(`Invalid date "${value}". Expected a real date in YYYY-MM-DD format.`);
  const [, y, m, d] = ISO_RE.exec(value);
  return { year: Number(y), month: Number(m), day: Number(d) };
}

const pad = (n, w = 2) => String(n).padStart(w, '0');

/** { year, month, day } → 'YYYY-MM-DD'. */
export function toISODate(year, month, day) {
  const iso = `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
  if (!isValidISODate(iso)) throw new RangeError(`Invalid date ${iso}.`);
  return iso;
}

/** Whole days since 1970-01-01 (UTC day count; no time zone involved). */
function toDayNumber(iso) {
  const { year, month, day } = parseISODate(iso);
  return Date.UTC(year, month - 1, day) / MS_PER_DAY;
}

function fromDayNumber(dayNumber) {
  const d = new Date(dayNumber * MS_PER_DAY);
  return toISODate(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/** -1 if a < b, 0 if equal, 1 if a > b. ISO strings sort chronologically. */
export function compareISODate(a, b) {
  parseISODate(a);
  parseISODate(b);
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Number of days from `from` to `to` (negative if `to` is earlier). */
export function daysBetween(from, to) {
  return toDayNumber(to) - toDayNumber(from);
}

export function addDays(iso, days) {
  if (!Number.isInteger(days)) throw new RangeError(`Days must be a whole number, got ${days}.`);
  return fromDayNumber(toDayNumber(iso) + days);
}

/** Adds calendar months, clamping to the last day of the target month. */
export function addMonths(iso, months) {
  if (!Number.isInteger(months)) throw new RangeError(`Months must be a whole number, got ${months}.`);
  const { year, month, day } = parseISODate(iso);
  const index = year * 12 + (month - 1) + months;
  const y = Math.floor(index / 12);
  const m = index - y * 12 + 1;
  return toISODate(y, m, Math.min(day, daysInMonth(y, m)));
}

// ---- Frequencies ----------------------------------------------------------

/**
 * Validates a frequency and returns a clean copy { value, unit }.
 * Throws RangeError with a user-readable message if invalid.
 */
export function normalizeFrequency(frequency) {
  const value = Number(frequency?.value);
  const unit = String(frequency?.unit ?? '').toLowerCase();
  if (!FREQUENCY_UNITS.includes(unit)) {
    throw new RangeError(`Frequency unit must be one of: ${FREQUENCY_UNITS.join(', ')}.`);
  }
  if (!Number.isInteger(value) || value < 1) {
    throw new RangeError('Frequency must be a whole number of at least 1.');
  }
  if (value > UNIT_LIMITS[unit]) {
    throw new RangeError(`Frequency can be at most ${UNIT_LIMITS[unit]} ${unit}s.`);
  }
  return { value, unit };
}

export function isValidFrequency(frequency) {
  try {
    normalizeFrequency(frequency);
    return true;
  } catch {
    return false;
  }
}

/** Adds one frequency interval to a date. */
export function addFrequency(iso, frequency) {
  const { value, unit } = normalizeFrequency(frequency);
  switch (unit) {
    case 'day':
      return addDays(iso, value);
    case 'week':
      return addDays(iso, value * 7);
    case 'month':
      return addMonths(iso, value);
    case 'year':
      return addMonths(iso, value * 12);
    default:
      throw new RangeError(`Unknown unit ${unit}`);
  }
}

/** Returns the preset key ('15d', '1m', …) or 'custom'. */
export function frequencyPresetKey(frequency) {
  if (!isValidFrequency(frequency)) return 'custom';
  const { value, unit } = normalizeFrequency(frequency);
  return FREQUENCY_PRESETS.find((p) => p.value === value && p.unit === unit)?.key ?? 'custom';
}

export function presetToFrequency(key) {
  const p = FREQUENCY_PRESETS.find((x) => x.key === key);
  return p ? { value: p.value, unit: p.unit } : null;
}

/** Human-readable label: 'Weekly', 'Every 2 months', 'Every 2 weeks', 'Every 10 days'. */
export function frequencyLabel(frequency) {
  if (!isValidFrequency(frequency)) return 'No frequency';
  const { value, unit } = normalizeFrequency(frequency);
  const preset = FREQUENCY_PRESETS.find((p) => p.value === value && p.unit === unit);
  if (preset) return preset.label;
  return value === 1 ? `Every ${unit}` : `Every ${value} ${unit}s`;
}

/** Reads a contact's frequency from its stored fields. */
export function contactFrequency(contact) {
  return { value: contact?.call_frequency_value, unit: contact?.call_frequency_unit };
}

// ---- Scheduling -----------------------------------------------------------

/** THE core rule: next call = actual call date + frequency. */
export function computeNextCallDate(actualCallDate, frequency) {
  return addFrequency(actualCallDate, frequency);
}

/**
 * Next call date for a new contact.
 * - If the last call date is known → last call + frequency (may already be overdue).
 * - Otherwise → `firstCallDate` if given, else today (call them soon to start).
 */
export function initialNextCallDate({ lastCallDate = null, frequency, today, firstCallDate = null }) {
  parseISODate(today);
  if (lastCallDate) return computeNextCallDate(lastCallDate, frequency);
  if (firstCallDate) {
    parseISODate(firstCallDate);
    return firstCallDate;
  }
  return today;
}

/**
 * Next call date after the user edits a contact's frequency or last call date.
 * With a known last call date the next date is recalculated from it;
 * without one, the existing next date is kept (or today if none).
 */
export function recalculateNextCallDate({ lastCallDate, frequency, currentNextCallDate, today }) {
  if (lastCallDate) return computeNextCallDate(lastCallDate, frequency);
  return currentNextCallDate || today;
}

/**
 * Decides how recording a call changes the contact's schedule.
 * Does not mutate `contact`; returns the new values to save.
 *
 * @param {object} contact  needs last_call_date, next_call_date,
 *                          call_frequency_value, call_frequency_unit
 * @param {object} call     { call_date: 'YYYY-MM-DD', outcome }
 * @param {object} opts     { today: 'YYYY-MM-DD' } - used to reject future dates
 * @returns {{ resetsSchedule: boolean, scheduleChanged: boolean,
 *             last_call_date: string|null, next_call_date: string|null,
 *             reason: string }}
 *
 * reason is one of:
 *   'connected'             schedule reset from this call
 *   'not_connected'         outcome does not reset the schedule
 *   'older_than_last_call'  connected, but a later successful call is already
 *                           recorded, so that one stays the basis
 */
export function applyCallOutcome(contact, call, { today }) {
  const outcome = CALL_OUTCOMES[call?.outcome];
  if (!outcome) throw new RangeError(`Unknown call outcome "${call?.outcome}".`);
  parseISODate(call.call_date);
  parseISODate(today);
  if (call.call_date > today) throw new RangeError('A call cannot be recorded with a future date.');

  const unchanged = (reason) => ({
    resetsSchedule: false,
    scheduleChanged: false,
    last_call_date: contact.last_call_date ?? null,
    next_call_date: contact.next_call_date ?? null,
    reason,
  });

  if (!outcome.resetsSchedule) return unchanged('not_connected');

  if (contact.last_call_date && call.call_date < contact.last_call_date) {
    return { ...unchanged('older_than_last_call'), resetsSchedule: true };
  }

  const next = computeNextCallDate(call.call_date, contactFrequency(contact));
  return {
    resetsSchedule: true,
    scheduleChanged: next !== contact.next_call_date || call.call_date !== contact.last_call_date,
    last_call_date: call.call_date,
    next_call_date: next,
    reason: 'connected',
  };
}

// ---- Status & ordering ----------------------------------------------------

/**
 * Where a next call date stands relative to today.
 * @returns {{ status: string, daysUntil: number|null }}
 *   daysUntil: 0 = today, negative = days overdue, null = unscheduled
 */
export function getCallStatus(nextCallDate, today, upcomingWindowDays = 1) {
  if (!nextCallDate) return { status: CALL_STATUS.UNSCHEDULED, daysUntil: null };
  const daysUntil = daysBetween(today, nextCallDate);
  let status;
  if (daysUntil < 0) status = CALL_STATUS.OVERDUE;
  else if (daysUntil === 0) status = CALL_STATUS.DUE_TODAY;
  else if (daysUntil <= upcomingWindowDays) status = CALL_STATUS.UPCOMING;
  else status = CALL_STATUS.SCHEDULED;
  return { status, daysUntil };
}

const rank = (c) => PRIORITY_RANK[c?.priority] ?? 3;
const nextKey = (c) => c?.next_call_date || '9999-12-31'; // unscheduled last

/** Earliest next call first; ties → higher priority, then name. */
export function compareByDueDate(a, b) {
  return nextKey(a).localeCompare(nextKey(b)) || rank(a) - rank(b) || String(a?.full_name ?? '').localeCompare(String(b?.full_name ?? ''));
}

/** Higher priority first; ties → earliest next call, then name. */
export function compareByPriority(a, b) {
  return rank(a) - rank(b) || nextKey(a).localeCompare(nextKey(b)) || String(a?.full_name ?? '').localeCompare(String(b?.full_name ?? ''));
}

// ---- Time-zone aware "today" ------------------------------------------------

function isoInZone(instant, timeZone = APP_TIME_ZONE) {
  const opts = { year: 'numeric', month: '2-digit', day: '2-digit' };
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-CA', { ...opts, timeZone: timeZone || APP_TIME_ZONE }).formatToParts(instant);
  } catch {
    // Unknown zone name → India Standard Time (never the device's zone).
    parts = new Intl.DateTimeFormat('en-CA', { ...opts, timeZone: APP_TIME_ZONE }).formatToParts(instant);
  }
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return toISODate(get('year'), get('month'), get('day'));
}

/**
 * Today's calendar date in India (APP_TIME_ZONE), whatever the device is set to.
 * @param {string} [timeZone] defaults to APP_TIME_ZONE (other zones only for tests)
 * @param {Date}   [now]      injectable clock (tests)
 */
export function todayISO(timeZone = APP_TIME_ZONE, now = new Date()) {
  return isoInZone(now, timeZone);
}

/** Calendar date of an instant (Date or ISO timestamp) in India (or `timeZone`). Never just the UTC date. */
export function toLocalISODate(instant, timeZone = APP_TIME_ZONE) {
  const d = instant instanceof Date ? instant : new Date(instant);
  if (Number.isNaN(d.getTime())) throw new RangeError(`Invalid timestamp "${instant}".`);
  return isoInZone(d, timeZone);
}
