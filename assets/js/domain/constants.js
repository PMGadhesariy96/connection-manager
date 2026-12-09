// Reference values shared by validation, the data layer and the UI.
// Stored values are lowercase keys (stable, database-friendly);
// labels are for display only. In Phase 2 these become CHECK constraints.

// v2 (Step 1H): adds the call_annotations collection ("recorded in error" notes)
// and the optional reminders.snoozed_from field. v1 backups are migrated.
export const SCHEMA_VERSION = 2;

export const CATEGORIES = Object.freeze([
  { value: 'family', label: 'Family' },
  { value: 'friends', label: 'Friends' },
  { value: 'business', label: 'Business' },
  { value: 'colleagues', label: 'Colleagues' },
  { value: 'relatives', label: 'Relatives' },
  { value: 'other', label: 'Other' },
]);

// ---- Your own categories (Settings › Categories) ---------------------------------
// Stored as labels in user_settings.custom_categories, e.g. ['Job']. The stored
// contact value is the label in lower case ('job'), like the built-in keys.
// "Other" stays last in every list.

/** 'Job ' → 'job' (spaces collapsed, lower case). */
export const categoryKey = (label) => String(label ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** Built-in categories plus the user's own, "Other" last: [{ value, label, custom? }]. */
export function categoryOptions(customLabels = registeredCustom) {
  const custom = (Array.isArray(customLabels) ? customLabels : []).map((label) => ({ value: categoryKey(label), label, custom: true }));
  return [...CATEGORIES.filter((c) => c.value !== 'other'), ...custom, ...CATEGORIES.filter((c) => c.value === 'other')];
}

// The current user's own categories, for display (labels, dropdowns). Kept up to
// date by the data service whenever settings are read or saved. Validation does
// not use this: the data layer passes the list from the saved settings.
let registeredCustom = [];
export function setCustomCategories(labels) {
  registeredCustom = Array.isArray(labels) ? [...labels] : [];
}

export const PRIORITIES = Object.freeze([
  { value: 'high', label: 'High' },
  { value: 'medium', label: 'Medium' },
  { value: 'low', label: 'Low' },
]);

export const REMINDER_TYPES = Object.freeze([
  { value: 'follow_up', label: 'Follow-up' },
  { value: 'birthday', label: 'Birthday' },
  { value: 'important_date', label: 'Important date' },
  { value: 'custom', label: 'Reminder' },
]);

/** Birthday reminders are created and kept in step automatically from each contact's birthday. */
export const AUTO_REMINDER_TYPES = Object.freeze(['birthday']);

export const CALL_ANNOTATION_TYPES = Object.freeze(['recorded_in_error']);

export const REMINDER_STATUSES = Object.freeze(['pending', 'done', 'dismissed']);
export const REMINDER_REPEATS = Object.freeze(['none', 'yearly']);

// Demo data safety copies: previous versions kept (Settings › Demo data) and
// targeted undo records kept for the toast "Undo" button.
export const MAX_VERSIONS = 5;
export const MAX_UNDO = 10;

export const LIMITS = Object.freeze({
  NAME: 100,
  EMAIL: 254,
  NOTES: 2000,
  ERROR_REASON: 500,
  CALL_NOTES: 2000,
  TITLE: 120,
  GROUP_NAME: 30,
  GROUPS_PER_CONTACT: 10,
  CATEGORY_NAME: 30,
  CUSTOM_CATEGORIES: 30,
  PHONE_DIGITS_MIN: 7,
  PHONE_DIGITS_MAX: 15,
});

// Connection Manager is used only in India: every date, time, reminder, schedule,
// report and notification uses India Standard Time (UTC+05:30, no daylight
// saving). The device's own time-zone setting is never used.
export const APP_TIME_ZONE = 'Asia/Kolkata';

export const DEFAULT_SETTINGS = Object.freeze({
  display_name: '',
  timezone: APP_TIME_ZONE, // kept for the backup format; always Asia/Kolkata
  default_frequency_value: 1,
  default_frequency_unit: 'month',
  upcoming_window_days: 1, // "Upcoming" = next call within this many days after today (1 = tomorrow only)
  reminder_time: '09:00',
  notifications_enabled: false, // browser notifications (needs permission)
  daily_summary_enabled: true, // one summary per day at reminder_time (in-app + browser)
  notify_reminders: true, // one browser notification per reminder that is due
  reminder_upcoming_days: 7, // Reminders page "Upcoming" section = due within this many days after today
  custom_categories: Object.freeze([]), // your own categories (labels), Settings › Categories
});

export const labelOf = (list, value) => list.find((x) => x.value === value)?.label ?? value;
export const valuesOf = (list) => list.map((x) => x.value);
