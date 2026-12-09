// Shared business rules for calls, error marks, deletes, merge imports and
// undoing a bulk change.
//
// Pure functions: they take plain records and return a PLAN (what to change);
// they never change their inputs. The demo adapter applies the plans to the
// browser data; the Phase 2 database functions (record_call, mark_call_in_error,
// clear_call_error, delete_contacts, import_backup, undo_action) must follow
// the same rules.
// Shared test cases: tests/vectors/call-effects.json.
//
// Records use the stored field names (contacts, call_history, reminders,
// call_annotations).

import { computeNextCallDate, toLocalISODate } from './scheduler.js';
import { findDuplicateReminder } from './reminders.js';

/** call id → active "recorded in error" note. */
export function activeErrorMap(annotations = []) {
  return new Map(annotations
    .filter((a) => a.type === 'recorded_in_error' && !a.withdrawn_at)
    .map((a) => [a.call_id, { id: a.id, reason: a.reason, created_at: a.created_at }]));
}

/** Date of the contact's latest connected call that is not marked as an error (or null). */
export function latestConnectedDate(calls, contactId, errors) {
  return calls
    .filter((c) => c.contact_id === contactId && c.outcome === 'connected' && !errors.has(c.id))
    .map((c) => c.call_date).sort().pop() || null;
}

const frequencyOf = (contact) => ({ value: contact.call_frequency_value, unit: contact.call_frequency_unit });

// ---- Recording a call -----------------------------------------------------------------

/**
 * Open follow-ups a connected call resolves (ids). Other outcomes resolve none.
 * A call logged for an earlier date only resolves follow-ups that already existed
 * on that date or were due by then (IST): a follow-up set up later, for a later
 * date, stays open. `except` = a follow-up the call reuses (it stays open).
 */
export function followUpsCompletedBy(reminders, contactId, outcome, callDate = null, except = null) {
  if (outcome !== 'connected') return [];
  return reminders.filter((r) => r.contact_id === contactId && r.type === 'follow_up' && r.status === 'pending' && r.id !== except
    && (!callDate || !r.created_at || r.due_date <= callDate || toLocalISODate(r.created_at) <= callDate)).map((r) => r.id);
}

/** An open follow-up for the same person and date is reused, never duplicated. */
export function reusableFollowUp(reminders, contactId, followUpDate) {
  if (!followUpDate) return null;
  return reminders.find((r) => r.status === 'pending' && r.type === 'follow_up' && r.contact_id === contactId && r.due_date === followUpDate) || null;
}

/** Title of a follow-up created by a call. */
export function followUpTitle(outcome, fullName) {
  const verb = { connected: 'Follow up with', no_answer: 'Try again:', busy: 'Try again:', call_back_required: 'Call back' }[outcome];
  return `${verb} ${fullName}`;
}

/** What the contact's schedule was before a call (stored on the call, so an error mark can restore it). */
export const scheduleSnapshot = (contact) => ({
  last_call_date: contact.last_call_date ?? null,
  next_call_date: contact.next_call_date ?? null,
  call_frequency_value: contact.call_frequency_value,
  call_frequency_unit: contact.call_frequency_unit,
});

// ---- Marking / clearing "recorded in error" ------------------------------------------

/**
 * The schedule the contact had before `call` was recorded, skipping states
 * that themselves came from calls now marked as errors.
 */
export function scheduleBefore(calls, call, errors) {
  let s = call.schedule_before || null;
  const seen = new Set([call.id]);
  while (s?.last_call_date) {
    const date = s.last_call_date;
    const realOnThatDay = calls.some((c) => c.contact_id === call.contact_id && c.outcome === 'connected' && c.call_date === date && !errors.has(c.id));
    if (realOnThatDay) break;
    const source = calls.find((c) => !seen.has(c.id) && c.contact_id === call.contact_id && c.outcome === 'connected' && c.call_date === date && errors.has(c.id) && c.schedule_before);
    if (!source) break;
    seen.add(source.id);
    s = source.schedule_before;
  }
  return s;
}

/**
 * The contact's schedule after `call` is marked (marked = true) or its mark is
 * withdrawn (marked = false). `errors` must already include (or no longer
 * include) the call's note. When a call that set the schedule is marked:
 *   1. the latest remaining connected call ('recalculated'), unless the
 *      schedule before this call was based on a later date
 *   2. the schedule from before this call ('restored')
 *   3. calls recorded before v0.3 (no stored schedule): no last call date and
 *      the next call due today ('basis_cleared')
 * Withdrawn and newer than the current basis → the call is the basis again.
 * @returns {{ changed: boolean, reason: string, last_call_date?, next_call_date? }}
 */
export function errorSchedulePlan({ contact, call, calls, errors, marked, today }) {
  const none = { changed: false, reason: 'not_affected' };
  if (!contact || call.outcome !== 'connected') return none;
  const freq = frequencyOf(contact);
  const result = (reason, last, next) => ({
    changed: last !== contact.last_call_date || next !== contact.next_call_date, reason, last_call_date: last, next_call_date: next,
  });
  if (marked) {
    if (contact.last_call_date !== call.call_date) return none;
    const latest = latestConnectedDate(calls, contact.id, errors);
    if (latest === contact.last_call_date) return none; // another real call on the same day
    const prior = scheduleBefore(calls, call, errors);
    if (latest && !(prior?.last_call_date > latest)) return result('recalculated', latest, computeNextCallDate(latest, freq));
    if (prior) {
      const sameFrequency = prior.call_frequency_value === contact.call_frequency_value && prior.call_frequency_unit === contact.call_frequency_unit;
      const next = prior.last_call_date && !sameFrequency
        ? computeNextCallDate(prior.last_call_date, freq)
        : prior.next_call_date || contact.next_call_date;
      return result('restored', prior.last_call_date ?? null, next);
    }
    return result('basis_cleared', null, today);
  }
  if (contact.last_call_date && call.call_date <= contact.last_call_date) return none;
  return result('recalculated', call.call_date, computeNextCallDate(call.call_date, freq));
}

/**
 * Was this reminder completed by this call? Since v0.3 every completion stores
 * `completed_by_call_id` (the call's id, or null when the user completed it).
 * Reminders saved before v0.3 have no such field: they are matched by the
 * call's `completed_reminder_ids` and the identical completion time.
 */
export function completedByCall(r, call) {
  if (r.status !== 'done') return false;
  if ('completed_by_call_id' in r) return r.completed_by_call_id === call.id;
  return (call.completed_reminder_ids || []).includes(r.id) && r.completed_at === call.created_at;
}

/**
 * What marking `call` as an error does to reminders:
 *  - follow-ups it completed are reopened, unless another real connected call
 *    was recorded after it
 *  - open follow-ups it created are hidden (status 'dismissed')
 * @returns {{ reopened: string[], dismissed: string[] }}
 */
export function reminderEffectsOnMark({ reminders, calls, call, errors }) {
  const laterRealCall = calls.some((c) => c.id !== call.id && c.contact_id === call.contact_id && c.outcome === 'connected' && !errors.has(c.id) && c.created_at > call.created_at);
  const reopened = laterRealCall ? [] : (call.completed_reminder_ids || [])
    .filter((id) => {
      const r = reminders.find((x) => x.id === id);
      return r && completedByCall(r, call);
    });
  const dismissed = reminders.filter((r) => r.source_call_id === call.id && r.type === 'follow_up' && r.status === 'pending').map((r) => r.id);
  return { reopened, dismissed };
}

/**
 * Reverses reminderEffectsOnMark when the mark is withdrawn: reopened ones that
 * are still open are completed again; hidden ones come back unless an identical
 * open reminder now exists.
 * @returns {{ complete: string[], restore: string[] }}
 */
export function reminderEffectsOnClear({ reminders, effects }) {
  const complete = (effects?.reopened || []).filter((id) => {
    const r = reminders.find((x) => x.id === id);
    return r && r.status === 'pending' && !r.completed_at;
  });
  const restore = (effects?.dismissed || []).filter((id) => {
    const r = reminders.find((x) => x.id === id);
    return r && r.status === 'dismissed' && !findDuplicateReminder(reminders.filter((x) => x.id !== id), { ...r, status: 'pending' });
  });
  return { complete, restore };
}

// ---- Deleting contacts --------------------------------------------------------------

/** Everything deleted with these contacts (like ON DELETE CASCADE). */
export function cascadePlan({ call_history, reminders, call_annotations = [] }, contactIds) {
  const callIds = new Set(call_history.filter((c) => contactIds.has(c.contact_id)).map((c) => c.id));
  return {
    contactIds,
    callIds,
    reminderIds: new Set(reminders.filter((r) => contactIds.has(r.contact_id)).map((r) => r.id)),
    annotationIds: new Set(call_annotations.filter((a) => callIds.has(a.call_id)).map((a) => a.id)),
  };
}

// ---- Merge import ---------------------------------------------------------------------

/**
 * After a merge brought in calls, each affected contact's schedule moves forward
 * to its latest real connected call - never back.
 * @returns {Array<{ id, last_call_date, next_call_date }>}
 */
export function mergeReschedulePlan({ contacts, calls, errors, contactIds }) {
  const out = [];
  for (const contact of contacts) {
    if (!contactIds.has(contact.id)) continue;
    const latest = latestConnectedDate(calls, contact.id, errors);
    if (!latest || (contact.last_call_date && latest <= contact.last_call_date)) continue;
    out.push({ id: contact.id, last_call_date: latest, next_call_date: computeNextCallDate(latest, frequencyOf(contact)) });
  }
  return out;
}

// ---- Undoing a bulk change -------------------------------------------------------------

/** Contact fields a bulk change records, so its undo can put them back. */
export const BULK_FIELDS = Object.freeze(['category', 'priority', 'call_frequency_value', 'call_frequency_unit', 'groups', 'next_call_date']);

const sameValue = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Undo of a bulk change for ONE contact. `from` / `to` = the BULK_FIELDS values
 * before and after the change. A field goes back only if it still has the value
 * the change set; a field changed again since is left alone (conflict).
 * When the frequency goes back but the next call date had moved on (e.g. a call
 * was recorded since), the next call date is worked out again from the last call
 * with the old frequency.
 * @returns {{ patch: object, changed: boolean, conflict: boolean }}
 */
export function bulkUndoPlan(contact, { from, to }) {
  const patch = {};
  let conflict = false;
  for (const f of BULK_FIELDS) {
    if (sameValue(from[f], to[f])) continue;
    if (sameValue(contact[f], to[f])) patch[f] = structuredClone(from[f] ?? null);
    else conflict = true;
  }
  const frequencyBack = 'call_frequency_value' in patch || 'call_frequency_unit' in patch;
  if (frequencyBack && !('next_call_date' in patch) && contact.last_call_date) {
    const frequency = { ...frequencyOf(contact), ...('call_frequency_value' in patch && { value: patch.call_frequency_value }), ...('call_frequency_unit' in patch && { unit: patch.call_frequency_unit }) };
    patch.next_call_date = computeNextCallDate(contact.last_call_date, frequency);
  }
  return { patch, changed: Object.keys(patch).length > 0, conflict };
}
