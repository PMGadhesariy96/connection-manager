// Calendar - pure logic (no DOM, no storage).
//
// The calendar has no data of its own: every event is read from existing records.
//   call-due  a contact's next call date (contacts.next_call_date); overdue when before today
//   call      a recorded call (call_history.call_date, with its time); calls marked as
//             "recorded in error" are left out, as everywhere else
//   reminder  a reminder's due date (follow-ups, important dates, other); done ones are kept
//             (shown as done), hidden ("dismissed") ones are left out
//   birthday  a birthday reminder (created automatically from the contact's birthday)
// All dates are India dates (IST), as everywhere in the app.

import { addDays, parseISODate, isValidISODate, toLocalISODate } from './scheduler.js';
import { toLocalTime } from './time.js';

/** 'YYYY-MM' of an ISO date. */
export const monthOf = (iso) => iso.slice(0, 7);

/** 'YYYY-MM' plus/minus whole months. */
export function addMonths(month, n) {
  const [y, m] = month.split('-').map(Number);
  const i = y * 12 + (m - 1) + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`;
}

/** True for a valid 'YYYY-MM'. */
export const isValidMonth = (v) => typeof v === 'string' && /^\d{4}-\d{2}$/.test(v) && isValidISODate(`${v}-01`);

/** 0 = Monday … 6 = Sunday. */
export function weekdayIndex(iso) {
  const { year, month, day } = parseISODate(iso);
  return (new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7;
}

/**
 * The weeks shown for a month (weeks start on Monday): whole weeks from the one
 * holding the 1st to the one holding the last day (4 to 6 weeks).
 * @returns {{ from: string, to: string, weeks: string[][] }}
 */
export function monthGrid(month) {
  const first = `${month}-01`;
  const last = addDays(`${addMonths(month, 1)}-01`, -1);
  const from = addDays(first, -weekdayIndex(first));
  const to = addDays(last, 6 - weekdayIndex(last));
  const weeks = [];
  for (let d = from; d <= to; d = addDays(d, 7)) weeks.push(Array.from({ length: 7 }, (_, i) => addDays(d, i)));
  return { from, to, weeks };
}

const ORDER = { birthday: 0, 'call-due': 1, reminder: 2, call: 3 };

/**
 * Events between `from` and `to` (inclusive), grouped by date.
 * @returns {Map<string, object[]>} date → events, in display order
 *   event: { key, type, date, time, title, detail, contactId, callId, reminderId, overdue, done, outcome, reminderType }
 */
export function calendarEvents({ contacts = [], calls = [], reminders = [], from, to, today }) {
  const byId = new Map(contacts.map((c) => [c.id, c]));
  const inRange = (d) => typeof d === 'string' && d >= from && d <= to;
  const events = [];

  for (const c of contacts) {
    if (!inRange(c.next_call_date)) continue;
    const overdue = c.next_call_date < today;
    events.push({
      key: `due:${c.id}`, type: 'call-due', date: c.next_call_date, time: null, title: c.full_name,
      detail: overdue ? 'Call overdue' : 'Call scheduled', contactId: c.id, overdue,
    });
  }
  for (const k of calls) {
    if (k.error || !inRange(k.call_date)) continue;
    const c = byId.get(k.contact_id);
    events.push({
      key: `call:${k.id}`, type: 'call', date: k.call_date, time: k.called_at ? toLocalTime(k.called_at) : null,
      title: c?.full_name ?? 'Deleted contact', detail: 'Call', outcome: k.outcome, contactId: c ? c.id : null, callId: k.id,
    });
  }
  for (const r of reminders) {
    if (r.status === 'dismissed' || !inRange(r.due_date)) continue;
    const c = r.contact_id ? byId.get(r.contact_id) : null;
    events.push({
      key: `rem:${r.id}`, type: r.type === 'birthday' ? 'birthday' : 'reminder', date: r.due_date, time: null,
      title: r.title, detail: c ? c.full_name : '', reminderId: r.id, reminderType: r.type, contactId: c ? c.id : null,
      done: r.status === 'done', overdue: r.status === 'pending' && r.due_date < today,
    });
  }

  events.sort((a, b) => (a.date.localeCompare(b.date) || ORDER[a.type] - ORDER[b.type]
    || (a.time ?? '').localeCompare(b.time ?? '') || a.title.localeCompare(b.title)));
  const map = new Map();
  for (const e of events) map.set(e.date, [...(map.get(e.date) || []), e]);
  return map;
}

/** Today's month for an instant (IST). */
export const currentMonth = (instant = new Date()) => monthOf(toLocalISODate(instant));
