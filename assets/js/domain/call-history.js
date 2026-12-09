// Call history queries and reports - pure functions over calls + contacts.
// Call history is read-only: nothing here (or anywhere in the app) edits a
// recorded call. "Unanswered" = any outcome other than Connected
// (No answer, Busy, Call back required).

import { addDays, addMonths, parseISODate, daysInMonth, toISODate, toLocalISODate } from './scheduler.js';
import { categoryOptions } from './constants.js';

export const isConnected = (outcome) => outcome === 'connected';
export const isUnanswered = (outcome) => outcome !== 'connected';

// ---- Date ranges --------------------------------------------------------------------

export const DATE_PRESETS = [
  { value: 'all', label: 'All time' },
  { value: 'today', label: 'Today' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: 'this_month', label: 'This month' },
  { value: 'last_month', label: 'Last month' },
  { value: 'this_year', label: 'This year' },
  { value: 'custom', label: 'Custom range' },
];

export const monthStart = (iso) => `${iso.slice(0, 7)}-01`;
export const monthEnd = (iso) => {
  const { year, month } = parseISODate(monthStart(iso));
  return toISODate(year, month, daysInMonth(year, month));
};

/** Resolves a preset to an inclusive { from, to } (null = open-ended). */
export function resolveDateRange(preset, today, custom = {}) {
  switch (preset) {
    case 'today': return { from: today, to: today };
    case '7d': return { from: addDays(today, -6), to: today };
    case '30d': return { from: addDays(today, -29), to: today };
    case 'this_month': return { from: monthStart(today), to: monthEnd(today) };
    case 'last_month': {
      const d = addMonths(monthStart(today), -1);
      return { from: d, to: monthEnd(d) };
    }
    case 'this_year': return { from: `${today.slice(0, 4)}-01-01`, to: `${today.slice(0, 4)}-12-31` };
    case 'custom': {
      let { from = null, to = null } = custom;
      if (from && to && from > to) [from, to] = [to, from]; // forgive reversed input
      return { from: from || null, to: to || null };
    }
    default: return { from: null, to: null };
  }
}

// ---- Rows, filters, summaries ---------------------------------------------------------

/** Joins each call with its contact. Newest first (by actual call time). */
export function enrichCalls(calls, contacts) {
  const byId = new Map(contacts.map((c) => [c.id, c]));
  return calls
    .map((call) => ({ call, contact: byId.get(call.contact_id) || null }))
    .sort((a, b) => b.call.called_at.localeCompare(a.call.called_at) || b.call.created_at.localeCompare(a.call.created_at));
}

/**
 * @param rows  from enrichCalls()
 * @param f     { from, to, outcome ('connected'|'unanswered'|'no_answer'|'busy'|'call_back_required'), category, contact, q }
 */
export function filterCalls(rows, f = {}) {
  const q = String(f.q ?? '').trim().toLowerCase();
  return rows.filter(({ call, contact }) => {
    if (f.from && call.call_date < f.from) return false;
    if (f.to && call.call_date > f.to) return false;
    if (f.outcome === 'unanswered' ? !isUnanswered(call.outcome) : f.outcome && call.outcome !== f.outcome) return false;
    if (f.category && contact?.category !== f.category) return false;
    if (f.contact && call.contact_id !== f.contact) return false;
    if (q && !`${contact?.full_name ?? ''} ${call.notes ?? ''}`.toLowerCase().includes(q)) return false;
    if (f.hideErrors && call.error) return false;
    return true;
  });
}

/** Counts calls. Calls marked "recorded in error" are left out. */
export function summarize(allCalls) {
  const calls = allCalls.filter((c) => !c.error);
  const byOutcome = { connected: 0, no_answer: 0, busy: 0, call_back_required: 0 };
  const reached = new Set();
  const called = new Set();
  for (const c of calls) {
    byOutcome[c.outcome] = (byOutcome[c.outcome] || 0) + 1;
    called.add(c.contact_id);
    if (isConnected(c.outcome)) reached.add(c.contact_id);
  }
  const total = calls.length;
  const connected = byOutcome.connected;
  return {
    total,
    connected,
    unanswered: total - connected,
    byOutcome,
    connectionRate: total ? Math.round((connected / total) * 100) : 0,
    peopleReached: reached.size,
    peopleCalled: called.size,
  };
}

/** Groups rows by call date (newest day first), keeping row order inside each day. */
export function groupByDay(rows) {
  const out = [];
  for (const r of rows) {
    const last = out.at(-1);
    if (last && last.date === r.call.call_date) last.rows.push(r);
    else out.push({ date: r.call.call_date, rows: [r] });
  }
  return out;
}

// ---- Reports ----------------------------------------------------------------------------

function byCategory(calls, contactsById) {
  return categoryOptions().map(({ value, label }) => {
    const list = calls.filter((c) => contactsById.get(c.contact_id)?.category === value);
    const s = summarize(list);
    return { category: value, label, calls: s.total, connected: s.connected, unanswered: s.unanswered, people: s.peopleReached };
  }).filter((r) => r.calls > 0);
}

function topContacts(calls, contactsById, n = 5) {
  const counts = new Map();
  for (const c of calls) {
    if (!isConnected(c.outcome)) continue;
    counts.set(c.contact_id, (counts.get(c.contact_id) || 0) + 1);
  }
  return [...counts.entries()]
    .map(([id, connected]) => ({ contact: contactsById.get(id), connected }))
    .filter((x) => x.contact)
    .sort((a, b) => b.connected - a.connected || a.contact.full_name.localeCompare(b.contact.full_name))
    .slice(0, n);
}

/** Contacts that existed during the period (created on or before its last day). */
const existedBy = (contacts, end) => contacts.filter((c) => toLocalISODate(c.created_at) <= end); // IST date

/** Contacts that existed in the period but had no connected call in it (least recently called first). */
function notReachedIn(callsInPeriod, contacts, end) {
  const reached = new Set(callsInPeriod.filter((c) => isConnected(c.outcome)).map((c) => c.contact_id));
  return existedBy(contacts, end)
    .filter((c) => !reached.has(c.id))
    .sort((a, b) => (a.last_call_date ?? '').localeCompare(b.last_call_date ?? '') || a.full_name.localeCompare(b.full_name));
}

function coverage(callsInPeriod, contacts, end) {
  const pool = existedBy(contacts, end);
  const reached = new Set(callsInPeriod.filter((c) => isConnected(c.outcome)).map((c) => c.contact_id));
  const reachedInPool = pool.filter((c) => reached.has(c.id)).length;
  return { reached: reachedInPool, total: pool.length, percent: pool.length ? Math.round((reachedInPool / pool.length) * 100) : 0 };
}

/**
 * Monthly report.
 * @param month 'YYYY-MM'
 */
export function monthlyReport(allCalls, contacts, month) {
  const calls = allCalls.filter((c) => !c.error);
  const from = `${month}-01`;
  const to = monthEnd(from);
  const inMonth = calls.filter((c) => c.call_date >= from && c.call_date <= to);
  const contactsById = new Map(contacts.map((c) => [c.id, c]));
  const { year, month: m } = parseISODate(from);
  const days = Array.from({ length: daysInMonth(year, m) }, (_, i) => {
    const date = toISODate(year, m, i + 1);
    const list = inMonth.filter((c) => c.call_date === date);
    const connected = list.filter((c) => isConnected(c.outcome)).length;
    return { key: date, label: String(i + 1), connected, unanswered: list.length - connected };
  });
  return { period: month, from, to, summary: summarize(inMonth), buckets: days, byCategory: byCategory(inMonth, contactsById), topContacts: topContacts(inMonth, contactsById), coverage: coverage(inMonth, contacts, to), notReached: notReachedIn(inMonth, contacts, to) };
}

const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Yearly report.
 * @param year 'YYYY'
 */
export function yearlyReport(allCalls, contacts, year) {
  const calls = allCalls.filter((c) => !c.error);
  const from = `${year}-01-01`;
  const to = `${year}-12-31`;
  const inYear = calls.filter((c) => c.call_date >= from && c.call_date <= to);
  const contactsById = new Map(contacts.map((c) => [c.id, c]));
  const months = MONTH_LABELS.map((label, i) => {
    const key = `${year}-${String(i + 1).padStart(2, '0')}`;
    const list = inYear.filter((c) => c.call_date.startsWith(key));
    const connected = list.filter((c) => isConnected(c.outcome)).length;
    return { key, label, connected, unanswered: list.length - connected };
  });
  const notReached = notReachedIn(inYear, contacts, to);
  return { period: year, from, to, summary: summarize(inYear), buckets: months, byCategory: byCategory(inYear, contactsById), topContacts: topContacts(inYear, contactsById), coverage: coverage(inYear, contacts, to), notReached };
}

/** Years that have calls, plus the current year, newest first. */
export function reportYears(calls, today) {
  const set = new Set(calls.map((c) => c.call_date.slice(0, 4)));
  set.add(today.slice(0, 4));
  return [...set].sort().reverse();
}
