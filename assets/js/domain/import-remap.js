// Import with new IDs (Phase 2 server imports; decision 2026-11-25).
//
// A server account must never reuse the ids from a backup file: the same file
// may be imported into several accounts, and ids are unique across the whole
// database. remapBackupIds() gives every record a new id and rewrites every
// reference to it, so contacts, calls, reminders and call notes stay linked.
//
// Pure and all-or-nothing: the input is the `data` of a VALIDATED backup
// (validateBackup().data). Any reference that points outside the file throws
// and nothing is returned. The input is never changed. Demo Mode imports keep
// the file's ids (unchanged behaviour); the Phase 2 import_backup function uses
// this rule inside one transaction.

import { uuid } from '../core/utilities.js';

export class RemapError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RemapError';
  }
}

/**
 * @param {object} data      { contacts, call_history, reminders, call_annotations, user_settings }
 * @param {object} [opts]    { newId: () => string } (injectable for tests)
 * @returns {{ data: object, idMap: { contacts: Map, call_history: Map, reminders: Map, call_annotations: Map } }}
 */
export function remapBackupIds(data, { newId = uuid } = {}) {
  const collections = ['contacts', 'call_history', 'reminders', 'call_annotations'];
  const idMap = {};
  for (const c of collections) {
    idMap[c] = new Map();
    for (const r of data[c] || []) {
      if (idMap[c].has(r.id)) throw new RemapError(`Duplicate id in ${c}: ${r.id}`);
      idMap[c].set(r.id, newId());
    }
  }
  const need = (c, id, where) => {
    const v = idMap[c].get(id);
    if (!v) throw new RemapError(`${where} refers to ${id}, which is not in the file.`);
    return v;
  };
  const opt = (c, id, where) => (id == null ? id : need(c, id, where));
  const list = (c, ids, where) => (Array.isArray(ids) ? ids.map((id) => need(c, id, where)) : ids);

  const out = {
    ...data,
    contacts: (data.contacts || []).map((r) => ({ ...r, id: idMap.contacts.get(r.id) })),
    call_history: (data.call_history || []).map((r) => ({
      ...r,
      id: idMap.call_history.get(r.id),
      contact_id: need('contacts', r.contact_id, `Call ${r.id}`),
      ...('completed_reminder_ids' in r ? { completed_reminder_ids: list('reminders', r.completed_reminder_ids, `Call ${r.id}`) } : {}),
    })),
    reminders: (data.reminders || []).map((r) => ({
      ...r,
      id: idMap.reminders.get(r.id),
      contact_id: opt('contacts', r.contact_id, `Reminder ${r.id}`),
      source_call_id: opt('call_history', r.source_call_id, `Reminder ${r.id}`),
      ...('completed_by_call_id' in r ? { completed_by_call_id: opt('call_history', r.completed_by_call_id, `Reminder ${r.id}`) } : {}),
    })),
    call_annotations: (data.call_annotations || []).map((a) => ({
      ...a,
      id: idMap.call_annotations.get(a.id),
      call_id: need('call_history', a.call_id, `Call note ${a.id}`),
      effects: a.effects
        ? { reopened: list('reminders', a.effects.reopened || [], `Call note ${a.id}`), dismissed: list('reminders', a.effects.dismissed || [], `Call note ${a.id}`) }
        : a.effects ?? null,
    })),
  };
  return { data: structuredClone(out), idMap };
}
