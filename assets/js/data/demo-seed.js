// ⚠ TEMPORARY DEMO DATA - Phase 1 only.
//
// Generates realistic sample contacts, call history and reminders so every
// screen can be explored. Dates are relative to TODAY, so there are always
// calls overdue, due today and upcoming whenever the demo is opened.
//
// Every next_call_date is produced by the real scheduling engine from the
// last connected call, so sample data obeys exactly the same rules as real
// data.
//
// Sample phone numbers start with +91 55… which is not a valid Indian
// mobile prefix (mobiles start with 6–9), so tapping "Call" cannot ring a
// real person. Emails use the reserved example.com domain.

import { addDays, addMonths, computeNextCallDate, parseISODate, toISODate, isLeapYear, daysInMonth, toLocalISODate } from '../domain/scheduler.js';
import { zonedDateTimeToISO, toLocalTime } from '../domain/time.js';
import { DEFAULT_SETTINGS, APP_TIME_ZONE } from '../domain/constants.js';
import { uuid } from '../core/utilities.js';

const F = (value, unit) => ({ value, unit });

// nextIn: days from today until the next call (negative = overdue).
// first:  for contacts with no history - days until the first planned call.
const PEOPLE = [
  { name: 'Rahul Patel', cat: 'friends', pri: 'high', f: F(2, 'month'), nextIn: 0, bday: 5, groups: ['College'], notes: 'Moved to Pune for a new job. Ask how the new role is going.' },
  { name: 'Priya Sharma', cat: 'family', pri: 'high', f: F(15, 'day'), nextIn: -3, bday: 30, notes: 'Sister. Planning a family trip in the spring.' },
  { name: 'Amit Verma', cat: 'business', pri: 'medium', f: F(1, 'month'), nextIn: 2, groups: ['Clients'], email: true, notes: 'Quarterly review due. Prefers calls after 4 pm.' },
  { name: 'Sneha Iyer', cat: 'colleagues', pri: 'medium', f: F(3, 'month'), nextIn: -10, notes: 'Former teammate, now in Bengaluru.' },
  { name: 'Vikram Rao', cat: 'friends', pri: 'low', f: F(6, 'month'), nextIn: 45, groups: ['College'] },
  { name: 'Kavita Desai', cat: 'relatives', pri: 'medium', f: F(2, 'month'), nextIn: 0, notes: 'Aunt. Ask about her garden.' },
  { name: 'Anil Mehta', cat: 'business', pri: 'high', f: F(1, 'month'), nextIn: -1, groups: ['Clients', 'Mentors'], email: true },
  { name: 'Meera Nair', cat: 'friends', pri: 'medium', f: F(1, 'month'), nextIn: 5, bday: 2 },
  { name: 'Suresh Kumar', cat: 'relatives', pri: 'low', f: F(12, 'month'), nextIn: 120 },
  { name: 'Deepa Joshi', cat: 'family', pri: 'high', f: F(1, 'month'), nextIn: 0, bday: -40, notes: 'Mother. Weekly health check-in by message; monthly long call.' },
  { name: 'Rohan Gupta', cat: 'colleagues', pri: 'low', f: F(3, 'month'), nextIn: 30, email: true },
  { name: 'Ananya Reddy', cat: 'friends', pri: 'medium', f: F(2, 'month'), nextIn: 6 },
  { name: 'Farhan Sheikh', cat: 'business', pri: 'medium', f: F(3, 'month'), nextIn: 14, groups: ['Clients'], email: true },
  { name: 'Lakshmi Pillai', cat: 'relatives', pri: 'high', f: F(1, 'month'), nextIn: -6, notes: 'Grandmother. Call in the morning.' },
  { name: 'Arjun Malhotra', cat: 'friends', pri: 'low', f: F(6, 'month'), nextIn: 90, bday: 70 },
  { name: 'Neha Kapoor', cat: 'colleagues', pri: 'medium', f: F(2, 'month'), nextIn: 1 },
  { name: 'Rajesh Singh', cat: 'other', pri: 'low', f: F(12, 'month'), nextIn: 200, notes: 'Former neighbour from Jaipur.' },
  { name: 'Pooja Chawla', cat: 'business', pri: 'low', f: F(6, 'month'), nextIn: 60, groups: ['Mentors'], email: true },
  { name: 'Karan Bhatia', cat: 'friends', pri: 'medium', f: F(15, 'day'), nextIn: 1, groups: ['Cricket club'] },
  { name: 'Sunita Agarwal', cat: 'relatives', pri: 'medium', f: F(45, 'day'), nextIn: 20 },
  { name: 'Ishaan Chopra', cat: 'friends', pri: 'medium', f: F(1, 'month'), calledToday: true, groups: ['Cricket club'] },
  { name: 'Tanvi Shah', cat: 'colleagues', pri: 'low', f: F(2, 'month'), lastDaysAgo: 7 },
  { name: 'Nikhil Jain', cat: 'business', pri: 'high', f: F(1, 'month'), first: 0, email: true, notes: 'Met at the Mumbai fintech conference. First call to discuss partnership.' },
  { name: 'Divya Menon', cat: 'friends', pri: 'medium', f: F(3, 'month'), first: 3, notes: 'School friend - reconnected on social media.' },
];

const CONNECTED_NOTES = [
  'Caught up on family news.', 'Long chat - all well.', 'Discussed weekend plans.', 'Shared updates about work.',
  'Talked about the upcoming wedding.', 'Quick call, will speak again soon.', 'Planned to meet next month.',
  'Asked about health - recovering well.', '',
];

// Deterministic pseudo-random numbers so sample data is stable for a given day.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

function subtractFrequency(date, f) {
  if (f.unit === 'day') return addDays(date, -f.value);
  if (f.unit === 'week') return addDays(date, -7 * f.value);
  return addMonths(date, -(f.unit === 'year' ? 12 * f.value : f.value));
}

/** Finds a last-call date whose engine-computed next date is exactly `target` (or nearest). */
function lastCallFor(target, f) {
  const base = subtractFrequency(target, f);
  for (const delta of [0, -1, 1, -2, 2, -3, 3]) {
    const candidate = addDays(base, delta);
    if (computeNextCallDate(candidate, f) === target) return candidate;
  }
  return base; // month-end edge: no exact match exists; next will be within a day
}

function birthdayFrom(today, offsetDays, year) {
  const { month, day } = parseISODate(addDays(today, offsetDays));
  const d = month === 2 && day === 29 && !isLeapYear(year) ? 28 : Math.min(day, daysInMonth(year, month));
  return toISODate(year, month, d);
}

const slug = (name) => name.toLowerCase().replace(/[^a-z]+/g, '.');

/**
 * @param {object} p
 * @param {string} p.today     'YYYY-MM-DD' in the user's time zone
 * @param {string} [p.timezone] zone for call times (always Asia/Kolkata in the app)
 * @param {Date}   [p.now]
 * @param {Function} [p.newId] id generator (UUID v4)
 */
export function buildSampleData({ today, timezone = APP_TIME_ZONE, now = new Date(), newId = uuid, displayName = '' }) {
  const rand = rng(Number(today.replace(/-/g, '')));
  const nowISO = now.toISOString();
  const at = (date, time) => zonedDateTimeToISO(date, time, timezone);
  const time = () => `${String(9 + Math.floor(rand() * 11)).padStart(2, '0')}:${['00', '10', '15', '30', '45'][Math.floor(rand() * 5)]}`;

  const contacts = [];
  const calls = [];
  const reminders = [];
  const byName = {};

  PEOPLE.forEach((p, i) => {
    const id = newId();
    let last = null;
    let next;
    if (p.first !== undefined) {
      next = addDays(today, p.first);
    } else {
      if (p.calledToday) last = today;
      else if (p.lastDaysAgo !== undefined) last = addDays(today, -p.lastDaysAgo);
      else last = lastCallFor(addDays(today, p.nextIn), p.f);
      next = computeNextCallDate(last, p.f);
    }
    const createdAt = new Date(now.getTime() - (400 + i * 3) * 86_400_000).toISOString();
    const contact = {
      id,
      full_name: p.name,
      mobile_number: `+91 55${String(500 + i).padStart(3, '0')} ${String(10000 + Math.floor(rand() * 89999))}`,
      // A few demo contacts have a second number, so Call asks which one to use.
      mobile_number_2: i % 6 === 1 ? `+91 66${String(500 + i).padStart(3, '0')} ${String(20000 + i * 37)}` : null,
      email: p.email ? `${slug(p.name)}@example.com` : null,
      category: p.cat,
      priority: p.pri,
      call_frequency_value: p.f.value,
      call_frequency_unit: p.f.unit,
      last_call_date: last,
      next_call_date: next,
      birthday: p.bday !== undefined ? birthdayFrom(today, p.bday, 1984 + (i % 12)) : null,
      groups: p.groups ?? [],
      notes: p.notes ?? '',
      created_at: createdAt,
      updated_at: nowISO,
    };
    contacts.push(contact);
    byName[p.name] = contact;

    // History: the last connected call plus up to three earlier cycles
    // (within the past ~13 months), with occasional missed attempts.
    if (last) {
      const cycleDates = [last];
      let d = last;
      for (let k = 0; k < 3; k++) {
        d = addDays(subtractFrequency(d, p.f), Math.floor(rand() * 5) - 2);
        if (d < addDays(today, -400) || d < toLocalISODate(createdAt)) break;
        cycleDates.push(d);
      }
      for (const cd of cycleDates.reverse()) {
        if (rand() < 0.3) {
          const missed = addDays(cd, -1 - Math.floor(rand() * 2));
          calls.push({ contact_id: id, call_date: missed, time: time(), outcome: rand() < 0.5 ? 'no_answer' : 'busy', notes: '', resets: false });
        }
        calls.push({ contact_id: id, call_date: cd, time: time(), outcome: 'connected', notes: CONNECTED_NOTES[Math.floor(rand() * CONNECTED_NOTES.length)], resets: true });
      }
    }
  });

  // Recent unsuccessful attempts on overdue contacts (they stay overdue).
  calls.push({ contact_id: byName['Sneha Iyer'].id, call_date: addDays(today, -2), time: '18:20', outcome: 'no_answer', notes: 'Rang twice, no answer.', resets: false });
  const lakshmiBusy = { contact_id: byName['Lakshmi Pillai'].id, call_date: addDays(today, -3), time: '10:05', outcome: 'busy', notes: 'Line busy.', follow_up_date: addDays(today, -1), resets: false };
  const anilCallBack = { contact_id: byName['Anil Mehta'].id, call_date: addDays(today, -1), time: '11:40', outcome: 'call_back_required', notes: 'In a meeting - asked to call back.', follow_up_date: addDays(today, 1), resets: false };
  calls.push(lakshmiBusy, anilCallBack);

  // A call recorded for today must not have a time later than now.
  const nowLocal = toLocalTime(nowISO, timezone);
  for (const c of calls) if (c.call_date === today && c.time > nowLocal) c.time = nowLocal;

  const call_history = calls
    .sort((a, b) => (a.call_date + a.time).localeCompare(b.call_date + b.time))
    .map((c) => {
      const record = {
        id: newId(),
        contact_id: c.contact_id,
        call_date: c.call_date,
        called_at: at(c.call_date, c.time),
        outcome: c.outcome,
        notes: c.notes,
        follow_up_date: c.follow_up_date ?? null,
        resets_schedule: c.resets,
        created_at: at(c.call_date, c.time),
      };
      c.record = record;
      return record;
    });

  const reminder = (r) => reminders.push({
    id: newId(), contact_id: null, notes: '', repeat: 'none', status: 'pending', completed_at: null, source_call_id: null, snoozed_from: null,
    created_at: nowISO, updated_at: nowISO, ...r,
  });
  reminder({ type: 'follow_up', contact_id: anilCallBack.contact_id, title: 'Call back Anil Mehta', due_date: anilCallBack.follow_up_date, source_call_id: anilCallBack.record.id });
  reminder({ type: 'follow_up', contact_id: lakshmiBusy.contact_id, title: 'Try Lakshmi Pillai again', due_date: lakshmiBusy.follow_up_date, source_call_id: lakshmiBusy.record.id });
  reminder({ type: 'important_date', contact_id: byName['Kavita Desai'].id, title: "Kavita's wedding anniversary", due_date: addDays(today, 10), repeat: 'yearly' });
  reminder({ type: 'custom', title: 'Send festival greetings to clients', due_date: addDays(today, 20), notes: 'Amit, Anil, Farhan and Nikhil.' });
  reminder({ type: 'follow_up', contact_id: byName['Meera Nair'].id, title: 'Share holiday photos with Meera', due_date: addDays(today, -8), status: 'done', completed_at: new Date(now.getTime() - 7 * 86_400_000).toISOString() });

  return {
    contacts,
    call_history,
    reminders,
    call_annotations: [],
    user_settings: { ...DEFAULT_SETTINGS, timezone, display_name: displayName },
  };
}

export const SAMPLE_CONTACT_COUNT = PEOPLE.length;
