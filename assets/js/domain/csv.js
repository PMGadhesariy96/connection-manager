// CSV import / export (Step 1I) - pure functions, no browser APIs.
//
//   parseCSV(text)            → string[][]  (RFC 4180: quotes, "" escapes, commas and
//                                            line breaks inside quotes, BOM, CRLF/LF/CR)
//   toCSV(rows)               → string      (RFC 4180 quoting, CRLF, formula guard)
//   contactsToCSV(contacts)   → file text   (UTF-8 BOM + header row)
//   callsToCSV(calls, contacts)
//   detectColumns(headers)    → { field: columnIndex | -1 }
//   mapRows(rows, mapping, …) → { valid, invalid, duplicates }
//
// Every date is DD/MM/YYYY (Indian format) and every time 12-hour (e.g. 2:30 PM) in India Standard Time (IST).
// The import also reads YYYY-MM-DD and YYYY/MM/DD.
// Cells that a spreadsheet could run as a formula (= + - @ or a control character such as
// tab, carriage return or line feed at the start; fix S4) are written with a leading
// apostrophe; parsing takes that apostrophe off again.

import { APP_TIME_ZONE, PRIORITIES, labelOf, categoryOptions } from './constants.js';
import { toLocalISODate, CALL_OUTCOMES, addDays } from './scheduler.js';
import { toLocalTime } from './time.js';
import { validateContact, duplicateIndex } from './validation.js';

/** Byte order mark: lets Excel open the UTF-8 file with the right characters (e.g. Hindi names). */
export const CSV_BOM = '\uFEFF';

// ---- Parsing ---------------------------------------------------------------------

/**
 * Parses CSV text into rows of cells. Completely empty lines are dropped.
 * Throws an Error if a quoted cell is never closed.
 */
export function parseCSV(text) {
  const s = String(text ?? '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let i = 0;
  const endCell = () => { row.push(cell); cell = ''; };
  const endRow = () => {
    endCell();
    if (row.length > 1 || row[0] !== '') rows.push(row);
    row = [];
  };
  while (i < s.length) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') { cell += '"'; i += 2; continue; }
        quoted = false;
      } else cell += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && cell === '') quoted = true;
    else if (ch === ',') endCell();
    else if (ch === '\r' || ch === '\n') {
      endRow();
      if (ch === '\r' && s[i + 1] === '\n') i += 1;
    } else cell += ch;
    i += 1;
  }
  if (quoted) throw new Error('The file has a quoted value that is never closed (a missing ").');
  if (cell !== '' || row.length) endRow();
  return rows.map((r) => r.map(unguard));
}

// ---- Writing -------------------------------------------------------------------------

// CSV injection (OWASP): a cell that starts with = + - @, or with a control character (tab,
// carriage return, line feed or any other below U+0020, and DEL), may be run as a formula by a
// spreadsheet. Phase 3 fix S4: tab and carriage return were missed before (only = + - @).
const FORMULA_START = /^[=+\-@\u0000-\u001F\u007F]/;
// Apostrophes the user typed in front of such a start are looked through, so that "'=x" also
// gets the guard and comes back from an import exactly as it was typed.
const needsGuard = (v) => FORMULA_START.test(v.replace(/^'+/, ''));
/** "=1+1" → "'=1+1" so a spreadsheet shows it as text instead of running it. */
export const guardFormula = (v) => (needsGuard(v) ? `'${v}` : v);
/** Takes the formula guard off again when a file made by this app is imported. */
const unguard = (v) => (v[0] === "'" && needsGuard(v.slice(1)) ? v.slice(1) : v);

function quoteCell(value) {
  const v = guardFormula(value == null ? '' : String(value));
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** Rows (arrays of cells) → CSV text, lines separated by CRLF (RFC 4180). */
export function toCSV(rows) {
  return rows.map((r) => r.map(quoteCell).join(',')).join('\r\n') + '\r\n';
}

/** 'YYYY-MM-DD' → 'DD/MM/YYYY' (Indian format) for CSV files; empty stays empty. */
export const csvDateOut = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? ''));
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
};

/** An instant → its India time, 12-hour: '00:45' → '12:45 AM', '14:30' → '2:30 PM'. */
const istTime12 = (instant) => {
  const [h, m] = toLocalTime(instant, APP_TIME_ZONE).split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

/** An instant → its India date as DD/MM/YYYY. */
const istDate = (instant) => (instant ? csvDateOut(toLocalISODate(instant, APP_TIME_ZONE)) : '');

export const CONTACT_CSV_HEADERS = Object.freeze([
  'Name', 'Mobile', 'Mobile 2', 'Email', 'Category', 'Priority', 'Call frequency value', 'Call frequency unit',
  'Last call date', 'Next call date', 'Birthday', 'Groups', 'Notes', 'Added on',
]);

/** Contacts → CSV file text (UTF-8 BOM, header row). Groups are separated by "; ". */
export function contactsToCSV(contacts) {
  const rows = [...contacts]
    .sort((a, b) => a.full_name.localeCompare(b.full_name))
    .map((c) => [
      c.full_name, c.mobile_number, c.mobile_number_2 ?? '', c.email ?? '', labelOf(categoryOptions(), c.category), labelOf(PRIORITIES, c.priority),
      c.call_frequency_value, c.call_frequency_unit, csvDateOut(c.last_call_date), csvDateOut(c.next_call_date), csvDateOut(c.birthday),
      (c.groups || []).join('; '), c.notes ?? '', istDate(c.created_at),
    ]);
  return CSV_BOM + toCSV([CONTACT_CSV_HEADERS, ...rows]);
}

export const CALL_CSV_HEADERS = Object.freeze([
  'Date', 'Time (IST)', 'Contact', 'Mobile', 'Outcome', 'Notes', 'Follow-up date', 'Recorded in error',
]);

/**
 * Calls → CSV file text, oldest first. Date (DD/MM/YYYY) and 12-hour time are India Standard Time.
 * `calls` as returned by data.calls.list() (each may carry `error`).
 */
export function callsToCSV(calls, contacts) {
  const byId = new Map(contacts.map((c) => [c.id, c]));
  const rows = [...calls]
    .sort((a, b) => a.called_at.localeCompare(b.called_at) || a.created_at.localeCompare(b.created_at))
    .map((call) => {
      const c = byId.get(call.contact_id);
      return [
        istDate(call.called_at), istTime12(call.called_at), c?.full_name ?? '(deleted contact)', c?.mobile_number ?? '',
        CALL_OUTCOMES[call.outcome]?.label ?? call.outcome, call.notes ?? '', csvDateOut(call.follow_up_date),
        call.error ? `Yes: ${call.error.reason}` : 'No',
      ];
    });
  return CSV_BOM + toCSV([CALL_CSV_HEADERS, ...rows]);
}

// ---- Column mapping --------------------------------------------------------------------

/** App fields a CSV column can fill, with header names recognised automatically. */
export const CSV_FIELDS = Object.freeze([
  { key: 'full_name', label: 'Name', required: true, aliases: ['name', 'full name', 'contact name', 'contact'] },
  { key: 'mobile_number', label: 'Mobile', required: true, aliases: ['mobile', 'phone', 'mobile number', 'phone number', 'mobile no', 'phone no', 'contact number', 'telephone', 'cell'] },
  // Optional second number. Headers must match an alias exactly, so "Mobile 2" never fills Mobile.
  { key: 'mobile_number_2', label: 'Mobile 2', aliases: ['mobile 2', 'mobile2', 'phone 2', 'phone2', 'mobile number 2', 'phone number 2', 'second mobile', 'second number', 'alternate number', 'alternate mobile', 'alternative number', 'other number'] },
  { key: 'email', label: 'Email', aliases: ['email', 'e mail', 'email address'] },
  { key: 'category', label: 'Category', aliases: ['category'] },
  { key: 'priority', label: 'Priority', aliases: ['priority'] },
  { key: 'call_frequency_value', label: 'Call frequency value', aliases: ['call frequency value', 'frequency value'] },
  { key: 'call_frequency_unit', label: 'Call frequency unit', aliases: ['call frequency unit', 'frequency unit'] },
  { key: 'last_call_date', label: 'Last call date', aliases: ['last call date', 'last call', 'last called', 'last contacted'] },
  // Used only for someone not called yet (as in the Add contact form); with a last call date, the next call is worked out from it.
  { key: 'next_call_date', label: 'Next call date', aliases: ['next call date', 'next call', 'next due'] },
  { key: 'birthday', label: 'Birthday', aliases: ['birthday', 'birth date', 'date of birth', 'dob'] },
  { key: 'groups', label: 'Groups', aliases: ['groups', 'group', 'tags'] },
  { key: 'notes', label: 'Notes', aliases: ['notes', 'note', 'comments'] },
]);

/**
 * A contacts CSV template to fill in (Settings › Download CSV template): one column
 * for every field the import reads, named so the import finds each one by itself,
 * and two example rows (one already called, one not yet) to replace with real
 * contacts. Dates are worked out from `today` so the examples import as they are.
 */
export function contactsTemplateCSV(today) {
  const headers = CSV_FIELDS.map((f) => f.label);
  const example = {
    full_name: ['Asha Rao (example)', 'Ravi Kumar (example)'],
    mobile_number: ['98765 43210', '91234 56789'], // no leading + (the spreadsheet guard would add an apostrophe)
    mobile_number_2: ['99887 76655', ''], // optional: when there are two numbers, Call asks which one to use
    email: ['asha@example.com', ''],
    category: ['Family', 'Business'],
    priority: ['High', 'Medium'],
    call_frequency_value: ['1', '1'],
    call_frequency_unit: ['week', 'month'],
    last_call_date: [csvDateOut(addDays(today, -3)), ''], // already called: the next call is worked out from this
    next_call_date: ['', csvDateOut(addDays(today, 7))], // not called yet: the first call date
    birthday: ['15/08/1990', ''],
    groups: ['College; Gym', 'Work'],
    notes: ['Example row: replace it with your contact or delete it', 'Example row: not called yet, first call on the Next call date'],
  };
  const rows = [0, 1].map((i) => CSV_FIELDS.map((f) => example[f.key][i]));
  return CSV_BOM + toCSV([headers, ...rows]);
}

const headerKey = (h) => String(h ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Matches header names to app fields (case and punctuation ignored, common
 * aliases included). Each column is used for at most one field.
 * @returns {Record<string, number>} field key → column index, or -1 if none
 */
export function detectColumns(headers) {
  const keys = headers.map(headerKey);
  const used = new Set();
  const out = {};
  for (const f of CSV_FIELDS) {
    out[f.key] = -1;
    for (const alias of f.aliases) {
      const idx = keys.findIndex((k, i) => k === alias && !used.has(i));
      if (idx !== -1) {
        out[f.key] = idx;
        used.add(idx);
        break;
      }
    }
  }
  return out;
}

/** Any of these → YYYY-MM-DD:
 *  YYYY-MM-DD, YYYY/MM/DD or YYYY.MM.DD (year first);
 *  DD/MM/YYYY, DD-MM-YYYY or DD.MM.YYYY (Indian, day first, as a spreadsheet in India may save it).
 *  Day and month may be one digit. Anything else is passed on as is, so validation reports it. */
function csvDate(v) {
  const pad = (n) => n.padStart(2, '0');
  let m = /^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/.exec(v);
  if (m) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(v);
  return m ? `${m[3]}-${pad(m[2])}-${pad(m[1])}` : v;
}

/** 'Months' → 'month'. */
const csvUnit = (v) => v.toLowerCase().replace(/s$/, '');

/**
 * Turns data rows into contact inputs and sorts them into valid rows, invalid
 * rows (first error only), duplicates (same name and number as an existing
 * contact or an earlier row: skipped) and possible duplicates (only the name or
 * only the number matches: imported only if the user selects them). Row numbers are spreadsheet rows: the header is row 1.
 * Empty cells: category → Other (also when the file has no Category column); call frequency → the user's default.
 * Priority is required: an empty cell makes the row invalid.
 *
 * @param {string[][]} rows      data rows (without the header)
 * @param {Record<string, number>} mapping  from detectColumns (or changed by the user)
 * @param {{ existing: object[], today: string, defaultFrequency: { value, unit }, categories?: object[] }} opts
 *   categories: allowed categories (default: built-in + your own from Settings › Categories)
 * @returns {{ valid: object[], invalid: {row, name, error}[], duplicates: {row, name, reason}[], possible: {row, name, reason, value}[] }}
 */
export function mapRows(rows, mapping, { existing = [], today, defaultFrequency = { value: 1, unit: 'month' }, categories = categoryOptions() }) {
  const valid = [];
  const invalid = [];
  const duplicates = [];
  const possible = []; // { row, name, reason, value }: imported only if the user selects them
  const existingIndex = duplicateIndex(existing);
  const accepted = duplicateIndex(); // { id: row number, full_name, mobile_number } of earlier rows that may be imported
  rows.forEach((cells, i) => {
    const row = i + 2;
    if (cells.every((c) => !String(c).trim())) return; // blank row
    const get = (key) => (mapping[key] >= 0 ? String(cells[mapping[key]] ?? '').trim() : '');
    const input = {
      full_name: get('full_name'),
      mobile_number: get('mobile_number'),
      mobile_number_2: get('mobile_number_2'),
      email: get('email'),
      category: get('category') || 'other',
      priority: get('priority'),
      call_frequency_value: get('call_frequency_value') || defaultFrequency.value,
      call_frequency_unit: csvUnit(get('call_frequency_unit')) || defaultFrequency.unit,
      last_call_date: csvDate(get('last_call_date')),
      next_call_date: csvDate(get('next_call_date')),
      birthday: csvDate(get('birthday')),
      groups: get('groups').split(/[;,]/),
      notes: get('notes'),
    };
    const name = input.full_name || '(no name)';
    const { value, errors } = validateContact(input, { today, categories });
    // An empty Priority cell is an error in a file (never a guessed value).
    if (!input.priority) errors.priority = `Priority is empty: use ${PRIORITIES.map((o) => o.label).join(', ')}.`;
    const first = Object.values(errors)[0];
    if (first) {
      invalid.push({ row, name, error: first });
      return;
    }
    // Same name AND same number: a duplicate, skipped. Only one of them matches: a possible
    // duplicate, listed for the user to choose (never imported, and never merged, automatically).
    const vsExisting = existingIndex.classify(value);
    const vsFile = accepted.classify(value);
    const where = (m) => (m === vsExisting ? `${m.contact.full_name} (already in your contacts)` : `row ${m.contact.id} in this file`);
    const exact = [vsExisting, vsFile].find((m) => m?.kind === 'duplicate');
    if (exact) {
      duplicates.push({ row, name, reason: `${capitalize(exact.reasons.join(' and '))} as ${where(exact)}` });
      return;
    }
    accepted.add({ id: row, full_name: value.full_name, mobile_number: value.mobile_number });
    const partial = vsExisting || vsFile;
    if (partial) {
      possible.push({ row, name, reason: `${capitalize(partial.reasons.join(' and '))} as ${where(partial)}`, value: { ...value, row } });
      return;
    }
    valid.push({ ...value, row });
  });
  return { valid, invalid, duplicates, possible };
}

const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);
