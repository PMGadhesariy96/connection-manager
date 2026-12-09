// SUPABASE DATA ADAPTER (Phase 2, Batch 2.8) - the data-service contract on Supabase.
//
// Implements the same API as demo-adapter.js (docs/data-service-contract.md), so pages do
// not change. Loaded on demand only in Supabase mode. Uses the signed-in supabase-js client
// of the Supabase auth adapter (one session per tab).
//
//   - The browser runs the same pure validators as Demo Mode first (the same field errors);
//     the database checks everything again (RPCs, CHECKs, triggers, RLS).
//   - Every multi-row change is ONE RPC = one transaction (migrations 3 and 4).
//   - Single-row reads and writes go to the tables directly; RLS limits them to this user.
//   - Errors are mapped to the standard error types (services/errors.js); see mapDbError.
//   - Change events: this tab's own changes are reported at once; changes made elsewhere
//     arrive through Realtime (Batch 2.9).

import { validateContact, validateCallInput, validateReminder, validateSettings, findDuplicateContacts } from '../../domain/validation.js';
import { initialNextCallDate, todayISO, CALL_OUTCOMES } from '../../domain/scheduler.js';
import { findDuplicateReminder, snoozeTarget } from '../../domain/reminders.js';
import { buildBackup, validateBackup, planImport, planServerMerge } from '../../domain/backup.js';
import { APP_TIME_ZONE, DEFAULT_SETTINGS, LIMITS, categoryOptions, categoryKey, labelOf } from '../../domain/constants.js';
import { ValidationError, NotFoundError, ConflictError, ImportError, SessionExpiredError, NetworkError } from '../errors.js';

/** Optional features of Supabase mode: the 30-second server undo; no demo-only tools. */
export const SUPABASE_CAPABILITIES = Object.freeze({ undo: true, previousVersions: false, resetAndClear: false, sampleData: false, storageSummary: false });

const hasErrors = (e) => Object.keys(e).length > 0;
const parseJSON = (text, fallback) => {
  try {
    return text ? JSON.parse(text) : fallback;
  } catch {
    return fallback;
  }
};

/**
 * Database / PostgREST errors → the standard error types (contract: Errors).
 *   22023 + hint validation → ValidationError(detail = field errors)   (RPCs)
 *   22023 + hint import     → ImportError(message, detail = problems)  (import_backup)
 *   PT404 / PGRST116        → NotFoundError       PT409 → ConflictError
 *   23514 / 23505 / 22xxx   → ValidationError     23503 → NotFoundError (a row that is not yours)
 *   401 / PGRST301 / JWT    → SessionExpiredError
 * Network failures reach the data service as TypeError and become NetworkError there.
 */
export function mapDbError(err, { what = 'Record', duplicate = null } = {}) {
  if (!err || err instanceof Error && !('code' in err)) return err;
  const code = String(err.code ?? '');
  const message = err.message || 'Something went wrong.';
  // Batch 2.12: supabase-js does not throw when the request itself fails (offline, server down);
  // it returns { message: 'TypeError: Failed to fetch', code: '' }. That is a network failure.
  if (!code && /failed to fetch|networkerror|load failed|network request failed/i.test(message)) return new NetworkError(undefined, { cause: err });
  if (code === '22023' && err.hint === 'import') return new ImportError(message, parseJSON(err.details, []));
  if (code === '22023') return new ValidationError(parseJSON(err.details, {}), message);
  if (code === 'PT404') {
    const e = new NotFoundError(message.replace(/ was not found\..*$/, ''));
    return e;
  }
  if (code === 'PGRST116' || code === '23503') return new NotFoundError(what);
  if (code === 'PT409') return new ConflictError(message);
  if (code === '23505' && duplicate) return new ValidationError(duplicate, Object.values(duplicate)[0]);
  if (code === '23514' || code === '23505' || code.startsWith('22')) return new ValidationError(parseJSON(err.details, {}), message);
  if (code === 'PGRST301' || code === '42501' && /JWT|session/i.test(message) || err.status === 401) return new SessionExpiredError();
  return Object.assign(new Error(message), { code });
}

// Phase 3 fix S2: rows asked per page. The server's own cap (max_rows, 1,000 by default) may be
// lower; allPages() then simply reads more pages.
const PAGE_SIZE = 1000;
const WHAT = { contacts: 'contacts', call_history: 'calls', reminders: 'reminders', call_annotations: 'call notes' };

// Rows from PostgREST → the plain records of the contract (no user_id; instants as ISO "…Z").
const INSTANTS = ['created_at', 'updated_at', 'called_at', 'completed_at', 'withdrawn_at'];
function plain(row) {
  if (!row) return row;
  const { user_id: _u, ...r } = row;
  for (const k of INSTANTS) if (r[k]) r[k] = new Date(r[k]).toISOString();
  return r;
}
const plainSettings = (row) => {
  const { user_id: _u, updated_at: _t, ...s } = row || {};
  if (typeof s.reminder_time === 'string') s.reminder_time = s.reminder_time.slice(0, 5);
  return { ...DEFAULT_SETTINGS, ...s };
};
const SETTINGS_COLUMNS = Object.keys(DEFAULT_SETTINGS);

// Live channels, one per supabase-js client (see watchChanges).
const liveChannels = new WeakMap();
function openLiveChannel(sb, userId, groupMs) {
  const shared = { topic: `cm:user:${userId}`, watchers: new Set(), status: null, stop: () => {} };
  const each = (fn) => shared.watchers.forEach((w) => {
    try {
      fn(w);
    } catch (err) {
      console.error(err);
    }
  });
  const pending = new Set();
  let timer = null;
  let joined = false;
  let lost = false;
  let stopped = false;
  const flush = () => {
    timer = null;
    const list = [...pending];
    pending.clear();
    each((w) => w.onExternal({ collection: list.length === 1 ? list[0] : 'all', action: 'external' }));
  };
  const channel = sb.channel(shared.topic, { config: { private: true } });
  channel.on('broadcast', { event: 'change' }, ({ payload }) => {
    const t = payload?.table;
    pending.add(t === 'call_annotations' ? 'call_history' : t || 'all');
    if (!timer) timer = setTimeout(flush, groupMs);
  });
  (async () => {
    await sb.realtime.setAuth(); // the signed-in user's token: private topics need it
    if (stopped) return;
    channel.subscribe((status) => {
      shared.status = status;
      each((w) => w.onStatus(status));
      if (status === 'SUBSCRIBED') {
        if (lost) each((w) => w.onExternal({ collection: 'all', action: 'external' })); // back online: refresh once
        joined = true;
        lost = false;
      } else if (joined && ['CHANNEL_ERROR', 'TIMED_OUT', 'CLOSED'].includes(status)) lost = true;
    });
  })().catch((err) => each((w) => w.onStatus(`ERROR: ${err?.message || err}`)));
  shared.stop = () => {
    stopped = true;
    clearTimeout(timer);
    sb.removeChannel(channel);
  };
  return shared;
}

/**
 * @param {object} o
 * @param {object} o.client     the signed-in supabase-js client (Supabase auth adapter)
 * @param {string} o.userId     the signed-in user's id
 * @param {function} [o.onChange]  ({ collection, action }) after each change made here
 * @param {string} [o.appVersion]
 * @param {object} [o.clock]    { now: () => Date } (tests)
 */
export function createSupabaseAdapter({ client: sb, userId, onChange = () => {}, appVersion = 'dev', clock = { now: () => new Date() } }) {
  const changed = (collection, action) => onChange({ collection, action });
  const today = () => todayISO(APP_TIME_ZONE, clock.now());

  /** Runs a supabase-js request; throws the mapped error. */
  async function run(request, opts) {
    const { data, error } = await request;
    if (error) throw mapDbError(error, opts);
    return data;
  }
  const rpc = (fn, args, opts) => run(sb.rpc(fn, args), opts);
  const table = (name) => sb.from(name);

  /**
   * Every row of a list, read page by page (Phase 3 fix S2). The server answers at most 1,000
   * rows per request (PostgREST max_rows; the same default in the cloud), so a single read of a
   * longer list came back cut short without any error. Here:
   *   - `query(select)` builds the request; it must be ordered by a unique key (ends with `id`),
   *     so the pages neither overlap nor skip a row;
   *   - each page carries the exact total; the rows are read until they reach it (a server that
   *     answers fewer rows per page than asked is fine);
   *   - a failed page throws (network, session, ...) - the rows read so far are never returned;
   *   - if the total changes between pages (a change from another tab or device), the list is
   *     read again once; if it still does not add up, an error is thrown instead of a partial list.
   */
  async function allPages(query, { what = 'records' } = {}) {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const rows = [];
      let total = null;
      let consistent = true;
      for (;;) {
        const { data, error, count } = await query((columns) => table(columns.from).select(columns.select, { count: 'exact' }))
          .range(rows.length, rows.length + PAGE_SIZE - 1);
        if (error) throw mapDbError(error);
        if (!Array.isArray(data) || typeof count !== 'number') { consistent = false; break; }
        if (total === null) total = count;
        else if (count !== total) { consistent = false; break; }
        rows.push(...data);
        if (rows.length >= total || data.length === 0) break;
      }
      if (consistent && rows.length === total && new Set(rows.map((x) => x.id)).size === rows.length) return rows;
    }
    throw Object.assign(new Error(`Could not load all your ${what}: they changed while loading. Try again.`), { code: 'incomplete_list' });
  }

  async function settingsRow() {
    return plainSettings(await run(table('user_settings').select('*').eq('user_id', userId).single(), { what: 'Settings' }));
  }
  const categoriesNow = async () => categoryOptions((await settingsRow()).custom_categories);

  async function getContact(id) {
    const row = await run(table('contacts').select('*').eq('id', id).maybeSingle());
    if (!row) throw new NotFoundError('Contact');
    return plain(row);
  }
  async function allRows(name, order = 'created_at') {
    return (await allPages((from) => from({ from: name, select: '*' }).order(order, { ascending: true }).order('id', { ascending: true }), { what: WHAT[name] }))
      .map(plain);
  }
  async function activeNotes(callIds = null) {
    const rows = await allPages((from) => {
      let q = from({ from: 'call_annotations', select: 'id, call_id, reason, created_at' }).eq('type', 'recorded_in_error').is('withdrawn_at', null);
      if (callIds) q = q.in('call_id', callIds);
      return q.order('id', { ascending: true });
    }, { what: 'call notes' });
    return new Map(rows.map((a) => [a.call_id, { id: a.id, reason: a.reason, created_at: new Date(a.created_at).toISOString() }]));
  }

  // ---- Contacts ---------------------------------------------------------------------------

  const contacts = {
    async list() {
      return (await allPages((from) => from({ from: 'contacts', select: '*' }).order('id', { ascending: true }), { what: 'contacts' }))
        .map(plain).sort((a, b) => a.full_name.localeCompare(b.full_name));
    },
    get: getContact,
    async findDuplicates(candidate, { excludeId = null } = {}) {
      return findDuplicateContacts(candidate, await contacts.list(), { excludeId });
    },
    async create(input) {
      const t = today();
      const { value, errors } = validateContact(input, { today: t, categories: await categoriesNow() });
      if (hasErrors(errors)) throw new ValidationError(errors);
      const frequency = { value: value.call_frequency_value, unit: value.call_frequency_unit };
      const row = await run(table('contacts').insert({
        ...value,
        user_id: userId,
        next_call_date: initialNextCallDate({ lastCallDate: value.last_call_date, frequency, today: t, firstCallDate: value.next_call_date }),
      }).select('*').single());
      changed('contacts', 'create');
      return plain(row);
    },
    /** prepareUpdate on the server (update_contact): version check, next call date, last-call rule. */
    async update(id, patch, { expectedVersion = null } = {}) {
      const existing = await getContact(id);
      const { errors } = validateContact({ ...existing, ...patch }, { today: today(), categories: await categoriesNow() });
      if (hasErrors(errors)) throw new ValidationError(errors);
      const allowed = ['full_name', 'mobile_number', 'mobile_number_2', 'email', 'category', 'priority', 'call_frequency_value',
        'call_frequency_unit', 'last_call_date', 'next_call_date', 'birthday', 'groups', 'notes'];
      const clean = Object.fromEntries(Object.entries(patch || {}).filter(([k]) => allowed.includes(k)));
      const row = await rpc('update_contact', { p_id: id, p_patch: clean, p_expected_version: expectedVersion ?? null }, { what: 'Contact' });
      changed('contacts', 'update');
      return plain(row);
    },
    async bulkUpdate(ids, changes) {
      const r = await rpc('bulk_update_contacts', { p_ids: ids, p_changes: changes || {} });
      changed('contacts', 'bulk-update');
      return { updated: r.updated, undoId: r.undo_id };
    },
    async remove(id) {
      const r = await rpc('delete_contacts', { p_ids: [id] });
      changed('contacts', 'delete');
      return { removedCalls: r.removed_calls, removedReminders: r.removed_reminders, undoId: r.undo_id };
    },
    async bulkRemove(ids) {
      const r = await rpc('delete_contacts', { p_ids: ids });
      changed('contacts', 'bulk-delete');
      return { removedContacts: r.removed_contacts, removedCalls: r.removed_calls, removedReminders: r.removed_reminders, undoId: r.undo_id };
    },
    async deletionImpact(ids) {
      const list = [...new Set(ids || [])];
      if (!list.length) return { contacts: 0, calls: 0, reminders: 0 };
      const count = async (name, column) => {
        const { count: n, error } = await table(name).select('id', { count: 'exact', head: true }).in(column, list);
        if (error) throw mapDbError(error);
        return n ?? 0;
      };
      return { contacts: await count('contacts', 'id'), calls: await count('call_history', 'contact_id'), reminders: await count('reminders', 'contact_id') };
    },
    /** CSV import (1I): all or nothing (import_contacts). */
    async importMany(inputs) {
      const r = await rpc('import_contacts', { p_rows: inputs });
      changed('contacts', 'import-csv');
      return { added: r.added };
    },
  };

  // ---- Call history (append-only: no update or delete) --------------------------------------

  const calls = Object.freeze({
    async get(id) {
      const row = await run(table('call_history').select('*').eq('id', id).maybeSingle());
      if (!row) throw new NotFoundError('Call');
      return { ...plain(row), error: (await activeNotes([id])).get(id) || null };
    },
    async list({ contact_id = null, from = null, to = null, outcome = null } = {}) {
      const rows = (await allPages((select) => {
        let q = select({ from: 'call_history', select: '*' });
        if (contact_id) q = q.eq('contact_id', contact_id);
        if (from) q = q.gte('call_date', from);
        if (to) q = q.lte('call_date', to);
        if (outcome) q = q.eq('outcome', outcome);
        return q.order('called_at', { ascending: false }).order('created_at', { ascending: false }).order('id', { ascending: false });
      }, { what: 'calls' })).map(plain);
      const errors = await activeNotes();
      return rows.map((c) => ({ ...c, error: errors.get(c.id) || null }));
    },
    /** record_call: history entry + schedule + follow-ups, in one transaction. */
    async record(input) {
      const { value, errors } = validateCallInput(input, { today: today() });
      if (hasErrors(errors)) throw new ValidationError(errors);
      const r = await rpc('record_call', {
        p_contact_id: value.contact_id, p_call_date: value.call_date, p_outcome: value.outcome,
        p_call_time: value.call_time, p_notes: value.notes, p_follow_up_date: value.follow_up_date,
      }, { what: 'Contact' });
      changed('call_history', 'create');
      const s = r.schedule;
      return {
        call: plain(r.call),
        contact: plain(r.contact),
        schedule: { resetsSchedule: s.resets_schedule, scheduleChanged: s.schedule_changed, last_call_date: s.last_call_date, next_call_date: s.next_call_date, reason: s.reason },
        reminder: r.reminder ? plain(r.reminder) : null,
        completedReminderIds: r.completed_reminder_ids || [],
        outcomeLabel: CALL_OUTCOMES[value.outcome].label,
      };
    },
    async markInError(callId, reason) {
      // The same browser-side check as Demo Mode first (the database checks it again).
      const text = String(reason ?? '').trim();
      if (!text) throw new ValidationError({ reason: 'Say briefly why this call was recorded in error.' });
      if (text.length > LIMITS.ERROR_REASON) throw new ValidationError({ reason: `Keep the reason to ${LIMITS.ERROR_REASON} characters or fewer.` });
      const r = await rpc('mark_call_in_error', { p_call_id: callId, p_reason: text }, { what: 'Call' });
      changed('call_history', 'annotate');
      return { annotation: plain(r.annotation), schedule: r.schedule, reminders: r.reminders };
    },
    async clearError(callId) {
      const r = await rpc('clear_call_error', { p_call_id: callId }, { what: 'Call' });
      changed('call_history', 'annotate');
      return { schedule: r.schedule };
    },
  });

  // ---- Reminders ------------------------------------------------------------------------

  async function getReminder(id) {
    const row = await run(table('reminders').select('*').eq('id', id).maybeSingle());
    if (!row) throw new NotFoundError('Reminder');
    return plain(row);
  }
  const DUPLICATE = { title: 'You already have this reminder for that date.' };

  const reminders = {
    /** No write on read: birthdays are kept in step by the database (trigger + daily job). */
    async list({ status = null, contact_id = null, type = null } = {}) {
      return (await allPages((from) => {
        let q = from({ from: 'reminders', select: '*' });
        if (status) q = q.eq('status', status);
        if (contact_id) q = q.eq('contact_id', contact_id);
        if (type) q = q.eq('type', type);
        return q.order('id', { ascending: true });
      }, { what: 'reminders' })).map(plain)
        .sort((a, b) => String(a.due_date ?? '').localeCompare(String(b.due_date ?? '')) || String(a.title).localeCompare(String(b.title)));
    },
    async create(input) {
      if (input?.type === 'birthday') throw new ValidationError({ type: 'Birthday reminders are created automatically from a contact\'s birthday.' });
      const { value, errors } = validateReminder({ ...input, status: 'pending', snoozed_from: null });
      if (hasErrors(errors)) throw new ValidationError(errors);
      if (value.contact_id) await getContact(value.contact_id);
      const row = await run(table('reminders').insert({
        ...value, user_id: userId, completed_at: null, source_call_id: null,
        repeat_anchor: value.repeat === 'yearly' ? value.due_date.slice(5) : null,
      }).select('*').single(), { what: 'Contact', duplicate: DUPLICATE });
      changed('reminders', 'create');
      return plain(row);
    },
    async update(id, patchIn) {
      // Status and completion change only through complete() / reopen(); snoozing through snooze().
      const { status: _s, completed_at: _c, completed_by_call_id: _b, snoozed_from: _f, source_call_id: _k, next_reminder_id: _n, ...patch } = patchIn || {};
      const r = await getReminder(id);
      if (r.type === 'birthday') throw new ValidationError({ title: 'Birthday reminders follow the contact\'s birthday. Edit the contact instead.' }, 'Birthday reminders follow the contact\'s birthday. Edit the contact instead.');
      if (patch.type === 'birthday') throw new ValidationError({ type: 'Choose another type.' });
      const { value, errors } = validateReminder({ ...r, ...patch });
      if (hasErrors(errors)) throw new ValidationError(errors);
      if (value.contact_id) await getContact(value.contact_id);
      const changes = { contact_id: value.contact_id ?? null, type: value.type, title: value.title, notes: value.notes, due_date: value.due_date, repeat: value.repeat };
      if (value.due_date !== r.due_date) changes.snoozed_from = null; // a new date is a new plan, not a snooze
      changes.repeat_anchor = value.repeat === 'yearly'
        ? (value.due_date !== r.due_date || r.repeat !== 'yearly' || !r.repeat_anchor ? value.due_date.slice(5) : r.repeat_anchor)
        : null;
      const row = await run(table('reminders').update(changes).eq('id', id).select('*').maybeSingle(), { what: 'Reminder', duplicate: DUPLICATE });
      if (!row) throw new NotFoundError('Reminder');
      changed('reminders', 'update');
      return plain(row);
    },
    async snooze(id, { days = null, date = null } = {}) {
      if (days !== null && !date) snoozeTarget(today(), days); // same range check as Demo Mode (1-365)
      const row = await rpc('snooze_reminder', { p_id: id, p_date: date ?? null, p_days: date ? null : days }, { what: 'Reminder' });
      changed('reminders', 'snooze');
      return plain(row);
    },
    async complete(id) {
      const r = await rpc('complete_reminder', { p_id: id }, { what: 'Reminder' });
      changed('reminders', 'update');
      return { reminder: plain(r.reminder), next: r.next ? plain(r.next) : null };
    },
    async reopen(id) {
      const r = await rpc('reopen_reminder', { p_id: id }, { what: 'Reminder' });
      changed('reminders', 'update');
      return r ? plain(r) : null;
    },
    async remove(id) {
      const r = await getReminder(id);
      if (r.type === 'birthday') throw new ValidationError({ type: 'Birthday reminders follow the contact\'s birthday. Remove the birthday from the contact instead.' }, 'Birthday reminders follow the contact\'s birthday. Remove the birthday from the contact instead.');
      const rows = await run(table('reminders').delete().eq('id', id).select('id'));
      if (!rows.length) throw new NotFoundError('Reminder');
      changed('reminders', 'delete');
    },
  };

  // ---- Settings ---------------------------------------------------------------------------

  const settings = {
    get: settingsRow,
    async update(patch) {
      const { value, errors } = validateSettings(patch);
      if (hasErrors(errors)) throw new ValidationError(errors);
      if ('custom_categories' in value) {
        // A category of your own can be removed only when no contact uses it (the same message as Demo Mode;
        // the database refuses it too).
        const before = (await settingsRow()).custom_categories || [];
        const kept = new Set(value.custom_categories.map(categoryKey));
        for (const removed of before.filter((l) => !kept.has(categoryKey(l)))) {
          const { count: n } = await table('contacts').select('id', { count: 'exact', head: true }).eq('category', categoryKey(removed));
          if (n) {
            const msg = `${n === 1 ? '1 contact uses' : `${n} contacts use`} "${labelOf(categoryOptions(before), categoryKey(removed))}". Give ${n === 1 ? 'it' : 'them'} another category first (Contacts › select › Category), then remove it.`;
            throw new ValidationError({ custom_categories: msg }, msg);
          }
        }
      }
      const changes = Object.fromEntries(SETTINGS_COLUMNS.filter((k) => k in value).map((k) => [k, value[k]]));
      const row = Object.keys(changes).length
        ? await run(table('user_settings').update(changes).eq('user_id', userId).select('*').single())
        : await run(table('user_settings').select('*').eq('user_id', userId).single());
      changed('user_settings', 'update');
      return plainSettings(row);
    },
    async today() {
      return today();
    },
  };

  // ---- Backup -------------------------------------------------------------------------------

  async function dataset() {
    const [c, k, r, a, s] = await Promise.all([allRows('contacts'), allRows('call_history'), allRows('reminders'), allRows('call_annotations'), settingsRow()]);
    return { contacts: c, call_history: k, reminders: r, call_annotations: a, user_settings: s };
  }

  const backup = {
    async export(account) {
      return buildBackup({ dataset: await dataset(), account, appVersion, source: 'supabase', now: clock.now() });
    },
    async preview(fileText) {
      const current = await dataset();
      let result;
      try {
        result = await validateBackup(fileText, { today: today(), now: clock.now() });
      } catch (err) {
        result = { ok: false, errors: [`The file could not be checked: ${err.message}`], warnings: [] };
      }
      const counts = { contacts: current.contacts.length, call_history: current.call_history.length, reminders: current.reminders.length };
      if (!result.ok) return { ...result, plan: null, current: counts };
      // "Add new records only": the server gives new ids, so records are matched by id AND by
      // content (planServerMerge); the preview shows exactly what the import will add.
      const plan = planImport(result.data, current);
      return { ...result, plan: { ...plan, merge: planServerMerge(result.data, current).merge }, current: counts };
    },
    /**
     * import_backup on the server: checks again, gives every record a NEW id, keeps every link.
     * Merge sends only the records that are not in the account yet (worked out again on the
     * current data, so a change made after the preview is respected): nothing is duplicated.
     */
    async import(preview, { mode, confirmed = false }) {
      if (!preview?.ok || !preview.data) throw new ImportError('Nothing to import - the file did not pass validation.', preview?.errors ?? []);
      if (!['merge', 'replace'].includes(mode)) throw new ImportError(`Unknown import mode "${mode}".`);
      let payload = preview.data;
      if (mode === 'merge') {
        const current = await dataset();
        const plan = planServerMerge(preview.data, current);
        if (['contacts', 'call_history', 'reminders', 'call_annotations'].every((c) => plan.data[c].length === 0)) {
          const total = { contacts: current.contacts.length, call_history: current.call_history.length, reminders: current.reminders.length, call_annotations: current.call_annotations.length };
          return { mode, added: { contacts: 0, call_history: 0, reminders: 0, call_annotations: 0 }, total, rescheduled: 0, skipped: {} };
        }
        payload = plan.data;
      }
      const r = await rpc('import_backup', { p_data: payload, p_mode: mode, p_confirmed: Boolean(confirmed), p_app_version: preview.meta?.app_version ?? null });
      changed('all', 'import');
      return { mode: r.mode, added: r.added, total: r.total, rescheduled: r.rescheduled, skipped: r.skipped };
    },
  };

  // ---- Shared undo (data.undo → undo_action, 30 seconds) ------------------------------------
  const actions = Object.freeze({
    async undo(undoId) {
      const r = await rpc('undo_action', { p_id: undoId });
      changed('all', 'undo');
      return { restored: r.restored, skipped: r.skipped };
    },
  });

  // ---- Live updates (Batch 2.9): Realtime Broadcast on the private topic cm:user:<id> -------
  /**
   * Calls onExternal({ collection, action: 'external' }) when this user's data changed in
   * another tab or device (migration 6 sends { table, op } per changed statement; no record
   * data). Messages within 200 ms become ONE event; after a lost connection comes back, one
   * full refresh ({ collection: 'all' }) because messages may have been missed.
   * This tab's own changes also come back once; pages reload, but redraw only if the data
   * differs from what is on screen (Phase 3 fix T1, ui/page-refresh.js).
   * @returns {() => void} stop
   */
  function watchChanges(onExternal, { onStatus = () => {}, groupMs = 200 } = {}) {
    // One channel per client and topic: joining the same topic twice on one connection
    // would make Realtime close the first join. Every watcher listens on the shared one.
    let shared = liveChannels.get(sb);
    if (!shared || shared.topic !== `cm:user:${userId}`) {
      shared = openLiveChannel(sb, userId, groupMs);
      liveChannels.set(sb, shared);
    }
    const watcher = { onExternal, onStatus };
    shared.watchers.add(watcher);
    if (shared.status) onStatus(shared.status);
    return () => {
      shared.watchers.delete(watcher);
      if (!shared.watchers.size) {
        shared.stop();
        if (liveChannels.get(sb) === shared) liveChannels.delete(sb);
      }
    };
  }

  return { mode: 'supabase', userId, capabilities: SUPABASE_CAPABILITIES, contacts, calls, reminders, settings, backup, actions, watchChanges };
}
