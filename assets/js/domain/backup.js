// Versioned JSON backup format - build, validate and plan imports.
// Pure logic (no storage, no DOM) so it is unit-tested in Node and reused
// unchanged in Phase 2 to migrate demo data into Supabase.
//
// File layout (schema_version 2; version 1 files are migrated on import):
// {
//   "format": "connection-manager-backup",
//   "schema_version": 2,
//   "app_version": "0.3.0",
//   "exported_at": "2026-11-24T10:00:00.000Z",           (UTC instant)
//   "source": "demo",
//   "account": { "id", "email", "full_name" },            (shown in the preview only)
//   "counts": { "contacts": n, "call_history": n, "reminders": n, "call_annotations": n },
//   "checksum": "sha256:<hex of JSON.stringify(data)>",   (null on insecure pages)
//   "data": { "contacts": [...], "call_history": [...], "reminders": [...],
//             "call_annotations": [...], "user_settings": {...} }
// }
// Dates ("YYYY-MM-DD") are calendar dates in India (IST); timestamps are UTC
// instants. user_settings.timezone is always "Asia/Kolkata" and ignored on import.
// Optional fields added in v0.3 (absent in older files): calls.schedule_before,
// contacts.version, calls.completed_reminder_ids, reminders.repeat_anchor, reminders.completed_by_call_id,
// call_annotations.effects.

import { SCHEMA_VERSION, DEFAULT_SETTINGS, CALL_ANNOTATION_TYPES, LIMITS, APP_TIME_ZONE, categoryOptions } from './constants.js';
import { isValidISODate, CALL_OUTCOMES, toLocalISODate, daysBetween } from './scheduler.js';
import { validateContact, validateReminder, validateSettings, isUUID, phoneMatchKey, normalizeName, normalizeCustomCategories } from './validation.js';
import { isValidTime } from './time.js';

export const BACKUP_FORMAT = 'connection-manager-backup';
export const MAX_BACKUP_BYTES = 10 * 1024 * 1024;

const COLLECTIONS = ['contacts', 'call_history', 'reminders', 'call_annotations'];

// ---- Canonical record shapes (unknown fields are dropped) --------------------

const CONTACT_FIELDS = ['id', 'full_name', 'mobile_number', 'mobile_number_2', 'email', 'category', 'priority', 'call_frequency_value',
  'call_frequency_unit', 'last_call_date', 'next_call_date', 'birthday', 'groups', 'notes', 'version', 'created_at', 'updated_at'];
// schedule_before / completed_reminder_ids (v0.3, optional): what recording the
// call changed, so marking it as recorded in error can undo exactly that.
const CALL_FIELDS = ['id', 'contact_id', 'call_date', 'called_at', 'outcome', 'notes', 'follow_up_date', 'resets_schedule',
  'schedule_before', 'completed_reminder_ids', 'created_at'];
const REMINDER_FIELDS = ['id', 'contact_id', 'type', 'title', 'notes', 'due_date', 'repeat', 'status', 'completed_at',
  'source_call_id', 'snoozed_from', 'repeat_anchor', 'completed_by_call_id', 'created_at', 'updated_at'];
const ANNOTATION_FIELDS = ['id', 'call_id', 'type', 'reason', 'created_at', 'withdrawn_at', 'effects'];
const SETTINGS_FIELDS = Object.keys(DEFAULT_SETTINGS);

export const pick = (obj, fields) => Object.fromEntries(fields.map((f) => [f, obj?.[f] ?? null]));

// A real instant: a valid calendar date (no 30 Feb), hour 00-23, minute 00-59, year 1900-2999.
// (Date.parse alone accepts impossible dates and years the date helpers cannot handle.)
function isTimestamp(v) {
  if (typeof v !== 'string') return false;
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
  if (!m) return false;
  const year = Number(m[1]);
  if (year < 1900 || year > 2999 || Number(m[4]) > 23 || Number(m[5]) > 59) return false;
  return isValidISODate(`${m[1]}-${m[2]}-${m[3]}`) && !Number.isNaN(Date.parse(v));
}
const uuidList = (v) => (Array.isArray(v) ? v.filter((x) => isUUID(x)) : []);
const optionalDate = (v) => (isValidISODate(v) ? v : null);

/** Optional helper fields of a call record (dropped if not in the expected shape). */
function callExtras(raw) {
  const out = {};
  const s = raw.schedule_before;
  if (s && typeof s === 'object' && !Array.isArray(s)) {
    out.schedule_before = {
      last_call_date: optionalDate(s.last_call_date),
      next_call_date: optionalDate(s.next_call_date),
      call_frequency_value: Number.isInteger(s.call_frequency_value) ? s.call_frequency_value : null,
      call_frequency_unit: typeof s.call_frequency_unit === 'string' ? s.call_frequency_unit : null,
    };
  }
  if (Array.isArray(raw.completed_reminder_ids)) out.completed_reminder_ids = uuidList(raw.completed_reminder_ids);
  return out;
}

// ---- Checksum ---------------------------------------------------------------------

export async function sha256Hex(text) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null; // insecure context (e.g. LAN IP) - checksum skipped
  const buf = await subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

// ---- Build ------------------------------------------------------------------------

export async function buildBackup({ dataset, account, appVersion, source = 'demo', now = new Date() }) {
  const callIds = new Set(dataset.call_history.map((c) => c.id));
  const data = {
    contacts: dataset.contacts.map((c) => pick(c, CONTACT_FIELDS)),
    call_history: dataset.call_history.map((c) => pick(c, CALL_FIELDS)),
    // completed_by_call_id is written only when the record has it (absent = saved before v0.3).
    reminders: dataset.reminders.map((r) => {
      const out = pick(r, REMINDER_FIELDS);
      if (!('completed_by_call_id' in r)) delete out.completed_by_call_id;
      return out;
    }),
    // Notes whose call no longer exists (left by deletes before v0.3) are not exported.
    call_annotations: (dataset.call_annotations || []).filter((a) => callIds.has(a.call_id)).map((a) => pick(a, ANNOTATION_FIELDS)),
    // The timezone field stays in the format for compatibility and is always Asia/Kolkata.
    user_settings: pick({ ...DEFAULT_SETTINGS, ...dataset.user_settings, timezone: APP_TIME_ZONE }, SETTINGS_FIELDS),
  };
  const hex = await sha256Hex(JSON.stringify(data));
  return {
    format: BACKUP_FORMAT,
    schema_version: SCHEMA_VERSION,
    app_version: appVersion,
    exported_at: now.toISOString(),
    source,
    account: account ? { id: account.id, email: account.email, full_name: account.full_name } : null,
    counts: { contacts: data.contacts.length, call_history: data.call_history.length, reminders: data.reminders.length, call_annotations: data.call_annotations.length },
    checksum: hex ? `sha256:${hex}` : null,
    data,
  };
}

export function backupFileName(now = new Date()) {
  const d = now.toISOString().slice(0, 16).replace('T', '-').replace(':', '');
  return `connection-manager-backup-${d}.json`;
}

// ---- Schema migrations ------------------------------------------------------------
// When the format changes, add `n: (backup) => backupAtVersionNPlus1` here.
const MIGRATIONS = {
  // v1 → v2: no call annotations existed yet.
  1: (b) => ({
    ...b,
    schema_version: 2,
    data: { ...b.data, call_annotations: Array.isArray(b.data?.call_annotations) ? b.data.call_annotations : [] },
    counts: b.counts ? { ...b.counts, call_annotations: Array.isArray(b.data?.call_annotations) ? b.data.call_annotations.length : 0 } : b.counts,
  }),
};

function migrate(backup) {
  let b = backup;
  while (b.schema_version < SCHEMA_VERSION) {
    const step = MIGRATIONS[b.schema_version];
    if (!step) throw new Error(`No migration from schema version ${b.schema_version}.`);
    b = step(b);
  }
  return b;
}

// ---- Validate ---------------------------------------------------------------------

/**
 * Parses and validates a backup file's text (or an already-parsed object).
 * Never throws for bad input - returns { ok:false, errors }.
 *
 * @returns {Promise<{ ok: boolean, errors: string[], warnings: string[],
 *   data?: {contacts, call_history, reminders, user_settings},
 *   meta?: { exported_at, source, account, schema_version, app_version },
 *   counts?: { contacts, call_history, reminders } }>}
 */
export async function validateBackup(input, { today, now = new Date(), maxErrors = 25 } = {}) {
  const errors = [];
  // Nothing in a backup can be later than today in India (IST): dates are compared
  // with today's IST date, timestamps by their IST date. Without `today`, the
  // date checks are skipped and timestamps are compared with `now`.
  const isFuture = (ts) => (today ? toLocalISODate(ts, APP_TIME_ZONE) > today : Date.parse(ts) > now.getTime());
  const latestCallDate = today || null;
  const warnings = [];
  const fail = (msg) => ({ ok: false, errors: [msg], warnings });

  let obj = input;
  if (typeof input === 'string') {
    if (input.length > MAX_BACKUP_BYTES) return fail('The file is larger than 10 MB, which is too big for a backup of this app.');
    if (!input.trim()) return fail('The file is empty.');
    try {
      obj = JSON.parse(input);
    } catch {
      return fail('The file is not valid JSON. Choose a backup file exported from Connection Manager.');
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return fail('The file does not contain a Connection Manager backup.');
  if (obj.format !== BACKUP_FORMAT) return fail('This is not a Connection Manager backup file (unknown "format").');
  if (!Number.isInteger(obj.schema_version) || obj.schema_version < 1) return fail('The backup has an invalid schema version.');
  if (obj.schema_version > SCHEMA_VERSION) {
    return fail(`This backup was created by a newer version of the app (schema ${obj.schema_version}). Update the app before importing it.`);
  }
  // The checksum covers the data exactly as exported, so read it before migrating.
  const exportedDataJSON = JSON.stringify(obj.data ?? null);
  try {
    obj = migrate(obj);
  } catch (err) {
    return fail(err.message);
  }
  const d = obj.data;
  if (!d || typeof d !== 'object') return fail('The backup has no "data" section.');
  for (const c of COLLECTIONS) {
    if (!Array.isArray(d[c])) return fail(`The backup's "${c}" section is missing or not a list.`);
  }

  // Integrity: counts and checksum.
  if (obj.counts && typeof obj.counts === 'object') {
    for (const c of COLLECTIONS) {
      if (c in obj.counts && obj.counts[c] !== d[c].length) {
        errors.push(`The file says it has ${obj.counts[c]} ${c.replace('_', ' ')} but contains ${d[c].length}. The file may be incomplete.`);
      }
    }
  }
  if (typeof obj.checksum === 'string' && obj.checksum.startsWith('sha256:')) {
    const hex = await sha256Hex(exportedDataJSON);
    if (hex && `sha256:${hex}` !== obj.checksum) {
      warnings.push('The file contents changed after it was exported (checksum mismatch). Every record is still validated before import.');
    } else if (!hex) {
      warnings.push('The checksum could not be verified on this page (browsers allow it only on a secure address such as localhost). Every record is still validated before import.');
    }
  } else {
    warnings.push('The file has no checksum, so it cannot be checked for accidental changes.');
  }

  const push = (msg) => {
    if (errors.length < maxErrors) errors.push(msg);
    else if (errors.length === maxErrors) errors.push('…more problems not shown.');
  };

  // Contacts may use the file's own categories (Settings › Categories). If that
  // list is invalid it is not used (see Settings below), so neither are its names here.
  const fileCategories = normalizeCustomCategories(d.user_settings?.custom_categories ?? []);
  const categories = categoryOptions(fileCategories.error ? [] : fileCategories.value);

  // Contacts
  const contactIds = new Set();
  const contacts = [];
  d.contacts.forEach((raw, i) => {
    const where = `Contact #${i + 1}${raw?.full_name ? ` (${String(raw.full_name).slice(0, 40)})` : ''}`;
    if (!raw || typeof raw !== 'object') return push(`${where}: not a valid record.`);
    if (!isUUID(raw.id)) return push(`${where}: missing or invalid id.`);
    if (contactIds.has(raw.id)) return push(`${where}: duplicate id ${raw.id}.`);
    const { value, errors: fe } = validateContact(raw, { today, categories });
    const first = Object.entries(fe)[0];
    if (first) return push(`${where}: ${first[0]} - ${first[1]}`);
    if (!isTimestamp(raw.created_at) || !isTimestamp(raw.updated_at)) return push(`${where}: invalid created/updated time.`);
    if (isFuture(raw.created_at) || isFuture(raw.updated_at)) return push(`${where}: created/updated time is in the future.`);
    contactIds.add(raw.id);
    // version (v0.3, optional): kept when it is a whole number ≥ 0.
    contacts.push({ id: raw.id, ...value, ...(Number.isInteger(raw.version) && raw.version >= 0 ? { version: raw.version } : {}), created_at: raw.created_at, updated_at: raw.updated_at });
  });

  // Call history
  const callIds = new Set();
  const call_history = [];
  d.call_history.forEach((raw, i) => {
    const where = `Call #${i + 1}`;
    if (!raw || typeof raw !== 'object') return push(`${where}: not a valid record.`);
    if (!isUUID(raw.id)) return push(`${where}: missing or invalid id.`);
    if (callIds.has(raw.id)) return push(`${where}: duplicate id ${raw.id}.`);
    if (!contactIds.has(raw.contact_id)) return push(`${where}: refers to a contact that is not in the file.`);
    if (!isValidISODate(raw.call_date)) return push(`${where}: invalid call date.`);
    if (latestCallDate && raw.call_date > latestCallDate) return push(`${where}: the call date is in the future.`);
    if (!isTimestamp(raw.called_at)) return push(`${where}: invalid call time.`);
    // The call date is the IST date of its time (one day of leeway for data saved before the app was India-only).
    if (Math.abs(daysBetween(toLocalISODate(raw.called_at, APP_TIME_ZONE), raw.call_date)) > 1) return push(`${where}: the call date does not match the call time.`);
    if (isFuture(raw.called_at)) return push(`${where}: the call time is in the future.`);
    if (!CALL_OUTCOMES[raw.outcome]) return push(`${where}: unknown outcome "${raw.outcome}".`);
    if (raw.follow_up_date != null && !isValidISODate(raw.follow_up_date)) return push(`${where}: invalid follow-up date.`);
    if (raw.follow_up_date != null && raw.follow_up_date < raw.call_date) return push(`${where}: the follow-up date is before the call date.`);
    if (raw.notes != null && typeof raw.notes !== 'string') return push(`${where}: notes must be text.`);
    if ((raw.notes ?? '').trim().length > LIMITS.CALL_NOTES) return push(`${where}: notes are longer than ${LIMITS.CALL_NOTES} characters.`);
    if (!isTimestamp(raw.created_at)) return push(`${where}: invalid created time.`);
    if (isFuture(raw.created_at)) return push(`${where}: created time is in the future.`);
    callIds.add(raw.id);
    call_history.push({
      id: raw.id, contact_id: raw.contact_id, call_date: raw.call_date, called_at: raw.called_at, outcome: raw.outcome,
      notes: (raw.notes ?? '').trim(), follow_up_date: raw.follow_up_date ?? null,
      resets_schedule: Boolean(raw.resets_schedule), ...callExtras(raw), created_at: raw.created_at,
    });
  });

  // Reminders
  const reminderIds = new Set();
  const reminders = [];
  d.reminders.forEach((raw, i) => {
    const where = `Reminder #${i + 1}`;
    if (!raw || typeof raw !== 'object') return push(`${where}: not a valid record.`);
    if (!isUUID(raw.id)) return push(`${where}: missing or invalid id.`);
    if (reminderIds.has(raw.id)) return push(`${where}: duplicate id ${raw.id}.`);
    if (raw.contact_id != null && !contactIds.has(raw.contact_id)) return push(`${where}: refers to a contact that is not in the file.`);
    const { value, errors: fe } = validateReminder(raw);
    const first = Object.entries(fe)[0];
    if (first) return push(`${where}: ${first[0]} - ${first[1]}`);
    if (raw.completed_at != null && !isTimestamp(raw.completed_at)) return push(`${where}: invalid completed time.`);
    if (raw.source_call_id != null && !isUUID(raw.source_call_id)) return push(`${where}: invalid source call id.`);
    if (!isTimestamp(raw.created_at) || !isTimestamp(raw.updated_at)) return push(`${where}: invalid created/updated time.`);
    if (isFuture(raw.created_at) || isFuture(raw.updated_at) || (raw.completed_at != null && isFuture(raw.completed_at))) return push(`${where}: a time in the record is in the future.`);
    reminderIds.add(raw.id);
    reminders.push({
      // Done ⇔ completed: a done reminder always has a completion time; an open one has none.
      id: raw.id, ...value, completed_at: value.status === 'done' ? (raw.completed_at ?? raw.updated_at) : null,
      source_call_id: raw.source_call_id && callIds.has(raw.source_call_id) ? raw.source_call_id : null,
      // Optional (v0.3): month-day a yearly reminder repeats on. Anything else is dropped.
      ...(typeof raw.repeat_anchor === 'string' && isValidISODate(`2000-${raw.repeat_anchor}`) ? { repeat_anchor: raw.repeat_anchor } : {}),
      // Optional (v0.3): the call that completed this reminder (null = completed by the user).
      // A link to a call that is not in the file becomes null.
      ...('completed_by_call_id' in raw ? { completed_by_call_id: value.status === 'done' && isUUID(raw.completed_by_call_id) && callIds.has(raw.completed_by_call_id) ? raw.completed_by_call_id : null } : {}),
      created_at: raw.created_at, updated_at: raw.updated_at,
    });
  });

  // Call annotations ("recorded in error" notes). They never change the call itself.
  const annotationIds = new Set();
  const call_annotations = [];
  let orphanNotes = 0;
  d.call_annotations.forEach((raw, i) => {
    const where = `Call note #${i + 1}`;
    if (!raw || typeof raw !== 'object') return push(`${where}: not a valid record.`);
    if (!isUUID(raw.id)) return push(`${where}: missing or invalid id.`);
    if (annotationIds.has(raw.id)) return push(`${where}: duplicate id ${raw.id}.`);
    // A note for a call that is not in the file (left behind when a contact was
    // deleted before v0.3) has nothing to annotate - it is left out, with a warning.
    if (isUUID(raw.call_id) && !callIds.has(raw.call_id) && !d.call_history.some((c) => c?.id === raw.call_id)) {
      orphanNotes += 1;
      return undefined;
    }
    if (!callIds.has(raw.call_id)) return push(`${where}: refers to a call that is not in the file.`);
    if (!CALL_ANNOTATION_TYPES.includes(raw.type)) return push(`${where}: unknown type "${raw.type}".`);
    if (typeof raw.reason !== 'string' || !raw.reason.trim() || raw.reason.length > LIMITS.ERROR_REASON) return push(`${where}: a reason of up to ${LIMITS.ERROR_REASON} characters is required.`);
    if (!isTimestamp(raw.created_at) || (raw.withdrawn_at != null && !isTimestamp(raw.withdrawn_at))) return push(`${where}: invalid time.`);
    if (isFuture(raw.created_at)) return push(`${where}: created time is in the future.`);
    annotationIds.add(raw.id);
    const effects = raw.effects && typeof raw.effects === 'object' ? { reopened: uuidList(raw.effects.reopened), dismissed: uuidList(raw.effects.dismissed) } : null;
    call_annotations.push({ id: raw.id, call_id: raw.call_id, type: raw.type, reason: raw.reason.trim(), created_at: raw.created_at, withdrawn_at: raw.withdrawn_at ?? null, effects });
  });
  if (orphanNotes) {
    warnings.push(`${orphanNotes} call note${orphanNotes === 1 ? '' : 's'} referred to calls that are not in the file and will be left out. (They were left behind when a contact was deleted; no call or contact is affected.)`);
  }

  // Settings (optional; invalid values fall back to defaults with a warning)
  let user_settings = { ...DEFAULT_SETTINGS };
  if (d.user_settings && typeof d.user_settings === 'object') {
    const candidate = pick({ ...DEFAULT_SETTINGS, ...d.user_settings }, SETTINGS_FIELDS);
    candidate.timezone = APP_TIME_ZONE; // the file's zone is ignored (India only)
    const { value, errors: se } = validateSettings(candidate);
    if (Object.keys(se).length) warnings.push('Some settings in the file were invalid and will use default values.');
    for (const k of SETTINGS_FIELDS) if (!(k in se) && value[k] !== undefined) user_settings[k] = value[k];
    if (user_settings.reminder_time && !isValidTime(user_settings.reminder_time)) user_settings.reminder_time = DEFAULT_SETTINGS.reminder_time;
  }

  if (errors.length) return { ok: false, errors, warnings };

  return {
    ok: true,
    errors,
    warnings,
    data: { contacts, call_history, reminders, call_annotations, user_settings },
    counts: { contacts: contacts.length, call_history: call_history.length, reminders: reminders.length, call_annotations: call_annotations.length },
    meta: {
      exported_at: obj.exported_at ?? null,
      source: obj.source ?? null,
      account: obj.account ?? null,
      schema_version: obj.schema_version,
      app_version: obj.app_version ?? null,
    },
  };
}

// ---- Plan -------------------------------------------------------------------------

/**
 * Describes what each import mode would do, so the UI can show it and ask
 * for confirmation before anything changes.
 *
 * replace → current records are removed and the file's records are added.
 * merge   → only records whose id is not already present are added;
 *           existing records are never changed.
 */
export function planImport(incoming, currentIn) {
  const current = { ...currentIn, call_annotations: currentIn.call_annotations || [] };
  const ids = (list) => new Set(list.map((x) => x.id));
  const cur = Object.fromEntries(COLLECTIONS.map((c) => [c, ids(current[c])]));
  const merge = {};
  for (const c of COLLECTIONS) {
    const add = (incoming[c] || []).filter((x) => !cur[c].has(x.id));
    merge[c] = { add: add.length, skip: (incoming[c] || []).length - add.length };
  }
  const existingPhones = new Set(current.contacts.map((c) => phoneMatchKey(c.mobile_number)));
  const possibleDuplicates = incoming.contacts.filter((c) => !cur.contacts.has(c.id) && existingPhones.has(phoneMatchKey(c.mobile_number))).length;
  return {
    replace: {
      remove: { contacts: current.contacts.length, call_history: current.call_history.length, reminders: current.reminders.length },
      add: { contacts: incoming.contacts.length, call_history: incoming.call_history.length, reminders: incoming.reminders.length },
    },
    merge: { ...merge, possibleDuplicates },
    currentIsEmpty: COLLECTIONS.every((c) => current[c].length === 0),
  };
}

// ---- Merge into a server account (new ids) ------------------------------------------

/**
 * "Add new records only" for an account whose server gives every imported record a NEW id
 * (Supabase mode, import_backup). Matching by id alone (planImport) is not enough there: a
 * file imported before holds other ids for the same records, and the server would add them
 * all again (Batch 3.1, bug 2). A record of the file already EXISTS when its id is in the
 * account, or when the same record is there:
 *   contact    same mobile number (phoneMatchKey) and same name (spaces and case ignored)
 *   call       same contact, same moment (called_at) and same outcome
 *   reminder   same contact (or none), type, title (case ignored) and original date
 *              (snoozed_from, else due_date); a birthday reminder of an existing contact always
 *              (the server keeps birthday reminders itself)
 *   call note  same call and same created_at
 * Existing records are never changed. The server accepts only links inside the file, so a new
 * record that links to an existing one (e.g. a new call for a contact you already have) cannot
 * be added: it is counted in `notAdded` and left out, and so is everything that links to it.
 *
 * @returns {{ merge: object, data: object }} merge: { <collection>: { add, skip }, notAdded,
 *   possibleDuplicates } (the counts the preview shows); data: the file's data with only the
 *   records to add (every link inside it), which is what import_backup receives.
 */
export function planServerMerge(incoming, currentIn) {
  const current = { ...currentIn, call_annotations: currentIn.call_annotations || [] };
  const file = Object.fromEntries(COLLECTIONS.map((c) => [c, incoming[c] || []]));
  const lower = (v) => normalizeName(v ?? '').toLowerCase();
  const instant = (ts) => (ts ? Date.parse(ts) : null);
  const firstBy = (list, key) => {
    const m = new Map();
    for (const x of list) if (!m.has(key(x))) m.set(key(x), x.id);
    return m;
  };
  const curIds = Object.fromEntries(COLLECTIONS.map((c) => [c, new Set(current[c].map((x) => x.id))]));
  const exists = Object.fromEntries(COLLECTIONS.map((c) => [c, new Set()]));
  const contactTo = new Map(); // file contact id → the existing contact id
  const callTo = new Map(); // file call id → the existing call id

  const contactKey = (c) => `${phoneMatchKey(c.mobile_number)}|${lower(c.full_name)}`;
  const contactsByKey = firstBy(current.contacts, contactKey);
  for (const c of file.contacts) {
    const to = curIds.contacts.has(c.id) ? c.id : contactsByKey.get(contactKey(c));
    if (to) {
      exists.contacts.add(c.id);
      contactTo.set(c.id, to);
    }
  }
  const callKey = (contactId, k) => `${contactId}|${instant(k.called_at)}|${k.outcome}`;
  const callsByKey = firstBy(current.call_history, (k) => callKey(k.contact_id, k));
  for (const k of file.call_history) {
    const owner = contactTo.get(k.contact_id);
    const to = curIds.call_history.has(k.id) ? k.id : owner ? callsByKey.get(callKey(owner, k)) : undefined;
    if (to) {
      exists.call_history.add(k.id);
      callTo.set(k.id, to);
    }
  }
  const reminderKey = (contactId, r) => `${contactId ?? ''}|${r.type}|${lower(r.title)}|${r.snoozed_from || r.due_date}`;
  const remindersByKey = firstBy(current.reminders, (r) => reminderKey(r.contact_id, r));
  for (const r of file.reminders) {
    if (curIds.reminders.has(r.id)) {
      exists.reminders.add(r.id);
      continue;
    }
    const owner = r.contact_id == null ? null : contactTo.get(r.contact_id);
    if (r.contact_id != null && !owner) continue; // a new contact's reminder is new
    if ((r.type === 'birthday' && owner) || remindersByKey.has(reminderKey(owner, r))) exists.reminders.add(r.id);
  }
  const noteKey = (callId, a) => `${callId}|${instant(a.created_at)}`;
  const notesByKey = firstBy(current.call_annotations, (a) => noteKey(a.call_id, a));
  for (const a of file.call_annotations) {
    const call = callTo.get(a.call_id);
    if (curIds.call_annotations.has(a.id) || (call && notesByKey.has(noteKey(call, a)))) exists.call_annotations.add(a.id);
  }

  // What is new; then leave out every new record that links to a record that is not added.
  const keep = Object.fromEntries(COLLECTIONS.map((c) => [c, new Set(file[c].filter((x) => !exists[c].has(x.id)).map((x) => x.id))]));
  const links = {
    contacts: () => [],
    call_history: (k) => [['contacts', k.contact_id], ...(k.completed_reminder_ids || []).map((id) => ['reminders', id])],
    reminders: (r) => [['contacts', r.contact_id], ['call_history', r.source_call_id], ['call_history', r.completed_by_call_id]],
    call_annotations: (a) => [['call_history', a.call_id], ...[...(a.effects?.reopened || []), ...(a.effects?.dismissed || [])].map((id) => ['reminders', id])],
  };
  const notAdded = Object.fromEntries(COLLECTIONS.map((c) => [c, 0]));
  for (let changed = true; changed;) {
    changed = false;
    for (const c of COLLECTIONS) {
      for (const x of file[c]) {
        if (!keep[c].has(x.id)) continue;
        if (links[c](x).some(([to, id]) => id != null && !keep[to].has(id))) {
          keep[c].delete(x.id);
          notAdded[c] += 1;
          changed = true;
        }
      }
    }
  }

  const existingPhones = new Set(current.contacts.map((c) => phoneMatchKey(c.mobile_number)));
  const merge = Object.fromEntries(COLLECTIONS.map((c) => [c, { add: keep[c].size, skip: exists[c].size }]));
  merge.notAdded = notAdded;
  merge.possibleDuplicates = file.contacts.filter((c) => keep.contacts.has(c.id) && existingPhones.has(phoneMatchKey(c.mobile_number))).length;
  const data = { ...incoming };
  for (const c of COLLECTIONS) data[c] = file[c].filter((x) => keep[c].has(x.id));
  return { merge, data };
}
