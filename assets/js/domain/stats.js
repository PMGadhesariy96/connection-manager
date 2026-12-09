// Dashboard calculations - pure functions over contacts, calls and reminders.
// Nothing here is hardcoded: every number is derived from the data passed in,
// so the dashboard is always consistent with what is stored.
//
// Definitions (shown to the user as tooltips/hints):
//   Today's calls     contacts whose next call date is today
//   Overdue           contacts whose next call date is before today
//   Upcoming          next call within the next N days after today (N = settings, default 1 = tomorrow);
//                     today's calls and overdue calls are never included
//   Completed today   people you had a CONNECTED conversation with today (distinct contacts)
//   Attempts today    calls today that did not connect (no answer / busy / call back)
//   Completed this month   connected calls dated in the current calendar month
//   Calls this year   all logged calls (any outcome) dated in the current calendar year
//   Week ahead        for each of the next 7 days after today, the contacts whose next call falls on it

import { getCallStatus, CALL_STATUS, compareByDueDate, compareByPriority, parseISODate, toISODate, isLeapYear, daysBetween, addDays } from './scheduler.js';
import { phoneMatchKey, normalizePhone } from './validation.js';

/** Enriches each contact with its call status and today's call activity. */
export function buildRows({ contacts, calls, today, upcomingWindowDays = 1 }) {
  const todayCalls = new Map();
  for (const c of calls) {
    if (c.call_date !== today) continue;
    if (!todayCalls.has(c.contact_id)) todayCalls.set(c.contact_id, []);
    todayCalls.get(c.contact_id).push(c);
  }
  return contacts.map((contact) => {
    const { status, daysUntil } = getCallStatus(contact.next_call_date, today, upcomingWindowDays);
    const callsToday = (todayCalls.get(contact.id) || []).sort((a, b) => b.called_at.localeCompare(a.called_at));
    return {
      contact,
      status,
      daysUntil,
      callsToday,
      lastCallToday: callsToday[0] || null,
      connectedToday: callsToday.some((c) => c.outcome === 'connected'),
    };
  });
}

/** Next occurrence of a birthday on/after `today` (Feb 29 → Feb 28 in non-leap years). */
export function nextBirthday(birthday, today) {
  const b = parseISODate(birthday);
  const t = parseISODate(today);
  const on = (year) => toISODate(year, b.month, b.month === 2 && b.day === 29 && !isLeapYear(year) ? 28 : b.day);
  let date = on(t.year);
  if (date < today) date = on(t.year + 1);
  return { date, daysUntil: daysBetween(today, date), turning: parseISODate(date).year - b.year };
}

export function upcomingBirthdays(contacts, today, withinDays = 14) {
  return contacts
    .filter((c) => c.birthday)
    .map((c) => ({ contact: c, ...nextBirthday(c.birthday, today) }))
    .filter((b) => b.daysUntil <= withinDays)
    .sort((a, b) => a.daysUntil - b.daysUntil || a.contact.full_name.localeCompare(b.contact.full_name));
}

/** Pending reminders due today or earlier, oldest first. */
export function remindersDue(reminders, today) {
  return reminders
    .filter((r) => r.status === 'pending' && r.due_date <= today)
    .sort((a, b) => a.due_date.localeCompare(b.due_date) || a.title.localeCompare(b.title));
}

/**
 * Everything the dashboard shows, computed in one pass.
 * @returns {{ totals, progress, lists: { toCall, upcoming, doneToday }, remindersDue, birthdays, rows }}
 */
const PRIORITY_RANK = { high: 0, medium: 1, low: 2 };

/**
 * The next `days` days after today, each with the contacts due that day
 * (high priority first, then by name). Days with nobody due are included,
 * so the week always shows 7 rows.
 */
export function weekAhead(contacts, today, days = 7) {
  const out = Array.from({ length: days }, (_, i) => ({ date: addDays(today, i + 1), contacts: [] }));
  const byDate = new Map(out.map((d) => [d.date, d]));
  for (const c of contacts) byDate.get(c.next_call_date)?.contacts.push(c);
  for (const d of out) {
    d.contacts.sort((a, b) => (PRIORITY_RANK[a.priority] ?? 3) - (PRIORITY_RANK[b.priority] ?? 3) || a.full_name.localeCompare(b.full_name));
  }
  return out;
}

export function computeDashboard({ contacts, calls: allCalls, reminders = [], today, upcomingWindowDays = 1 }) {
  // Calls marked "recorded in error" are kept in history but never counted.
  const calls = allCalls.filter((c) => !c.error);
  const rows = buildRows({ contacts, calls, today, upcomingWindowDays });
  const month = today.slice(0, 7);
  const year = today.slice(0, 4);

  const toCall = rows.filter((r) => r.status === CALL_STATUS.OVERDUE || r.status === CALL_STATUS.DUE_TODAY);
  const upcoming = rows.filter((r) => r.status === CALL_STATUS.UPCOMING);
  const doneToday = rows.filter((r) => r.callsToday.length > 0);

  const callsToday = calls.filter((c) => c.call_date === today);
  const completedToday = new Set(callsToday.filter((c) => c.outcome === 'connected').map((c) => c.contact_id)).size;
  const callsThisYear = calls.filter((c) => c.call_date.startsWith(year));

  const totals = {
    contacts: contacts.length,
    dueToday: rows.filter((r) => r.status === CALL_STATUS.DUE_TODAY).length,
    overdue: rows.filter((r) => r.status === CALL_STATUS.OVERDUE).length,
    upcoming: upcoming.length,
    completedToday,
    attemptsToday: callsToday.filter((c) => c.outcome !== 'connected').length,
    completedThisMonth: calls.filter((c) => c.outcome === 'connected' && c.call_date.startsWith(month)).length,
    callsThisYear: callsThisYear.length,
    connectedThisYear: callsThisYear.filter((c) => c.outcome === 'connected').length,
  };

  // Today's progress: people connected today vs. people still to call.
  const remaining = toCall.length;
  const planned = completedToday + remaining;
  const progress = { done: completedToday, remaining, planned, percent: planned ? Math.round((completedToday / planned) * 100) : 0 };

  return {
    totals,
    progress,
    lists: { toCall, upcoming, doneToday },
    remindersDue: remindersDue(reminders, today),
    birthdays: upcomingBirthdays(contacts, today),
    weekAhead: weekAhead(contacts, today),
    rows,
  };
}

// ---- Search, filter, sort ------------------------------------------------------

/** Case-insensitive search across name, both phone numbers (digits), email and groups. */
export function matchesSearch(contact, query) {
  const q = String(query ?? '').trim().toLowerCase();
  if (!q) return true;
  const digits = q.replace(/\D/g, '');
  if (digits.length >= 3 && [contact.mobile_number, contact.mobile_number_2].some((n) => n && normalizePhone(n).includes(digits))) return true;
  const hay = [contact.full_name, contact.email, ...(contact.groups || [])].filter(Boolean).join(' ').toLowerCase();
  return q.split(/\s+/).every((word) => hay.includes(word));
}

/**
 * @param rows   from buildRows()
 * @param f      { q, status ('overdue'|'due_today'|…), category, priority, group }
 */
export function filterRows(rows, f = {}) {
  return rows.filter((r) =>
    matchesSearch(r.contact, f.q) &&
    (!f.status || r.status === f.status) &&
    (!f.category || r.contact.category === f.category) &&
    (!f.priority || r.contact.priority === f.priority) &&
    (!f.group || (r.contact.groups || []).some((g) => g.toLowerCase() === f.group.toLowerCase())));
}

/** sort: 'due' (earliest/most overdue first) or 'priority' (high first). */
export function sortRows(rows, sort = 'due') {
  const cmp = sort === 'priority' ? compareByPriority : compareByDueDate;
  return [...rows].sort((a, b) => cmp(a.contact, b.contact));
}

/** Distinct group names across contacts (for the filter menu). */
export function allGroups(contacts) {
  const map = new Map();
  for (const c of contacts) for (const g of c.groups || []) if (!map.has(g.toLowerCase())) map.set(g.toLowerCase(), g);
  return [...map.values()].sort((a, b) => a.localeCompare(b));
}

export { phoneMatchKey };
