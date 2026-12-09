// Time-of-day helpers (instants ↔ local wall-clock time in a time zone).
// Calendar-date arithmetic lives in scheduler.js; this module only converts
// between a user's local date + time and a UTC instant for storage
// (PostgreSQL `timestamptz` in Phase 2).

import { parseISODate } from './scheduler.js';
import { APP_TIME_ZONE } from './constants.js';

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidTime(value) {
  return typeof value === 'string' && TIME_RE.test(value);
}

export function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || !tz) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}


const partsCache = new Map();
function wallClockParts(ms, timeZone) {
  let fmt = partsCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    partsCache.set(timeZone, fmt);
  }
  const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { year: +p.year, month: +p.month, day: +p.day, hour: +p.hour, minute: +p.minute, second: +p.second };
}

/** Offset of `timeZone` from UTC at instant `ms`, in minutes (e.g. +330 for India). */
export function timeZoneOffsetMinutes(ms, timeZone) {
  const p = wallClockParts(ms, timeZone);
  const asUTC = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUTC - Math.floor(ms / 1000) * 1000) / 60000);
}

/**
 * Local date + time in a zone → ISO UTC timestamp.
 *   zonedDateTimeToISO('2026-11-24', '14:30', 'Asia/Kolkata') → '2026-11-24T09:00:00.000Z'
 * Times skipped by a daylight-saving jump resolve to the later offset.
 */
export function zonedDateTimeToISO(date, time, timeZone = APP_TIME_ZONE) {
  const { year, month, day } = parseISODate(date);
  if (!isValidTime(time)) throw new RangeError(`Invalid time "${time}". Expected HH:MM (24-hour).`);
  if (!isValidTimeZone(timeZone)) throw new RangeError(`Unknown time zone "${timeZone}".`);
  const [hh, mm] = time.split(':').map(Number);
  const guess = Date.UTC(year, month - 1, day, hh, mm);
  const off1 = timeZoneOffsetMinutes(guess, timeZone);
  let instant = guess - off1 * 60000;
  const off2 = timeZoneOffsetMinutes(instant, timeZone);
  if (off2 !== off1) instant = guess - off2 * 60000;
  return new Date(instant).toISOString();
}

/** ISO instant → 'HH:MM' wall-clock time in a zone. */
export function toLocalTime(isoInstant, timeZone = APP_TIME_ZONE) {
  const ms = new Date(isoInstant).getTime();
  if (Number.isNaN(ms)) throw new RangeError(`Invalid timestamp "${isoInstant}".`);
  const p = wallClockParts(ms, timeZone);
  return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`;
}
