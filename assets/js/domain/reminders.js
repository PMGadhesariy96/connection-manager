// Reminder logic - pure functions (no DOM, no storage, no clock).
//
//  - classifyReminders: Overdue / Today / Upcoming / Later / Completed sections
//  - snoozeTarget:      dates for "Snooze until …"
//  - planBirthdayReminders: keeps exactly ONE open birthday reminder per contact,
//                       in step with the contact's birthday (no duplicates)
//  - findDuplicateReminder: blocks creating the same reminder twice
//  - planNotifications: what to notify right now; every notification has a
//                       stable key so it is sent at most once

import { addDays, daysBetween, parseISODate, toISODate, isLeapYear, toLocalISODate } from './scheduler.js';
import { normalizeName } from './validation.js';

/** The date a reminder was originally for (before any snooze). */
export const occurrenceDate = (r) => r.snoozed_from || r.due_date;

// ---- Sections -------------------------------------------------------------------------

/**
 * @param reminders  all reminders
 * @param opts { today, upcomingDays = 7, completedDays = 30 }
 * Completed = done within the last `completedDays` days (newest first).
 */
export function classifyReminders(reminders, { today, upcomingDays = 7, completedDays = 30 }) {
  const out = { overdue: [], today: [], upcoming: [], later: [], completed: [] };
  for (const r of reminders) {
    if (r.status === 'pending') {
      const d = daysBetween(today, r.due_date);
      if (d < 0) out.overdue.push(r);
      else if (d === 0) out.today.push(r);
      else if (d <= upcomingDays) out.upcoming.push(r);
      else out.later.push(r);
    } else if (r.status === 'done') {
      const stamp = r.completed_at || r.updated_at;
      const doneOn = stamp ? toLocalISODate(stamp) : ''; // the IST date, not the UTC date
      if (!doneOn || daysBetween(doneOn, today) <= completedDays) out.completed.push(r);
    }
  }
  const byDue = (a, b) => a.due_date.localeCompare(b.due_date) || a.title.localeCompare(b.title);
  for (const k of ['overdue', 'today', 'upcoming', 'later']) out[k].sort(byDue);
  out.completed.sort((a, b) => String(b.completed_at).localeCompare(String(a.completed_at)) || byDue(a, b));
  return out;
}

/** Search + type + contact filters for the Reminders page. */
export function filterReminders(reminders, { q = '', type = '', contact = '' } = {}, contactsById = new Map()) {
  const query = q.trim().toLowerCase();
  return reminders.filter((r) => {
    if (type && r.type !== type) return false;
    if (contact && r.contact_id !== contact) return false;
    if (!query) return true;
    const name = contactsById.get(r.contact_id)?.full_name ?? '';
    return `${r.title} ${r.notes} ${name}`.toLowerCase().includes(query);
  });
}

// ---- Snooze ---------------------------------------------------------------------------

export const SNOOZE_OPTIONS = [
  { value: '1', label: 'Tomorrow' },
  { value: '3', label: 'In 3 days' },
  { value: '7', label: 'Next week' },
];

/** New due date for a snooze of `days` days from today (never earlier than tomorrow). */
export function snoozeTarget(today, days) {
  const n = Number(days);
  if (!Number.isInteger(n) || n < 1 || n > 365) throw new RangeError('Snooze must be between 1 and 365 days.');
  return addDays(today, n);
}

// ---- Birthdays --------------------------------------------------------------------------

/** A birthday's date in a given year (29 Feb → 28 Feb in non-leap years). */
export function birthdayInYear(birthday, year) {
  const { month, day } = parseISODate(birthday);
  return toISODate(year, month, month === 2 && day === 29 && !isLeapYear(year) ? 28 : day);
}

export const birthdayTitle = (name) => `${name}'s birthday`;

/**
 * Month-day ('MM-DD') a yearly reminder repeats on. Stored when the reminder is
 * created or re-dated, so a reminder on 29 Feb comes back on 29 Feb in leap
 * years (and on 28 Feb in other years) instead of drifting to 28 Feb for good.
 * Reminders saved before v0.3 have none: their current date is used.
 */
export const yearlyAnchor = (r) => (/^\d{2}-\d{2}$/.test(r.repeat_anchor || '') ? r.repeat_anchor : occurrenceDate(r).slice(5));

/** Next year's date of a yearly reminder (same rule as birthdays). */
export const nextYearlyDate = (r) => birthdayInYear(`2000-${yearlyAnchor(r)}`, Number(occurrenceDate(r).slice(0, 4)) + 1);

/**
 * Works out which birthday reminders should exist.
 * For each contact with a birthday there is exactly one OPEN reminder, for the
 * earliest occurrence that is not completed yet and is not older than
 * `graceDays` (a missed birthday stays visible as overdue for a while) and not
 * before the contact was added.
 *
 * @returns {{ create: Array<{contact, due_date}>, remove: string[], retitle: Array<{id, title}> }}
 */
export function planBirthdayReminders(contacts, reminders, today, { graceDays = 30 } = {}) {
  const plan = { create: [], remove: [], retitle: [] };
  const birthdayReminders = reminders.filter((r) => r.type === 'birthday');
  const byContact = new Map();
  for (const r of birthdayReminders) byContact.set(r.contact_id, [...(byContact.get(r.contact_id) || []), r]);
  const contactsWithBirthday = new Set();

  for (const c of contacts) {
    if (!c.birthday) continue;
    contactsWithBirthday.add(c.id);
    const list = byContact.get(c.id) || [];
    const done = new Set(list.filter((r) => r.status !== 'pending').map(occurrenceDate));
    // A creation date after today (clock error, edited file) is treated as today.
    const created = c.created_at ? toLocalISODate(c.created_at) : '';
    const earliest = [addDays(today, -graceDays), created && created <= today ? created : ''].sort().pop();
    const year = Number(today.slice(0, 4));
    let target = null;
    for (let y = year - 1; y <= year + 2 && !target; y++) {
      const d = birthdayInYear(c.birthday, y);
      if (d >= earliest && !done.has(d)) target = d;
    }
    const pending = list.filter((r) => r.status === 'pending');
    if (!target) {
      // Nothing to remind about yet: never plan a reminder without a date, and
      // drop any open birthday reminder that has no valid date.
      for (const r of pending) if (!r.due_date) plan.remove.push(r.id);
      continue;
    }
    // A birthday reminder snoozed to a date still ahead is the open one for this contact,
    // even when its birthday is older than the grace window (it must not disappear).
    const snoozed = pending.find((r) => r.snoozed_from && r.due_date >= today
      && birthdayInYear(c.birthday, Number(occurrenceDate(r).slice(0, 4))) === occurrenceDate(r));
    const keep = pending.find((r) => occurrenceDate(r) === target) || snoozed;
    if (!keep) plan.create.push({ contact: c, due_date: target });
    else if (keep.title !== birthdayTitle(c.full_name)) plan.retitle.push({ id: keep.id, title: birthdayTitle(c.full_name) });
    for (const r of pending) if (r !== keep) plan.remove.push(r.id);
  }
  // Open birthday reminders whose contact no longer has a birthday.
  for (const r of birthdayReminders) if (r.status === 'pending' && !contactsWithBirthday.has(r.contact_id)) plan.remove.push(r.id);
  return plan;
}

// ---- Duplicates -------------------------------------------------------------------------

/** An open reminder for the same contact, type, date and title (case/space-insensitive). */
export function findDuplicateReminder(reminders, candidate) {
  const title = normalizeName(candidate.title).toLowerCase();
  return reminders.find((r) =>
    r.status === 'pending' &&
    r.type === candidate.type &&
    (r.contact_id || null) === (candidate.contact_id || null) &&
    r.due_date === candidate.due_date &&
    normalizeName(r.title).toLowerCase() === title) || null;
}

// ---- Notifications ------------------------------------------------------------------------

/**
 * Decides which notifications are due right now. Every item has a stable `key`
 * (used to remember it was sent) and `tag` (lets the browser replace rather
 * than stack a duplicate), so a notification is never shown twice.
 *
 * @param p.today       'YYYY-MM-DD' (user's time zone)
 * @param p.nowTime     'HH:MM' (user's time zone)
 * @param p.settings    user settings
 * @param p.dueReminders pending reminders due today or earlier
 * @param p.calls       { dueToday, overdue }
 * @param p.contactsById Map
 * @param p.sent        Set of keys already sent
 * @param p.browser     true if browser notifications may be shown (permission granted + enabled)
 * @param p.maxIndividual cap on individual reminder notifications per check
 * @returns {{ inApp: object|null, browser: Array<{key, tag, title, body, url}> }}
 */
export function planNotifications({ today, nowTime, settings, dueReminders, calls, contactsById = new Map(), sent = new Set(), browser = false, maxIndividual = 5 }) {
  const result = { inApp: null, browser: [] };
  if (nowTime < settings.reminder_time) return result;

  const parts = [];
  if (calls.dueToday) parts.push(`${calls.dueToday} ${calls.dueToday === 1 ? 'call' : 'calls'} due today`);
  if (calls.overdue) parts.push(`${calls.overdue} overdue`);
  if (dueReminders.length) parts.push(`${dueReminders.length} ${dueReminders.length === 1 ? 'reminder' : 'reminders'}`);
  const summaryBody = parts.length ? `${parts.join(' · ')}.` : '';

  if (settings.daily_summary_enabled && summaryBody) {
    if (!sent.has(`inapp-summary:${today}`)) result.inApp = { key: `inapp-summary:${today}`, title: "Today's summary", body: summaryBody };
    if (browser && !sent.has(`summary:${today}`)) {
      result.browser.push({ key: `summary:${today}`, tag: `cm-summary-${today}`, title: 'Connection Manager - today', body: summaryBody, url: 'pages/dashboard.html' });
    }
  }

  if (browser && settings.notify_reminders) {
    const fresh = [...dueReminders]
      .sort((a, b) => b.due_date.localeCompare(a.due_date) || a.title.localeCompare(b.title))
      .filter((r) => !sent.has(`reminder:${r.id}:${r.due_date}`))
      .slice(0, maxIndividual);
    for (const r of fresh) {
      const who = contactsById.get(r.contact_id)?.full_name;
      const overdueBy = daysBetween(r.due_date, today);
      result.browser.push({
        key: `reminder:${r.id}:${r.due_date}`,
        tag: `cm-reminder-${r.id}-${r.due_date}`,
        title: r.title,
        body: [who && who !== r.title ? who : null, overdueBy > 0 ? `${overdueBy} day${overdueBy === 1 ? '' : 's'} overdue` : 'Due today'].filter(Boolean).join(' · '),
        url: 'pages/reminders.html',
      });
    }
  }
  return result;
}
