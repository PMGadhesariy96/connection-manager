// PRODUCTION COPY (made by scripts/make-production-copy.mjs, 20261207-1840): cloud project, default
// mode Supabase. Never copy this file back into the local project.
// Application configuration.
//
// DATA_MODE controls which data adapter the data-service layer uses:
//   'demo'     → Phase 1: data lives in this browser's localStorage only.
//   'supabase' → Phase 2: data lives in Supabase (not implemented yet).
//
// Only public values belong here. Supabase *anon* keys are designed to be
// public; the project's SECRET key must NEVER appear in frontend code
// (tests/unit/architecture.test.js fails the build if one does).

// `globalThis.location` is undefined when modules are loaded by Node unit tests.
const isLocalHost = ['localhost', '127.0.0.1', '[::1]'].includes(globalThis.location?.hostname);

// Local development and tests only: on this computer a test can run the app in Supabase
// mode by setting globalThis.__CM_DATA_MODE__ = 'supabase' before the app loads.
// Ignored on any other host.
const MODES = ['demo', 'supabase'];
const testMode = isLocalHost && MODES.includes(globalThis.__CM_DATA_MODE__) ? globalThis.__CM_DATA_MODE__ : null;

// Local use on this computer (Batch 2.11, owner's choice): opening any page with
// ?mode=supabase (or ?mode=demo) makes THIS browser remember that mode, so the app runs on the
// local Supabase database while Demo Mode and its data stay reachable with ?mode=demo.
// Ignored on any other host; the default for everyone else stays below.
const MODE_KEY = 'cm.dev.data_mode';
function chosenLocalMode() {
  if (!isLocalHost) return null;
  try {
    const asked = new URLSearchParams(globalThis.location.search).get('mode');
    if (MODES.includes(asked)) globalThis.localStorage.setItem(MODE_KEY, asked);
    const kept = globalThis.localStorage.getItem(MODE_KEY);
    return MODES.includes(kept) ? kept : null;
  } catch {
    return null; // storage blocked: the default applies
  }
}
const devMode = testMode ?? chosenLocalMode();

export const config = Object.freeze({
  APP_NAME: 'Connection Manager',
  APP_VERSION: '0.2.0',

  DATA_MODE: devMode ?? 'supabase',

  /** Prefix for every localStorage key the app writes. */
  STORAGE_PREFIX: 'cm.',

  /** Shows developer-only links (e.g. the UI kit) when running locally. */
  SHOW_DEV_TOOLS: isLocalHost,

  // PRODUCTION: the cloud Supabase project (Phase 4, Batch 4.4). anonKey holds the PUBLISHABLE key
  // (sb_publishable_…): public by design; RLS decides what it may do. The secret key never goes here.
  SUPABASE: Object.freeze({
    url: 'https://kumtlitlvcvvnhzpurxh.supabase.co',
    anonKey: 'sb_publishable_5Ngv3-XnGKN9Qczr6aiQYQ__QWA8jua',
  }),
});

export const isDemoMode = () => config.DATA_MODE === 'demo';
