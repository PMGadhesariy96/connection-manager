// ⚠ DEMO ADAPTER - Phase 1 only. Stores data in this browser (localStorage).
//
// Implements the data-service contract that the Supabase adapter will also
// implement in Phase 2. Pages never call this file directly; they use
// services/data-service.js.
//
// Storage layout (one key per demo user, so each write is atomic):
//   cm.demo.data.<userId>      → { schema_version, user_id, contacts, call_history,
//                                  reminders, call_annotations, user_settings, meta,
//                                  undo_log }
//   cm.demo.versions.<userId>  → { versions: [...] } up to 5 previous versions,
//                                newest first, each a full copy of the dataset
//                                taken before a destructive action (import, reset,
//                                delete, bulk change, restore)
//   cm.demo.snapshot.<userId>  → (v0.2 and earlier) a single previous version; read
//                                as the oldest version and removed once migrated
//
// `undo_log` holds targeted undo records for the toast "Undo" button: they put
// back only what that action changed, so later changes are never lost.
//
// Records use UUID ids and the same field names as the future database
// tables, so a JSON backup can be imported into Supabase unchanged.

import { SCHEMA_VERSION, DEFAULT_SETTINGS, MAX_VERSIONS, MAX_UNDO, APP_TIME_ZONE, categoryOptions, categoryKey, labelOf } from '../../domain/constants.js';
import {
  applyCallOutcome, initialNextCallDate, recalculateNextCallDate, todayISO, addMonths, addDays, CALL_OUTCOMES,
} from '../../domain/scheduler.js';
import { planBirthdayReminders, birthdayTitle, findDuplicateReminder, occurrenceDate, snoozeTarget, nextYearlyDate, yearlyAnchor } from '../../domain/reminders.js';
import { isValidISODate } from '../../domain/scheduler.js';
import { LIMITS } from '../../domain/constants.js';
import {
  validateContact, validateCallInput, validateReminder, validateSettings, findDuplicateContacts,
} from '../../domain/validation.js';
import { zonedDateTimeToISO, toLocalTime } from '../../domain/time.js';
import { buildBackup, validateBackup, planImport } from '../../domain/backup.js';
import {
  activeErrorMap, latestConnectedDate as latestConnected, errorSchedulePlan, reminderEffectsOnMark, reminderEffectsOnClear,
  followUpsCompletedBy, reusableFollowUp, followUpTitle, scheduleSnapshot, cascadePlan, mergeReschedulePlan,
  BULK_FIELDS, bulkUndoPlan,
} from '../../domain/call-effects.js';
import { buildSampleData } from '../../data/demo-seed.js';
import { uuid } from '../../core/utilities.js';
import { StorageError } from '../../core/storage.js';
import { ValidationError, NotFoundError, ImportError, ConflictError } from '../errors.js';

const clone = (v) => structuredClone(v);
const hasErrors = (e) => Object.keys(e).length > 0;

export const demoDataKey = (userId) => `demo.data.${userId}`;
export const demoSnapshotKey = (userId) => `demo.snapshot.${userId}`;
export const demoVersionsKey = (userId) => `demo.versions.${userId}`;

export { MAX_VERSIONS, MAX_UNDO };

/**
 * What this adapter can do beyond the shared data-service contract. Pages show a
 * feature only when its capability is true, so a future adapter (Supabase) that
 * lacks one simply hides it - no page code changes, no crash.
 *   undo             Undo button after delete / bulk change  (data.demo.undo)
 *   previousVersions Settings › previous versions + restore   (data.demo.versions / restoreVersion)
 *   resetAndClear    Settings › reset to sample data / delete all data
 *   sampleData       load sample contacts (sign-up, sample account)
 *   storageSummary   Settings › record counts and storage used in this browser
 */
export const DEMO_CAPABILITIES = Object.freeze({
  undo: true, previousVersions: true, resetAndClear: true, sampleData: true, storageSummary: true,
});

const COLLECTIONS = ['contacts', 'call_history', 'reminders', 'call_annotations'];
// Contact fields a bulk change can touch (and its Undo can put back).

/**
 * @param {object} p
 * @param {object} p.store     storage from core/storage.js (localStorage or memory)
 * @param {string} p.userId
 * @param {object} [p.clock]   { now(): Date } - injectable for tests
 * @param {Function} [p.onChange] called with { collection, action } after each write
 * @param {string} [p.appVersion]
 */
export function createDemoAdapter({ store, userId, clock = { now: () => new Date() }, onChange = () => {}, appVersion = '0.0.0' }) {
  if (!userId) throw new Error('Demo adapter needs a user id.');
  const KEY = demoDataKey(userId);
  const SNAP = demoSnapshotKey(userId);
  const VERS = demoVersionsKey(userId);
  const nowISO = () => clock.now().toISOString();

  /**
   * Records a change to a contact: `version` goes up by one (edit conflicts are
   * detected with it - Phase 2: UPDATE … WHERE version = n) and updated_at is set
   * to now, always later than before even within the same millisecond.
   */
  function touch(record) {
    let t = nowISO();
    if (record.updated_at && t <= record.updated_at) t = new Date(Date.parse(record.updated_at) + 1).toISOString();
    record.updated_at = t;
    record.version = versionOf(record) + 1;
    return t;
  }
  // Contacts saved before v0.3 have no version: they count as version 0 (nothing is rewritten on load).
  const versionOf = (c) => (Number.isInteger(c.version) && c.version >= 0 ? c.version : 0);
  const withVersion = (c) => ({ ...c, version: versionOf(c) });

  // ---- Load / save --------------------------------------------------------

  // Settings revision 2 (v0.2.0): the default "upcoming" window changed from
  // 7 days to 1 day. The setting could not be edited before Step 1J, so a
  // stored 7 is the old default and is upgraded. Applies to saved data,
  // restored versions and imported backups from v0.1.0.
  const SETTINGS_REV = 2;
  function upgradeSettings(settings) {
    if (settings.upcoming_window_days === 7) settings.upcoming_window_days = DEFAULT_SETTINGS.upcoming_window_days;
    return settings;
  }

  function emptyDataset() {
    const t = nowISO();
    return {
      schema_version: SCHEMA_VERSION,
      user_id: userId,
      contacts: [],
      call_history: [],
      reminders: [],
      call_annotations: [],
      user_settings: { ...DEFAULT_SETTINGS, timezone: APP_TIME_ZONE },
      meta: { created_at: t, updated_at: t, seeded: false, settings_rev: SETTINGS_REV },
      undo_log: [],
    };
  }

  /** Fills in fields added in later versions (never removes anything). */
  function normalize(ds) {
    if (!Array.isArray(ds.call_annotations)) ds.call_annotations = []; // data saved before v2
    if (!Array.isArray(ds.undo_log)) ds.undo_log = [];
    ds.user_settings = { ...DEFAULT_SETTINGS, ...ds.user_settings };
    // India only (v0.3): data saved with another zone (e.g. the device's) is set to
    // Asia/Kolkata. Stored dates and instants are NOT converted - they stay exactly
    // as recorded. Saved with the next write.
    ds.user_settings.timezone = APP_TIME_ZONE;
    if ((ds.meta?.settings_rev ?? 1) < SETTINGS_REV) {
      upgradeSettings(ds.user_settings);
      ds.meta = { ...ds.meta, settings_rev: SETTINGS_REV }; // saved with the next write
    }
    return ds;
  }

  const isDataset = (ds) => ds && Array.isArray(ds.contacts) && Array.isArray(ds.call_history) && Array.isArray(ds.reminders);

  /** Reads the dataset. A damaged value throws (StorageError 'corrupt') - it is never silently replaced. */
  function load() {
    const ds = store.getStrict(KEY);
    if (ds === undefined) return emptyDataset();
    if (!isDataset(ds)) {
      throw new StorageError('Saved demo data has an unexpected structure and was not changed. Export it from Settings or reset demo data.', { code: 'corrupt' });
    }
    return normalize(ds);
  }

  /**
   * Keeps birthday reminders in step with contacts' birthdays: exactly one open
   * birthday reminder per contact (no duplicates). Runs before every save.
   * @returns {boolean} true if anything changed
   */
  function syncBirthdays(ds) {
    const plan = planBirthdayReminders(ds.contacts, ds.reminders, todayOf(ds));
    if (!plan.create.length && !plan.remove.length && !plan.retitle.length) return false;
    const t = nowISO();
    const drop = new Set(plan.remove);
    ds.reminders = ds.reminders.filter((r) => !drop.has(r.id));
    for (const { id, title } of plan.retitle) Object.assign(ds.reminders.find((r) => r.id === id), { title, updated_at: t });
    for (const { contact, due_date } of plan.create) {
      ds.reminders.push({
        id: uuid(), contact_id: contact.id, type: 'birthday', title: birthdayTitle(contact.full_name), notes: '', due_date,
        repeat: 'none', status: 'pending', completed_at: null, source_call_id: null, snoozed_from: null, created_at: t, updated_at: t,
      });
    }
    return true;
  }

  function save(ds, collection, action) {
    syncBirthdays(ds);
    ds.meta = { ...ds.meta, updated_at: nowISO() };
    store.set(KEY, ds); // throws StorageError (e.g. quota) → nothing is half-written
    onChange({ collection, action });
  }

  // ---- Previous versions (Settings › Demo data) ------------------------------

  /** Stored versions, newest first. A version left by v0.2 (single snapshot) is included. */
  function readVersions() {
    const v = store.getStrict(VERS);
    if (v !== undefined) return Array.isArray(v?.versions) ? v.versions.filter((x) => x?.id && isDataset(x.dataset)) : [];
    const old = store.get(SNAP, null);
    return isDataset(old?.dataset) ? [{ id: `legacy-${old.taken_at}`, taken_at: old.taken_at, reason: old.reason, dataset: old.dataset }] : [];
  }

  const versionCopy = (ds) => {
    const { undo_log, ...rest } = clone(ds);
    return rest;
  };

  /**
   * Stores a copy of `before` as the newest version (at most MAX_VERSIONS are
   * kept; the oldest is dropped). If storage is too full for all of them, older
   * copies make room; if even this one copy cannot be stored, it throws and the
   * caller's action does not happen.
   * @returns {Function} rollback - puts the version list back exactly as it was
   */
  function keepVersion(before, reason) {
    const previousRaw = store.getStrict(VERS);
    const entry = { id: uuid(), taken_at: nowISO(), reason, dataset: versionCopy(before) };
    let list = [entry, ...readVersions()].slice(0, MAX_VERSIONS);
    for (;;) {
      try {
        store.set(VERS, { versions: list });
        break;
      } catch (err) {
        if (err.code !== 'quota' || list.length <= 1) throw err;
        list = list.slice(0, -1);
      }
    }
    return () => {
      if (previousRaw === undefined) store.remove(VERS);
      else store.trySet(VERS, previousRaw);
    };
  }

  /**
   * Saves `ds` after keeping `before` as a previous version - as one unit:
   * if the save fails, the version list is rolled back, so a failed action
   * never pushes out an older version.
   */
  function saveWithVersion(ds, before, reason, collection, action, { withoutCopyIfFull = false } = {}) {
    let rollback;
    try {
      rollback = keepVersion(before, reason);
    } catch (err) {
      if (err?.code !== 'quota') throw err;
      // Storage is too full for even one previous version. A delete frees space, so it
      // may go ahead WITHOUT a copy - but only when the user agreed (withoutCopyIfFull):
      // the old previous versions are then removed to make room. Undo still works.
      if (!withoutCopyIfFull) {
        throw new StorageError('Browser storage is full, so no copy of your data can be kept before this change.', { code: 'no_room_for_copy', cause: err });
      }
      store.remove(VERS);
      store.remove(SNAP);
      save(ds, collection, action);
      return { withoutCopy: true };
    }
    try {
      save(ds, collection, action);
    } catch (err) {
      rollback();
      throw err;
    }
    store.remove(SNAP); // migrated into the version list
    return { withoutCopy: false };
  }

  // ---- Targeted undo ---------------------------------------------------------------

  function pushUndo(ds, entry) {
    const record = { id: uuid(), created_at: nowISO(), ...entry };
    ds.undo_log = [record, ...(ds.undo_log || [])].slice(0, MAX_UNDO);
    return record.id;
  }

  // Every date and time is India Standard Time - never the device's zone.
  const tzOf = () => APP_TIME_ZONE;
  const todayOf = (ds) => todayISO(tzOf(ds), clock.now());
  const counts = (ds) => ({ contacts: ds.contacts.length, call_history: ds.call_history.length, reminders: ds.reminders.length });
  const isEmpty = (ds) => ds.contacts.length + ds.call_history.length + ds.reminders.length === 0;

  function findContact(ds, id) {
    const c = ds.contacts.find((x) => x.id === id);
    if (!c) throw new NotFoundError('Contact');
    return c;
  }

  function uniqueTargets(ds, ids) {
    const set = new Set(ids);
    if (!set.size) throw new ValidationError({ bulk: 'Select at least one contact.' }, 'Select at least one contact.');
    const targets = ds.contacts.filter((c) => set.has(c.id));
    if (targets.length !== set.size) throw new NotFoundError(`${set.size - targets.length} selected contact(s)`);
    return targets;
  }

  /** Removes contacts with their calls, reminders and call notes (like ON DELETE CASCADE; rule in domain/call-effects.js). Returns the removed rows. */
  function cascadeDelete(ds, idSet) {
    const plan = cascadePlan(ds, idSet);
    const rows = {
      contacts: ds.contacts.filter((c) => plan.contactIds.has(c.id)),
      call_history: ds.call_history.filter((c) => plan.callIds.has(c.id)),
      reminders: ds.reminders.filter((r) => plan.reminderIds.has(r.id)),
      call_annotations: ds.call_annotations.filter((a) => plan.annotationIds.has(a.id)),
    };
    ds.contacts = ds.contacts.filter((c) => !plan.contactIds.has(c.id));
    ds.call_history = ds.call_history.filter((c) => !plan.callIds.has(c.id));
    ds.reminders = ds.reminders.filter((r) => !plan.reminderIds.has(r.id));
    ds.call_annotations = ds.call_annotations.filter((a) => !plan.annotationIds.has(a.id));
    return { rows, removedContacts: rows.contacts.length, removedCalls: rows.call_history.length, removedReminders: rows.reminders.length };
  }

  /** call id → active "recorded in error" note. */
  const activeErrors = (ds) => activeErrorMap(ds.call_annotations || []);

  /** Date of the contact's latest connected call that is not marked as an error (or null). */
  const latestConnectedDate = (ds, contactId, errors = activeErrors(ds)) => latestConnected(ds.call_history, contactId, errors);

  /**
   * Validates a contact edit and works out the next call date (scheduling rule 5):
   * if the frequency or last call date changes, the next call is recalculated
   * from the last call date; otherwise an explicit next_call_date reschedules manually.
   * A last call date earlier than a connected call in Call history is rejected.
   */
  /** Categories a contact may use: the built-in ones plus the user's own (Settings › Categories). */
  const categoriesOf = (ds) => categoryOptions(ds.user_settings?.custom_categories);

  function prepareUpdate(existing, patch, today, latestConnected = null, categories = undefined) {
    const { value, errors } = validateContact({ ...existing, ...patch }, { today, categories });
    if (hasErrors(errors)) return { value, errors };
    if (latestConnected && value.last_call_date !== existing.last_call_date && (!value.last_call_date || value.last_call_date < latestConnected)) {
      errors.last_call_date = `Call history has a connected call on ${latestConnected}, so the last call date cannot be earlier. If that call is wrong, mark it as recorded in error.`;
      return { value, errors };
    }
    const frequency = { value: value.call_frequency_value, unit: value.call_frequency_unit };
    const scheduleInputsChanged =
      value.call_frequency_value !== existing.call_frequency_value ||
      value.call_frequency_unit !== existing.call_frequency_unit ||
      value.last_call_date !== existing.last_call_date;
    value.next_call_date = scheduleInputsChanged
      ? recalculateNextCallDate({ lastCallDate: value.last_call_date, frequency, currentNextCallDate: value.next_call_date, today })
      : value.next_call_date || existing.next_call_date || today;
    return { value, errors };
  }

  // ---- Contacts ------------------------------------------------------------

  const contacts = {
    async list() {
      return clone(load().contacts).map(withVersion).sort((a, b) => a.full_name.localeCompare(b.full_name));
    },

    async get(id) {
      return withVersion(clone(findContact(load(), id)));
    },

    /** Contacts that look like the same person (same phone or same name). */
    async findDuplicates(candidate, { excludeId = null } = {}) {
      return clone(findDuplicateContacts(candidate, load().contacts, { excludeId }));
    },

    async create(input) {
      const ds = load();
      const today = todayOf(ds);
      const { value, errors } = validateContact(input, { today, categories: categoriesOf(ds) });
      if (hasErrors(errors)) throw new ValidationError(errors);
      const frequency = { value: value.call_frequency_value, unit: value.call_frequency_unit };
      const t = nowISO();
      const contact = {
        id: uuid(),
        ...value,
        next_call_date: initialNextCallDate({ lastCallDate: value.last_call_date, frequency, today, firstCallDate: value.next_call_date }),
        version: 0,
        created_at: t,
        updated_at: t,
      };
      ds.contacts.push(contact);
      save(ds, 'contacts', 'create');
      return clone(contact);
    },

    /**
     * Adds several new contacts (CSV import, Step 1I) in ONE atomic save.
     * Every input is validated first; if any is invalid, a ValidationError names
     * its row (input.row, else its position) and nothing is added. Existing
     * contacts are never changed. A previous version is kept first.
     * @returns {{ added: number }}
     */
    async importMany(inputs) {
      const ds = load();
      const before = clone(ds);
      const today = todayOf(ds);
      if (!Array.isArray(inputs) || !inputs.length) {
        throw new ValidationError({ import: 'There are no contacts to import.' }, 'There are no contacts to import.');
      }
      const categories = categoriesOf(ds);
      const values = inputs.map((input, i) => {
        const { value, errors } = validateContact(input ?? {}, { today, categories });
        if (hasErrors(errors)) {
          const [field, msg] = Object.entries(errors)[0];
          throw new ValidationError({ [field]: msg }, `Row ${input?.row ?? i + 1}: ${msg} No contacts were imported.`);
        }
        return value;
      });
      const t = nowISO();
      for (const value of values) {
        const frequency = { value: value.call_frequency_value, unit: value.call_frequency_unit };
        ds.contacts.push({
          id: uuid(),
          ...value,
          next_call_date: initialNextCallDate({ lastCallDate: value.last_call_date, frequency, today, firstCallDate: value.next_call_date }),
          version: 0,
          created_at: t,
          updated_at: t,
        });
      }
      const label = `${values.length} contact${values.length === 1 ? '' : 's'}`;
      saveWithVersion(ds, before, `Before importing ${label} from CSV`, 'contacts', 'import-csv');
      return { added: values.length };
    },

    /**
     * Updates fields. If the frequency or last call date changes, the next call
     * date is recalculated from the last call date (scheduling rule 5).
     * Otherwise an explicit next_call_date in the patch reschedules manually.
     *
     * `expectedVersion` (the contact's version when the edit form opened): if
     * the contact changed since - e.g. a call was recorded in another tab - a
     * ConflictError is thrown and nothing is saved. `expectedUpdatedAt` (older
     * callers) is still accepted.
     */
    async update(id, patch, { expectedVersion = null, expectedUpdatedAt = null } = {}) {
      const ds = load();
      const today = todayOf(ds);
      const existing = findContact(ds, id);
      const stale = (expectedVersion !== null && expectedVersion !== undefined && versionOf(existing) !== expectedVersion)
        || (expectedUpdatedAt && existing.updated_at !== expectedUpdatedAt);
      if (stale) {
        throw new ConflictError(`${existing.full_name} was changed somewhere else while you were editing (for example, a call was recorded). Your edits were not saved. Close the form and open it again to see the latest details.`);
      }
      const { value, errors } = prepareUpdate(existing, patch, today, latestConnectedDate(ds, id), categoriesOf(ds));
      if (hasErrors(errors)) throw new ValidationError(errors);
      Object.assign(existing, value);
      touch(existing);
      save(ds, 'contacts', 'update');
      return clone(existing);
    },

    /**
     * Applies the same change to several contacts in ONE atomic save.
     * changes: { category?, priority?, call_frequency_value? + call_frequency_unit?, add_group?, remove_group? }
     * Every contact is validated first; if any fails, nothing is changed.
     * A previous version is kept, and an undo record that puts back only the
     * fields this change set.
     * @returns {{ updated: number, undoId: string }}
     */
    async bulkUpdate(ids, changes) {
      const ds = load();
      const before = clone(ds);
      const today = todayOf(ds);
      const targets = uniqueTargets(ds, ids);
      const allowed = ['category', 'priority', 'call_frequency_value', 'call_frequency_unit', 'add_group', 'remove_group'];
      const unknown = Object.keys(changes).filter((k) => !allowed.includes(k));
      if (unknown.length || !Object.keys(changes).length) {
        const msg = `Unsupported change: ${unknown.join(', ') || 'nothing to change'}.`;
        throw new ValidationError({ bulk: msg }, msg);
      }
      const categories = categoriesOf(ds);
      const results = targets.map((c) => {
        const patch = {};
        for (const k of ['category', 'priority', 'call_frequency_value', 'call_frequency_unit']) if (k in changes) patch[k] = changes[k];
        let groups = [...(c.groups || [])];
        if (changes.add_group) groups.push(changes.add_group);
        if (changes.remove_group) groups = groups.filter((g) => g.toLowerCase() !== String(changes.remove_group).trim().toLowerCase());
        patch.groups = groups;
        return { c, ...prepareUpdate(c, patch, today, null, categories) };
      });
      const bad = results.find((r) => hasErrors(r.errors));
      if (bad) {
        const [field, msg] = Object.entries(bad.errors)[0];
        throw new ValidationError({ [field]: msg }, `${bad.c.full_name}: ${msg} No contacts were changed.`);
      }
      const undoRows = [];
      for (const r of results) {
        const fromValues = Object.fromEntries(BULK_FIELDS.map((f) => [f, clone(r.c[f] ?? null)]));
        Object.assign(r.c, r.value);
        touch(r.c);
        const toValues = Object.fromEntries(BULK_FIELDS.map((f) => [f, clone(r.c[f] ?? null)]));
        undoRows.push({ id: r.c.id, from: fromValues, to: toValues });
      }
      const label = `${targets.length} contact${targets.length === 1 ? '' : 's'}`;
      const undoId = pushUndo(ds, { kind: 'bulk-update', label: `Change to ${label}`, contacts: undoRows });
      saveWithVersion(ds, before, `Before changing ${label}`, 'contacts', 'bulk-update');
      return { updated: targets.length, undoId };
    },

    /** Deletes a contact and its call history, reminders and call notes (like ON DELETE CASCADE). Keeps a previous version and an undo record. */
    async remove(id, { withoutCopyIfFull = false } = {}) {
      const ds = load();
      const before = clone(ds);
      const contact = findContact(ds, id);
      const r = cascadeDelete(ds, new Set([id]));
      const undoId = pushUndo(ds, { kind: 'delete', label: `Delete ${contact.full_name}`, rows: r.rows });
      const saved = saveWithVersion(ds, before, `Before deleting ${contact.full_name}`, 'contacts', 'delete', { withoutCopyIfFull });
      return { removedCalls: r.removedCalls, removedReminders: r.removedReminders, undoId, ...(saved.withoutCopy ? { withoutCopy: true } : {}) };
    },

    /** Deletes several contacts (and their calls, reminders and call notes) in ONE atomic save. Keeps a previous version and an undo record. */
    async bulkRemove(ids, { withoutCopyIfFull = false } = {}) {
      const ds = load();
      const before = clone(ds);
      const targets = uniqueTargets(ds, ids);
      const label = `${targets.length} contact${targets.length === 1 ? '' : 's'}`;
      const r = cascadeDelete(ds, new Set(targets.map((c) => c.id)));
      const undoId = pushUndo(ds, { kind: 'delete', label: `Delete ${label}`, rows: r.rows });
      const saved = saveWithVersion(ds, before, `Before deleting ${label}`, 'contacts', 'bulk-delete', { withoutCopyIfFull });
      return { removedContacts: r.removedContacts, removedCalls: r.removedCalls, removedReminders: r.removedReminders, undoId, ...(saved.withoutCopy ? { withoutCopy: true } : {}) };
    },

    /** How many calls and reminders would be deleted with these contacts (for confirmation dialogs). */
    async deletionImpact(ids) {
      const ds = load();
      const set = new Set(ids);
      return {
        contacts: ds.contacts.filter((c) => set.has(c.id)).length,
        calls: ds.call_history.filter((c) => set.has(c.contact_id)).length,
        reminders: ds.reminders.filter((r) => set.has(r.contact_id)).length,
      };
    },
  };

  // ---- Call history ----------------------------------------------------------

  /**
   * After a call is marked (or unmarked) as an error, keeps the contact's
   * schedule based on real connected calls only (rule: errorSchedulePlan in
   * domain/call-effects.js).
   */
  function rescheduleAfterErrorChange(ds, call, marked) {
    const contact = ds.contacts.find((c) => c.id === call.contact_id);
    const plan = errorSchedulePlan({ contact, call, calls: ds.call_history, errors: activeErrors(ds), marked, today: todayOf(ds) });
    if (plan.changed) {
      Object.assign(contact, { last_call_date: plan.last_call_date, next_call_date: plan.next_call_date });
      touch(contact);
    }
    return plan;
  }

  /** Applies reminderEffectsOnMark (domain/call-effects.js). */
  function undoReminderEffects(ds, call, errors, t) {
    const plan = reminderEffectsOnMark({ reminders: ds.reminders, calls: ds.call_history, call, errors });
    for (const r of ds.reminders) {
      if (plan.reopened.includes(r.id)) {
        Object.assign(r, { status: 'pending', completed_at: null, completed_by_call_id: null, updated_at: t });
      } else if (plan.dismissed.includes(r.id)) Object.assign(r, { status: 'dismissed', updated_at: t });
    }
    return plan;
  }

  /** Applies reminderEffectsOnClear (domain/call-effects.js). */
  function redoReminderEffects(ds, call, effects, t) {
    const plan = reminderEffectsOnClear({ reminders: ds.reminders, effects });
    for (const r of ds.reminders) {
      if (plan.complete.includes(r.id)) Object.assign(r, { status: 'done', completed_at: call.created_at, completed_by_call_id: call.id, updated_at: t });
      else if (plan.restore.includes(r.id)) Object.assign(r, { status: 'pending', updated_at: t });
    }
  }

  // Call history is append-only: there is deliberately no update or delete
  // for individual calls, and the API object is frozen so none can be added.
  // (Deleting a contact removes its history, like a database cascade - that
  // path always asks for confirmation and keeps a previous version.)
  const calls = Object.freeze({
    async get(id) {
      const ds = load();
      const c = ds.call_history.find((x) => x.id === id);
      if (!c) throw new NotFoundError('Call');
      return { ...clone(c), error: activeErrors(ds).get(id) || null };
    },

    /**
     * Adds a "recorded in error" note to a call. The call record is NOT edited or
     * deleted: the note is stored separately, and statistics leave the call out.
     * If this call set the contact's current schedule, the schedule is worked out
     * again (see rescheduleAfterErrorChange). Follow-ups the call completed are
     * reopened and follow-ups it created are dismissed; withdrawing the note
     * reverses both.
     */
    async markInError(callId, reason) {
      const ds = load();
      const call = ds.call_history.find((x) => x.id === callId);
      if (!call) throw new NotFoundError('Call');
      const text = String(reason ?? '').trim();
      if (!text) throw new ValidationError({ reason: 'Say briefly why this call was recorded in error.' });
      if (text.length > LIMITS.ERROR_REASON) throw new ValidationError({ reason: `Keep the reason to ${LIMITS.ERROR_REASON} characters or fewer.` });
      if (activeErrors(ds).has(callId)) throw new ValidationError({ reason: 'This call is already marked as recorded in error.' }, 'This call is already marked as recorded in error.');
      const t = nowISO();
      const annotation = { id: uuid(), call_id: callId, type: 'recorded_in_error', reason: text, created_at: t, withdrawn_at: null, effects: null };
      ds.call_annotations.push(annotation);
      const effects = undoReminderEffects(ds, call, activeErrors(ds), t);
      if (effects.reopened.length || effects.dismissed.length) annotation.effects = effects;
      const schedule = rescheduleAfterErrorChange(ds, call, true);
      save(ds, 'call_history', 'annotate');
      return clone({ annotation, schedule, reminders: effects });
    },

    /** Withdraws the call's "recorded in error" note(s) (kept, marked as withdrawn) and reverses their effects. */
    async clearError(callId) {
      const ds = load();
      const call = ds.call_history.find((x) => x.id === callId);
      if (!call) throw new NotFoundError('Call');
      const notes = ds.call_annotations.filter((a) => a.call_id === callId && a.type === 'recorded_in_error' && !a.withdrawn_at);
      if (!notes.length) throw new NotFoundError('Error note');
      const t = nowISO();
      for (const note of notes) {
        note.withdrawn_at = t;
        redoReminderEffects(ds, call, note.effects, t);
      }
      const schedule = rescheduleAfterErrorChange(ds, call, false);
      save(ds, 'call_history', 'annotate');
      return clone({ schedule });
    },

    /**
     * Newest first. Filters: contact_id, from, to (call_date, inclusive), outcome.
     * Each returned call carries `error` ({ id, reason, created_at } or null) from
     * its "recorded in error" note. The stored call record itself is never changed.
     */
    async list({ contact_id = null, from = null, to = null, outcome = null } = {}) {
      const ds = load();
      const errors = activeErrors(ds);
      return clone(ds.call_history).map((c) => ({ ...c, error: errors.get(c.id) || null }))
        .filter((c) => (!contact_id || c.contact_id === contact_id) && (!from || c.call_date >= from) && (!to || c.call_date <= to) && (!outcome || c.outcome === outcome))
        .sort((a, b) => b.called_at.localeCompare(a.called_at) || b.created_at.localeCompare(a.created_at));
    },

    /**
     * Records a call as ONE operation (mirrors the future `record_call`
     * database function): adds a history entry, applies the scheduling rules
     * to the contact, completes open follow-ups on a connected call, and
     * optionally creates a follow-up reminder. Existing history is never edited.
     *
     * The call also stores what it changed (`schedule_before`,
     * `completed_reminder_ids`), so marking it as an error can undo exactly that.
     *
     * input: { contact_id, call_date, call_time?, outcome, notes?, follow_up_date? }
     */
    async record(input) {
      const ds = load();
      const tz = tzOf(ds);
      const today = todayOf(ds);
      const { value, errors } = validateCallInput(input, { today });
      if (hasErrors(errors)) throw new ValidationError(errors);
      const contact = findContact(ds, value.contact_id);

      const nowLocal = toLocalTime(nowISO(), tz);
      const time = value.call_time || (value.call_date === today ? nowLocal : '12:00');
      if (value.call_date === today && time > nowLocal) throw new ValidationError({ call_time: 'This time is in the future.' });

      const schedule = applyCallOutcome(contact, { call_date: value.call_date, outcome: value.outcome }, { today });
      const t = nowISO();
      // Side effects follow the shared rules in domain/call-effects.js (mirrored by record_call in Phase 2).
      // An open follow-up for the same date is reused (kept open), never completed and recreated.
      const existingFollowUp = reusableFollowUp(ds.reminders, contact.id, value.follow_up_date);
      const completedReminderIds = followUpsCompletedBy(ds.reminders, contact.id, value.outcome, value.call_date, existingFollowUp?.id);
      const call = {
        id: uuid(),
        contact_id: contact.id,
        call_date: value.call_date,
        called_at: zonedDateTimeToISO(value.call_date, time, tz),
        outcome: value.outcome,
        notes: value.notes,
        follow_up_date: value.follow_up_date,
        resets_schedule: schedule.reason === 'connected',
        schedule_before: scheduleSnapshot(contact),
        completed_reminder_ids: completedReminderIds,
        created_at: t,
      };
      ds.call_history.push(call);

      if (schedule.reason === 'connected') {
        contact.last_call_date = schedule.last_call_date;
        contact.next_call_date = schedule.next_call_date;
        touch(contact);
      }

      // A successful conversation resolves any open follow-ups for this person.
      for (const r of ds.reminders) {
        if (completedReminderIds.includes(r.id)) Object.assign(r, { status: 'done', completed_at: t, completed_by_call_id: call.id, updated_at: t });
      }

      let reminder = null;
      if (existingFollowUp) reminder = existingFollowUp;
      else if (value.follow_up_date) {
        reminder = {
          id: uuid(), contact_id: contact.id, type: 'follow_up', title: followUpTitle(value.outcome, contact.full_name), notes: value.notes,
          due_date: value.follow_up_date, repeat: 'none', status: 'pending', completed_at: null, source_call_id: call.id, snoozed_from: null,
          created_at: t, updated_at: t,
        };
        ds.reminders.push(reminder);
      }

      save(ds, 'call_history', 'create');
      return clone({ call, contact, schedule, reminder, completedReminderIds, outcomeLabel: CALL_OUTCOMES[value.outcome].label });
    },
  });

  // ---- Reminders --------------------------------------------------------------

  function findReminder(ds, id) {
    const r = ds.reminders.find((x) => x.id === id);
    if (!r) throw new NotFoundError('Reminder');
    return r;
  }

  const reminders = {
    /** Also brings birthday reminders in step on first use (saved once). */
    async list({ status = null, contact_id = null, type = null } = {}) {
      const ds = load();
      if (syncBirthdays(ds)) save(ds, 'reminders', 'sync');
      return clone(ds.reminders)
        .filter((r) => (!status || r.status === status) && (!contact_id || r.contact_id === contact_id) && (!type || r.type === type))
        .sort((a, b) => String(a.due_date ?? '').localeCompare(String(b.due_date ?? '')) || String(a.title).localeCompare(String(b.title)));
    },

    /** Creates a reminder. An identical open reminder (same contact, type, date and title) is rejected. */
    async create(input) {
      const ds = load();
      if (input?.type === 'birthday') throw new ValidationError({ type: 'Birthday reminders are created automatically from a contact\'s birthday.' });
      const { value, errors } = validateReminder({ ...input, status: 'pending', snoozed_from: null });
      if (hasErrors(errors)) throw new ValidationError(errors);
      if (value.contact_id) findContact(ds, value.contact_id);
      if (findDuplicateReminder(ds.reminders, value)) {
        throw new ValidationError({ title: 'You already have this reminder for that date.' }, 'You already have this reminder for that date.');
      }
      const t = nowISO();
      const r = {
        id: uuid(), ...value, completed_at: null, source_call_id: null,
        repeat_anchor: value.repeat === 'yearly' ? value.due_date.slice(5) : null, created_at: t, updated_at: t,
      };
      ds.reminders.push(r);
      save(ds, 'reminders', 'create');
      return clone(r);
    },

    async update(id, patchIn) {
      // Status and completion change only through complete() / reopen() (they keep
      // completed_at, the yearly copy and the call link consistent); snoozing through snooze().
      const { status, completed_at, completed_by_call_id, snoozed_from, source_call_id, next_reminder_id, ...patch } = patchIn || {};
      const ds = load();
      const r = findReminder(ds, id);
      if (r.type === 'birthday') throw new ValidationError({ title: 'Birthday reminders follow the contact\'s birthday. Edit the contact instead.' }, 'Birthday reminders follow the contact\'s birthday. Edit the contact instead.');
      if (patch.type === 'birthday') throw new ValidationError({ type: 'Choose another type.' });
      const { value, errors } = validateReminder({ ...r, ...patch });
      if (hasErrors(errors)) throw new ValidationError(errors);
      if (value.contact_id) findContact(ds, value.contact_id);
      if (value.due_date !== r.due_date) value.snoozed_from = null; // a new date is a new plan, not a snooze
      // A new date (or switching to yearly) sets the day the reminder repeats on.
      if (value.repeat === 'yearly' && (value.due_date !== r.due_date || r.repeat !== 'yearly' || !r.repeat_anchor)) value.repeat_anchor = value.due_date.slice(5);
      if (value.repeat !== 'yearly') value.repeat_anchor = null;
      const dup = findDuplicateReminder(ds.reminders.filter((x) => x.id !== id), value);
      if (dup) throw new ValidationError({ title: 'You already have this reminder for that date.' }, 'You already have this reminder for that date.');
      Object.assign(r, value, { updated_at: nowISO() });
      save(ds, 'reminders', 'update');
      return clone(r);
    },

    /**
     * Moves an open reminder to a later date. `days` (1-365) from today, or an
     * explicit date ('YYYY-MM-DD', after today). The original date is kept in
     * `snoozed_from`, so repeats and birthdays stay on their real date.
     */
    async snooze(id, { days = null, date = null } = {}) {
      const ds = load();
      const r = findReminder(ds, id);
      if (r.status !== 'pending') throw new ValidationError({ status: 'Only open reminders can be snoozed.' }, 'Only open reminders can be snoozed.');
      const today = todayOf(ds);
      let target;
      if (date) {
        if (!isValidISODate(date) || date <= today) throw new ValidationError({ date: 'Choose a date after today.' }, 'Choose a date after today.');
        target = date;
      } else target = snoozeTarget(today, days);
      if (findDuplicateReminder(ds.reminders.filter((x) => x.id !== id), { ...r, due_date: target })) {
        throw new ValidationError({ date: 'You already have this reminder on that date.' }, 'You already have this reminder on that date.');
      }
      if (!r.snoozed_from) r.snoozed_from = r.due_date;
      Object.assign(r, { due_date: target, updated_at: nowISO() });
      save(ds, 'reminders', 'snooze');
      return clone(r);
    },

    /**
     * Marks done. A yearly reminder also schedules next year's occurrence, based on
     * its original date (snoozing never shifts the yearly date). Birthday reminders
     * roll to next year automatically.
     */
    async complete(id) {
      const ds = load();
      const r = findReminder(ds, id);
      if (r.status !== 'pending') return { reminder: clone(r), next: null };
      const t = nowISO();
      Object.assign(r, { status: 'done', completed_at: t, completed_by_call_id: null, updated_at: t }); // by the user, not by a call
      let next = null;
      if (r.repeat === 'yearly' && r.type !== 'birthday') {
        const { next_reminder_id: _old, completed_by_call_id: _c, ...base } = r;
        const candidate = {
          ...base, id: uuid(), status: 'pending', completed_at: null, due_date: nextYearlyDate(r), repeat_anchor: yearlyAnchor(r),
          snoozed_from: null, source_call_id: null, created_at: t, updated_at: t,
        };
        if (!findDuplicateReminder(ds.reminders, candidate)) {
          next = candidate;
          ds.reminders.push(next);
          r.next_reminder_id = next.id; // so reopening can take next year's copy back
        }
      }
      save(ds, 'reminders', 'update');
      return { reminder: clone(ds.reminders.find((x) => x.id === id) || r), next: next && clone(next) };
    },

    async reopen(id) {
      const ds = load();
      const r = findReminder(ds, id);
      if (r.status === 'pending') return clone(r);
      const today = todayOf(ds);
      // A birthday more than 30 days past cannot be reopened (the birthday sync would drop it).
      if (r.type === 'birthday' && occurrenceDate(r) < addDays(today, -30)) {
        throw new ValidationError({ status: 'This birthday has passed. Its reminder comes back next year.' }, 'This birthday has passed. Its reminder comes back next year.');
      }
      // Reopening a yearly reminder takes back next year's copy if it is still untouched.
      const next = r.next_reminder_id && ds.reminders.find((x) => x.id === r.next_reminder_id);
      if (next && next.status === 'pending' && next.updated_at === next.created_at) ds.reminders = ds.reminders.filter((x) => x !== next);
      if (findDuplicateReminder(ds.reminders.filter((x) => x.id !== id), { ...r, status: 'pending' })) {
        throw new ValidationError({ status: 'You already have this reminder open for that date.' }, 'You already have this reminder open for that date.');
      }
      delete r.next_reminder_id;
      Object.assign(r, { status: 'pending', completed_at: null, completed_by_call_id: null, updated_at: nowISO() });
      save(ds, 'reminders', 'update');
      return clone(ds.reminders.find((x) => x.id === id) || r);
    },

    async remove(id) {
      const ds = load();
      const r = findReminder(ds, id);
      if (r.type === 'birthday') throw new ValidationError({ type: 'Birthday reminders follow the contact\'s birthday. Remove the birthday from the contact instead.' }, 'Birthday reminders follow the contact\'s birthday. Remove the birthday from the contact instead.');
      ds.reminders = ds.reminders.filter((x) => x.id !== id);
      save(ds, 'reminders', 'delete');
    },
  };

  // ---- Settings -----------------------------------------------------------------

  const settings = {
    async get() {
      return clone(load().user_settings);
    },
    async update(patch) {
      const ds = load();
      const { value, errors } = validateSettings(patch);
      if (hasErrors(errors)) throw new ValidationError(errors);
      // A category of your own can be removed only when no contact uses it.
      if ('custom_categories' in value) {
        const kept = new Set(value.custom_categories.map(categoryKey));
        const before = categoryOptions(ds.user_settings.custom_categories);
        for (const removed of (ds.user_settings.custom_categories || []).filter((l) => !kept.has(categoryKey(l)))) {
          const n = ds.contacts.filter((c) => c.category === categoryKey(removed)).length;
          if (n) {
            const msg = `${n === 1 ? '1 contact uses' : `${n} contacts use`} "${labelOf(before, categoryKey(removed))}". Give ${n === 1 ? 'it' : 'them'} another category first (Contacts › select › Category), then remove it.`;
            throw new ValidationError({ custom_categories: msg }, msg);
          }
        }
      }
      for (const k of Object.keys(DEFAULT_SETTINGS)) if (k in value) ds.user_settings[k] = value[k];
      save(ds, 'user_settings', 'update');
      return clone(ds.user_settings);
    },
    async today() {
      return todayOf(load());
    },
  };

  // ---- Backup / import -------------------------------------------------------------

  /**
   * After a merge brought in newer connected calls, moves each affected
   * contact's schedule forward to its latest real connected call (never back).
   */
  function rescheduleFromHistory(ds, contactIds) {
    const plan = mergeReschedulePlan({ contacts: ds.contacts, calls: ds.call_history, errors: activeErrors(ds), contactIds });
    for (const p of plan) {
      const contact = ds.contacts.find((c) => c.id === p.id);
      Object.assign(contact, { last_call_date: p.last_call_date, next_call_date: p.next_call_date });
      touch(contact);
    }
    return plan.length;
  }

  const backup = {
    /** Builds the versioned backup object (the caller turns it into a file). */
    async export(account) {
      return buildBackup({ dataset: load(), account, appVersion, source: 'demo', now: clock.now() });
    },

    /** Validates file text and describes what each import mode would change. Changes nothing. */
    async preview(fileText) {
      const ds = load();
      let result;
      try {
        result = await validateBackup(fileText, { today: todayOf(ds), now: clock.now() });
      } catch (err) {
        // An unexpected value must never break the preview: report it, change nothing.
        result = { ok: false, errors: [`The file could not be checked: ${err.message}`], warnings: [] };
      }
      if (!result.ok) return { ...result, plan: null, current: counts(ds) };
      return { ...result, plan: planImport(result.data, ds), current: counts(ds) };
    },

    /**
     * Applies a validated preview.
     *   mode 'merge'   → adds records whose id is new; existing records are not
     *                    edited, except that a contact's schedule moves forward
     *                    when the file brings a newer connected call for it.
     *   mode 'replace' → replaces all contacts, calls, reminders and settings.
     * `confirmed: true` is required whenever existing data could be affected -
     * the UI must have shown a confirmation dialog first.
     */
    async import(preview, { mode, confirmed = false }) {
      if (!preview?.ok || !preview.data) throw new ImportError('Nothing to import - the file did not pass validation.', preview?.errors ?? []);
      if (!['merge', 'replace'].includes(mode)) throw new ImportError(`Unknown import mode "${mode}".`);
      const ds = load();
      if (!isEmpty(ds) && !confirmed) throw new ImportError('Import needs confirmation because you already have data.');
      const before = clone(ds);
      const incoming = clone(preview.data);

      let added;
      let rescheduled = 0;
      if (mode === 'replace' || isEmpty(ds)) {
        ds.contacts = incoming.contacts;
        ds.call_history = incoming.call_history;
        ds.reminders = incoming.reminders;
        ds.call_annotations = incoming.call_annotations || [];
        ds.undo_log = [];
        ds.user_settings = { ...DEFAULT_SETTINGS, ...incoming.user_settings, timezone: APP_TIME_ZONE }; // a file's zone is ignored
        if ((preview.meta?.app_version ?? '0.1.0') === '0.1.0') upgradeSettings(ds.user_settings);
        added = counts(ds);
      } else {
        added = {};
        for (const c of ['contacts', 'call_history', 'reminders']) {
          const ids = new Set(ds[c].map((x) => x.id));
          const fresh = incoming[c].filter((x) => !ids.has(x.id));
          ds[c].push(...fresh);
          added[c] = fresh.length;
        }
        // Categories of your own that the file's contacts use are added to yours.
        const mine = new Set((ds.user_settings.custom_categories || []).map(categoryKey));
        const extra = (incoming.user_settings?.custom_categories || []).filter((l) => !mine.has(categoryKey(l)));
        if (extra.length) ds.user_settings.custom_categories = [...(ds.user_settings.custom_categories || []), ...extra];
        // Call notes: new ids only, and never a second active note for the same call.
        const noteIds = new Set(ds.call_annotations.map((x) => x.id));
        const marked = new Set(activeErrors(ds).keys());
        const freshNotes = (incoming.call_annotations || []).filter((a) => {
          if (noteIds.has(a.id)) return false;
          if (!a.withdrawn_at && marked.has(a.call_id)) return false;
          if (!a.withdrawn_at) marked.add(a.call_id);
          return true;
        });
        ds.call_annotations.push(...freshNotes);
        added.call_annotations = freshNotes.length;
        const freshCallIds = new Set(incoming.call_history.map((x) => x.id));
        const touchedContacts = new Set(ds.call_history.filter((x) => freshCallIds.has(x.id)).map((x) => x.contact_id));
        rescheduled = rescheduleFromHistory(ds, touchedContacts);
      }
      ds.meta = { ...ds.meta, last_import_at: nowISO(), last_import_mode: mode };
      const save_ = () => save(ds, 'all', 'import');
      if (isEmpty(before)) save_();
      else saveWithVersion(ds, before, mode === 'replace' ? 'Before replacing data with an import' : 'Before merging an import', 'all', 'import');
      return { mode, added, total: counts(ds), rescheduled };
    },
  };

  // ---- Demo data management ----------------------------------------------------------

  const versionInfo = (v) => ({ id: v.id, taken_at: v.taken_at, reason: v.reason, counts: counts(v.dataset) });

  const demo = {
    async summary() {
      const ds = load();
      return { counts: counts(ds), meta: clone(ds.meta), bytes: store.usageBytes(KEY) + store.usageBytes(VERS) };
    },

    /** Loads sample data only if the account has no data (used after sign-up). */
    async seedIfEmpty({ displayName = '' } = {}) {
      const ds = load();
      if (!isEmpty(ds)) return false;
      const sample = buildSampleData({ today: todayOf(ds), timezone: tzOf(ds), now: clock.now(), displayName });
      Object.assign(ds, sample, { meta: { ...ds.meta, seeded: true } });
      save(ds, 'all', 'seed');
      return true;
    },

    /** Replaces everything with fresh sample data. Keeps a previous version. */
    async resetToSample({ displayName = '' } = {}) {
      const ds = load();
      const before = clone(ds);
      const sample = buildSampleData({ today: todayOf(ds), timezone: tzOf(ds), now: clock.now(), displayName: displayName || ds.user_settings.display_name });
      // Only the data is replaced: the user's settings (reminder time, preferences) are kept.
      Object.assign(ds, sample, { user_settings: ds.user_settings, meta: { ...ds.meta, seeded: true }, undo_log: [] });
      saveWithVersion(ds, before, 'Before resetting to sample data', 'all', 'reset');
      return counts(ds);
    },

    /** Deletes all contacts, calls and reminders (settings kept). Keeps a previous version. */
    async clearAll({ withoutCopyIfFull = false } = {}) {
      const ds = load();
      const before = clone(ds);
      Object.assign(ds, { contacts: [], call_history: [], reminders: [], call_annotations: [], undo_log: [], meta: { ...ds.meta, seeded: false } });
      saveWithVersion(ds, before, 'Before deleting all demo data', 'all', 'clear', { withoutCopyIfFull });
      return counts(ds);
    },

    /**
     * Undoes one action (the id returned by contacts.remove / bulkRemove /
     * bulkUpdate). Only what that action changed is put back:
     *   delete      → the removed contacts, calls, reminders and notes are added back
     *                 (anything already present again is left alone)
     *   bulk-update → each field goes back to its old value only if it still has
     *                 the value the bulk change set
     * Everything recorded after the action is kept.
     * @returns {{ restored: number, skipped: number }}
     */
    async undo(undoId) {
      const ds = load();
      const entry = (ds.undo_log || []).find((u) => u.id === undoId);
      if (!entry) {
        const msg = 'This change can no longer be undone here. You can still restore a previous version from Settings › Demo data.';
        throw new ValidationError({ undo: msg }, msg);
      }
      let restored = 0;
      let skipped = 0;
      if (entry.kind === 'delete') {
        const contactIds = new Set(ds.contacts.map((c) => c.id));
        for (const c of COLLECTIONS) {
          const have = new Set(ds[c].map((x) => x.id));
          for (const row of entry.rows?.[c] || []) {
            if (have.has(row.id)) {
              if (c === 'contacts') skipped += 1;
              continue;
            }
            if (c !== 'contacts' && c !== 'call_annotations' && row.contact_id && !contactIds.has(row.contact_id)) continue;
            if (c === 'call_annotations' && !ds.call_history.some((x) => x.id === row.call_id)) continue;
            ds[c].push(row);
            if (c === 'contacts') {
              restored += 1;
              contactIds.add(row.id);
            }
          }
        }
      } else if (entry.kind === 'bulk-update') {
        for (const u of entry.contacts || []) {
          const c = ds.contacts.find((x) => x.id === u.id);
          if (!c) {
            skipped += 1;
            continue;
          }
          // Shared rule (domain/call-effects.js, the same as the database's undo_action).
          const { patch, changed, conflict } = bulkUndoPlan(c, u);
          Object.assign(c, patch);
          if (changed) touch(c);
          if (changed) restored += 1;
          if (conflict) skipped += 1;
        }
      }
      ds.undo_log = ds.undo_log.filter((u) => u.id !== undoId);
      save(ds, 'all', 'undo');
      return { restored, skipped };
    },

    /** Previous versions, newest first: [{ id, taken_at, reason, counts }]. */
    async versions() {
      return readVersions().map(versionInfo);
    },

    /** Restores a previous version. The current data is kept as a new version, so this can be undone too. */
    async restoreVersion(id) {
      const v = readVersions().find((x) => x.id === id);
      if (!v) throw new NotFoundError('Previous version');
      const current = load();
      const restored = normalize(clone(v.dataset));
      restored.undo_log = [];
      saveWithVersion(restored, current, 'Before restoring a previous version', 'all', 'restore');
      return counts(restored);
    },

    /** The newest previous version (kept for compatibility). */
    async snapshotInfo() {
      const [v] = readVersions();
      return v ? versionInfo(v) : null;
    },

    /** Restores the newest previous version (kept for compatibility). */
    async restoreSnapshot() {
      const [v] = readVersions();
      if (!v) throw new NotFoundError('Previous version');
      return demo.restoreVersion(v.id);
    },
  };

  return { mode: 'demo', userId, capabilities: DEMO_CAPABILITIES, contacts, calls, reminders, settings, backup, demo };
}
