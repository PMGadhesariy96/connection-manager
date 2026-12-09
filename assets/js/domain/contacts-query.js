// Contacts page queries - pure functions (search, advanced filters, sorting,
// duplicate grouping, quick-filter counts). No DOM, no storage.

import { getCallStatus, CALL_STATUS, frequencyPresetKey, contactFrequency, daysBetween, compareByPriority, compareByDueDate } from './scheduler.js';
import { matchesSearch } from './stats.js';
import { phoneMatchKey, normalizeName } from './validation.js';

/** Quick filters shown as chips. 'all' means no status filter. */
export const QUICK_FILTERS = ['all', 'overdue', 'due_today', 'upcoming', 'never', 'duplicates'];

export const LAST_CONTACTED = [
  { value: 'never', label: 'Never called' },
  { value: 'lt30', label: 'In the last 30 days' },
  { value: 'gt30', label: 'More than 30 days ago' },
  { value: 'gt90', label: 'More than 90 days ago' },
  { value: 'gt365', label: 'More than a year ago' },
];

export const SORTS = [
  { value: 'name', label: 'Name A–Z' },
  { value: 'name_desc', label: 'Name Z–A' },
  { value: 'next', label: 'Next call (soonest)' },
  { value: 'last', label: 'Longest since last call' },
  { value: 'priority', label: 'Priority (high first)' },
  { value: 'created', label: 'Recently added' },
];

/**
 * Groups contacts that look like the same person.
 * Two contacts match if they share a phone number (last 10 digits) or the same
 * name (case/space-insensitive).
 * @returns {Map<string, string[]>} contact id → reasons ('same mobile number', 'same name')
 */
export function findDuplicateMap(contacts) {
  const byPhone = new Map();
  const byName = new Map();
  for (const c of contacts) {
    const p = phoneMatchKey(c.mobile_number);
    if (p.length >= 7) byPhone.set(p, [...(byPhone.get(p) || []), c.id]);
    const n = normalizeName(c.full_name).toLowerCase();
    if (n) byName.set(n, [...(byName.get(n) || []), c.id]);
  }
  const out = new Map();
  const mark = (groups, reason) => {
    for (const ids of groups.values()) {
      if (ids.length < 2) continue;
      for (const id of ids) out.set(id, [...new Set([...(out.get(id) || []), reason])]);
    }
  };
  mark(byPhone, 'same mobile number');
  mark(byName, 'same name');
  return out;
}

/** Enriches contacts with status, days since last call and duplicate reasons. */
export function buildContactRows(contacts, { today, upcomingWindowDays = 1 }) {
  const dups = findDuplicateMap(contacts);
  return contacts.map((contact) => {
    const { status, daysUntil } = getCallStatus(contact.next_call_date, today, upcomingWindowDays);
    return {
      contact,
      status,
      daysUntil,
      daysSinceLast: contact.last_call_date ? daysBetween(contact.last_call_date, today) : null,
      duplicateReasons: dups.get(contact.id) || [],
    };
  });
}

function matchesQuick(row, quick) {
  switch (quick) {
    case 'overdue': return row.status === CALL_STATUS.OVERDUE;
    case 'due_today': return row.status === CALL_STATUS.DUE_TODAY;
    case 'upcoming': return row.status === CALL_STATUS.UPCOMING;
    case 'never': return !row.contact.last_call_date;
    case 'duplicates': return row.duplicateReasons.length > 0;
    default: return true;
  }
}

function matchesLast(row, last) {
  const d = row.daysSinceLast;
  switch (last) {
    case 'never': return d === null;
    case 'lt30': return d !== null && d <= 30;
    case 'gt30': return d !== null && d > 30;
    case 'gt90': return d !== null && d > 90;
    case 'gt365': return d !== null && d > 365;
    default: return true;
  }
}

/** Search also looks in notes on the Contacts page. */
function matchesText(contact, q) {
  if (matchesSearch(contact, q)) return true;
  const query = String(q ?? '').trim().toLowerCase();
  return Boolean(query) && String(contact.notes || '').toLowerCase().includes(query);
}

/**
 * @param rows from buildContactRows()
 * @param f { q, quick, category, priority, group, freq ('15d'|'1m'|…|'custom'), last }
 */
export function filterContactRows(rows, f = {}) {
  return rows.filter((r) =>
    matchesText(r.contact, f.q) &&
    matchesQuick(r, f.quick) &&
    (!f.category || r.contact.category === f.category) &&
    (!f.priority || r.contact.priority === f.priority) &&
    (!f.group || (r.contact.groups || []).some((g) => g.toLowerCase() === f.group.toLowerCase())) &&
    (!f.freq || frequencyPresetKey(contactFrequency(r.contact)) === f.freq) &&
    matchesLast(r, f.last));
}

const byName = (a, b) => a.contact.full_name.localeCompare(b.contact.full_name, undefined, { sensitivity: 'base' });

export function sortContactRows(rows, sort = 'name') {
  const list = [...rows];
  switch (sort) {
    case 'name_desc': return list.sort((a, b) => byName(b, a));
    case 'next': return list.sort((a, b) => compareByDueDate(a.contact, b.contact));
    case 'last': // never called first, then the longest time since the last call
      return list.sort((a, b) => (b.daysSinceLast ?? Infinity) - (a.daysSinceLast ?? Infinity) || byName(a, b));
    case 'priority': return list.sort((a, b) => compareByPriority(a.contact, b.contact));
    case 'created': return list.sort((a, b) => b.contact.created_at.localeCompare(a.contact.created_at) || byName(a, b));
    default: return list.sort(byName);
  }
}

/** Counts for the quick-filter chips (before other filters are applied). */
export function quickCounts(rows) {
  const out = Object.fromEntries(QUICK_FILTERS.map((k) => [k, 0]));
  for (const r of rows) for (const k of QUICK_FILTERS) if (matchesQuick(r, k)) out[k] += 1;
  return out;
}

/** Group name → number of contacts in it. */
export function groupCounts(contacts) {
  const map = new Map();
  for (const c of contacts) {
    for (const g of c.groups || []) {
      const key = g.toLowerCase();
      const cur = map.get(key) || { name: g, count: 0 };
      cur.count += 1;
      map.set(key, cur);
    }
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}
