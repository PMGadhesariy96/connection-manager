// AUTH-SERVICE LAYER - the only way pages deal with accounts and sessions.
//
//   'demo'     → adapters/demo-auth-adapter.js (simulated, this browser only) ← Phase 1
//   'supabase' → adapters/supabase-auth-adapter.js (Supabase Auth)             ← Phase 2
//   Loaded with a dynamic import() for the current mode only.
//
// Also owns navigation between the sign-in screens and the app, including
// a safe "return to the page you wanted" (?next=…) that cannot redirect to
// another website.
//
// ---- The auth contract (P2: asynchronous and adapter-neutral) -----------------
// Every method returns a Promise, as Supabase Auth does. Pages must await them.
//
//   capabilities              { sampleAccount, rememberMe, demoAccounts }
//                               optional FEATURES of this mode (all on in Demo Mode)
//   policies                  { requiresEmailConfirmation } - RULES of this mode (off in Demo Mode)
//   getSession()              → { user } | null
//   getUser()                 → user | null          user = { id, email, full_name, created_at, is_sample }
//   signIn({ email, password, remember })          → { user }
//   signUp({ full_name, email, password, confirm_password })
//                             → { user, needsEmailConfirmation: false }
//                             | { user: null, needsEmailConfirmation: true, email }
//   signInSample()            → { user, created }      (only with capabilities.sampleAccount)
//   signOut()                 → resolves once the session is really gone (await it before leaving)
//   resetWithPin({ pin, email? }) → { resetUrl } | { accounts }
//                             Forgot password: the reset PIN only (no reset by email, in any mode)
//   checkResetLink(url)       → { ok: true, email } | { ok: false, reason: 'invalid'|'expired'|'used' }
//   completePasswordReset({ link, password, confirm_password }) → { email }
//   onChange(fn)              → unsubscribe. fn({ event: 'SIGNED_IN'|'SIGNED_OUT', user, external })
//                               external = true when it happened in another tab
//
// Errors: AuthError (services/errors.js) with `code`:
//   'validation' (with fieldErrors) · 'email_taken' · 'invalid_credentials' ·
//   'token_invalid' / 'token_expired' / 'token_used' · 'insecure_context' ·
//   'not_available' (feature not offered by this mode).
//   Phase 2 adds: 'email_not_confirmed' · 'rate_limited' · 'weak_password' ·
//   'session_expired' · 'network' (mapped from Supabase errors in its adapter).

import { config } from '../core/config.js';
import { storage, sessionStore } from '../core/storage.js';
import { RESET_MESSAGES } from './auth-messages.js';
import { AuthError, SessionExpiredError } from './errors.js';

export { RESET_MESSAGES };

// The adapter for this mode is loaded on demand (dynamic import), so another
// mode never downloads or runs the Demo Mode code (checked by
// tests/unit/architecture.test.js).
const demoAuth = config.DATA_MODE === 'demo' ? await import('./adapters/demo-auth-adapter.js') : null;
const supabaseAuth = config.DATA_MODE === 'supabase' ? await import('./adapters/supabase-auth-adapter.js') : null;

function createAdapter() {
  if (demoAuth) return demoAuth.createDemoAuthAdapter({ local: storage, session: sessionStore });
  if (supabaseAuth) return supabaseAuth.createSupabaseAuthAdapter({ url: config.SUPABASE.url, key: config.SUPABASE.anonKey, local: storage, session: sessionStore });
  throw new Error(`Auth mode "${config.DATA_MODE}" is not available.`);
}

/** Wraps an auth adapter in the asynchronous contract above. Exported for tests. */
export function createAuthService(adapter) {
  const capabilities = Object.freeze({ ...adapter.capabilities });
  const policies = Object.freeze({ requiresEmailConfirmation: false, ...adapter.policies });
  const listeners = new Set();
  const emit = (event, user, external = false) => listeners.forEach((fn) => {
    try {
      fn({ event, user, external });
    } catch (err) {
      console.error(err);
    }
  });
  const notAvailable = (what) => new AuthError(`${what} is not available here.`, { code: 'not_available' });
  const tokenFrom = (url) => {
    try {
      return new URL(url, 'http://localhost/').searchParams.get('token') || '';
    } catch {
      return '';
    }
  };

  // Changes made in another tab of this browser.
  adapter.watch?.(async () => {
    const user = await adapter.getUser();
    emit(user ? 'SIGNED_IN' : 'SIGNED_OUT', user, true);
  });

  return Object.freeze({
    mode: adapter.mode,
    capabilities,
    policies,
    // Supabase mode: the signed-in supabase-js client, for services/data-service.js only
    // (pages never use it; checked by tests/unit/architecture.test.js).
    client: adapter.client ?? null,
    async getSession() {
      const user = await adapter.getUser();
      return user ? { user } : null;
    },
    async getUser() {
      const user = await adapter.getUser();
      // Batch 2.12: the server no longer accepts this sign-in (expired, revoked, account removed):
      // the sign-in page says why, as it does when a data request gets a 401.
      if (!user && adapter.takeSessionEnded?.()) setFlash(new SessionExpiredError().message, 'info');
      return user;
    },
    async signIn(input) {
      const user = await adapter.signIn(input);
      emit('SIGNED_IN', user);
      return { user };
    },
    async signUp(input) {
      const user = await adapter.signUp(input);
      if (policies.requiresEmailConfirmation) {
        // The account exists but cannot be used until the email is confirmed.
        await adapter.signOut();
        return { user: null, needsEmailConfirmation: true, email: user.email };
      }
      emit('SIGNED_IN', user);
      return { user, needsEmailConfirmation: false };
    },
    async signInSample() {
      if (!capabilities.sampleAccount || !adapter.signInSample) throw notAvailable('The sample account');
      const result = await adapter.signInSample();
      emit('SIGNED_IN', result.user);
      return result;
    },
    async signOut() {
      await adapter.signOut();
      emit('SIGNED_OUT', null);
    },
    /**
     * Forgot password with the reset PIN (the only way to reset, in every mode).
     * Returns { resetUrl } to open, or { accounts } to choose from (then call again
     * with that email).
     */
    async resetWithPin({ pin, email = '' }) {
      if (!adapter.resetWithPin) throw notAvailable('Reset with a PIN');
      const r = await adapter.resetWithPin({ pin, email });
      return r.accounts ? { accounts: r.accounts } : { resetUrl: `reset-password.html?token=${encodeURIComponent(r.token)}` };
    },
    async checkResetLink(url) {
      return adapter.checkResetToken(tokenFrom(url));
    },
    async completePasswordReset({ link, password, confirm_password }) {
      return adapter.resetPassword({ token: tokenFrom(link), password, confirm_password });
    },
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  });
}

export const authService = createAuthService(createAdapter());

// ---- Navigation helpers ---------------------------------------------------------

const DEFAULT_AFTER_LOGIN = 'pages/dashboard.html';

/** Only allows returning to one of our own app pages. */
export function safeNextPath(next) {
  return typeof next === 'string' && /^pages\/[a-z-]+\.html$/.test(next) ? next : DEFAULT_AFTER_LOGIN;
}

const inPagesFolder = () => /\/pages\/[^/]+$/.test(location.pathname);
const rootPrefix = () => (inPagesFolder() ? '../' : '');

/** From a protected page: go to sign-in, remembering where we were. */
export function redirectToLogin() {
  const file = location.pathname.split('/').pop();
  const next = inPagesFolder() && file ? `?next=${encodeURIComponent(`pages/${file}`)}` : '';
  location.replace(`${rootPrefix()}index.html${next}`);
}

/** From a sign-in screen: go into the app (to ?next= if it is safe). */
export function goToApp() {
  const next = new URLSearchParams(location.search).get('next');
  location.replace(rootPrefix() + safeNextPath(next));
}

export function goToLogin({ keepNext = true } = {}) {
  const next = keepNext ? new URLSearchParams(location.search).get('next') : null;
  location.href = `${rootPrefix()}index.html${next ? `?next=${encodeURIComponent(safeNextPath(next))}` : ''}`;
}

// ---- One-time messages shown on the next page (e.g. "You have been signed out") --

const FLASH = 'flash';
export function setFlash(message, type = 'success') {
  sessionStore.trySet(FLASH, { message, type });
}
export function takeFlash() {
  const f = sessionStore.get(FLASH, null);
  sessionStore.remove(FLASH);
  return f;
}
