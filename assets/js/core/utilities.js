// General-purpose helpers shared by all pages. No DOM, no storage.
// Date helpers here are for DISPLAY only - all date arithmetic lives in
// domain/scheduler.js.

import { APP_TIME_ZONE } from '../domain/constants.js';

/** RFC 4122 v4 UUID. crypto.randomUUID needs a secure context (https or
 *  localhost); the fallback keeps working on a LAN IP during testing.
 *  UUIDs are used so demo records can be migrated to Supabase unchanged. */
export function uuid() {
  if (globalThis.crypto?.randomUUID) {
    try {
      return crypto.randomUUID();
    } catch { /* insecure context */ }
  }
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function debounce(fn, wait = 200) {
  let t = null;
  // A scheduled call counts as work in progress (globalThis.__cmActivity), so
  // the automated tests wait for it instead of guessing a delay.
  const activity = (globalThis.__cmActivity ||= { pending: 0 });
  return (...args) => {
    if (t === null) activity.pending += 1;
    clearTimeout(t);
    t = setTimeout(() => {
      t = null;
      activity.pending -= 1;
      fn(...args);
    }, wait);
  };
}

export const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

export function pluralize(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function initials(name) {
  // The first letter or digit of the first and last word (whole characters, so an
  // emoji or a symbol never leaves half a character behind).
  const letter = (p) => (p.match(/[\p{L}\p{N}]/u) || [''])[0];
  const parts = String(name ?? '').trim().split(/\s+/).filter((p) => letter(p));
  if (!parts.length) return '?';
  const first = letter(parts[0]);
  const last = parts.length > 1 ? letter(parts[parts.length - 1]) : '';
  return (first + last).toUpperCase();
}

const AVATAR_TONES = [
  'bg-indigo-100 text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300',
  'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300',
  'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300',
  'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300',
  'bg-sky-100 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300',
  'bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300',
  'bg-teal-100 text-teal-700 dark:bg-teal-500/20 dark:text-teal-300',
  'bg-orange-100 text-orange-800 dark:bg-orange-500/20 dark:text-orange-300',
];

/** Stable colour per name so the same person always gets the same avatar. */
export function avatarTone(name) {
  let hash = 0;
  for (const ch of String(name ?? '')) hash = (hash * 31 + ch.codePointAt(0)) >>> 0;
  return AVATAR_TONES[hash % AVATAR_TONES.length];
}

// ---- Display formatting --------------------------------------------------
// ISO dates ('YYYY-MM-DD') are calendar dates with no time zone. To display
// them we build a UTC Date and format it in UTC, so the day never shifts.

function isoToUTCDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? ''));
  if (!m) return null;
  const d = new Date(0);
  d.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d;
}

const fmtCache = new Map();
function fmt(options) {
  const key = JSON.stringify(options);
  if (!fmtCache.has(key)) fmtCache.set(key, new Intl.DateTimeFormat('en-GB', options));
  return fmtCache.get(key);
}

/** '2026-11-24' → '24 Nov 2026' (style 'medium'), '24 November 2026' ('long'),
 *  'Tue, 24 Nov' ('short-weekday'), 'Tuesday, 24 November 2026' ('full'). */
export function formatDate(iso, style = 'medium') {
  const d = isoToUTCDate(iso);
  if (!d) return '-';
  const opts = {
    medium: { day: 'numeric', month: 'short', year: 'numeric' },
    long: { day: 'numeric', month: 'long', year: 'numeric' },
    'short-weekday': { weekday: 'short', day: 'numeric', month: 'short' },
    full: { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' },
    'month-year': { month: 'long', year: 'numeric' },
  }[style];
  return fmt({ ...opts, timeZone: 'UTC' }).format(d);
}

/** '14:30' → { hour: 2, minute: 30, period: 'PM' }; '00:05' → { hour: 12, minute: 5, period: 'AM' }. */
export function splitTime12(hhmm) {
  const m = /^(\d{1,2}):(\d{2})/.exec(hhmm || '');
  if (!m) return null;
  const h = Number(m[1]);
  return { hour: h % 12 || 12, minute: Number(m[2]), period: h < 12 ? 'AM' : 'PM' };
}

/** 12-hour parts → '14:30' (the 24-hour form the data layer stores). */
export function joinTime12(hour, minute, period) {
  const h = (Number(hour) % 12) + (period === 'PM' ? 12 : 0);
  return `${String(h).padStart(2, '0')}:${String(Number(minute)).padStart(2, '0')}`;
}

/** '14:30' → '2:30 PM', '00:05' → '12:05 AM'. Returns '-' for anything invalid. */
export function to12Hour(hhmm) {
  const t = splitTime12(hhmm);
  return t ? `${t.hour}:${String(t.minute).padStart(2, '0')} ${t.period}` : '-';
}

/** Formats an instant (ISO timestamp) as a 12-hour time in India (IST), e.g. '2:30 PM'. */
export function formatTime(isoTimestamp) {
  const d = new Date(isoTimestamp);
  if (Number.isNaN(d.getTime())) return '-';
  return to12Hour(fmt({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: APP_TIME_ZONE }).format(d));
}

/** Formats an instant as a date and 12-hour time in India (IST), e.g. '25 Nov 2026, 12:30 AM'. */
export function formatDateTime(isoTimestamp) {
  const d = new Date(isoTimestamp);
  if (Number.isNaN(d.getTime())) return '-';
  return `${fmt({ dateStyle: 'medium', timeZone: APP_TIME_ZONE }).format(d)}, ${formatTime(isoTimestamp)}`;
}

/** Relative wording for a day difference (target − today). */
export function relativeDayLabel(diffDays) {
  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Tomorrow';
  if (diffDays === -1) return 'Yesterday';
  if (diffDays > 1) return `In ${diffDays} days`;
  return `${Math.abs(diffDays)} days ago`;
}

export function formatNumber(n) {
  return new Intl.NumberFormat('en-IN').format(n);
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}
