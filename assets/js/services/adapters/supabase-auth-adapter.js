// SUPABASE AUTH ADAPTER (Phase 2, Batch 2.7) - real accounts with Supabase Auth.
//
// Implements the same adapter interface as demo-auth-adapter.js, behind the async auth
// contract of services/auth-service.js (pages do not change). Loaded on demand only in
// Supabase mode (config.DATA_MODE = 'supabase'). Mapping: docs/phase2-auth-security.md §1-3.
//
//   sign-up     auth.signUp with email confirmation (policies.requiresEmailConfirmation);
//               the confirmation email goes to Mailpit locally (D8)
//   sign-in     auth.signInWithPassword; the account is remembered on this device
//               (email + name only) for the reset-PIN screen
//   sign-out    auth.signOut({ scope: 'local' }); after a password reset: scope 'global'
//   session     kept by supabase-js in this browser (through core/storage.js), refreshed
//               automatically; the first check on each page asks the server
//   forgot      the reset PIN only (no reset by email): the Edge Function reset-with-pin
//               checks the PIN and returns a one-time recovery token_hash; the reset page
//               verifies it (auth.verifyOtp) and sets the new password (auth.updateUser)
//
// The app is for one user on their own devices (owner, 2026-11-27): with no account
// remembered on a device, the PIN resets the project's only account.

import { createClient } from '../../../vendor/supabase-js.mjs';
import { validateRegistration, PASSWORD_MIN } from '../../domain/validation.js';
import { AuthError } from '../errors.js';
import { RESET_MESSAGES } from '../auth-messages.js';

export const SUPABASE_AUTH_CAPABILITIES = Object.freeze({ sampleAccount: false, rememberMe: false, demoAccounts: false });
export const SUPABASE_AUTH_POLICIES = Object.freeze({ requiresEmailConfirmation: true });

const SESSION_KEY = 'sb.auth'; // supabase-js session (through core/storage.js, so prefixed "cm.")
const KNOWN = 'auth.known_accounts'; // [{ email, full_name }] that signed in on this device
const VERIFIED = 'auth.reset_verified'; // { token, email } - a reset link checked in this tab
const USED = 'auth.reset_used'; // reset links already used in this tab

const toUser = (u) => (u ? { id: u.id, email: u.email, full_name: u.user_metadata?.full_name ?? '', created_at: u.created_at, is_sample: false } : null);

/** Supabase / network errors → AuthError with the contract's codes (phase2-auth-security.md §3). */
export function mapAuthError(err) {
  if (err instanceof AuthError) return err;
  const code = err?.code || '';
  const status = err?.status;
  const network = err?.name === 'AuthRetryableFetchError' || err?.name === 'FunctionsFetchError' || err instanceof TypeError;
  if (network) return new AuthError('Could not reach the server. Check your connection and try again.', { code: 'network' });
  if (code === 'invalid_credentials') return new AuthError('Email or password is incorrect.', { code: 'invalid_credentials' });
  if (code === 'email_not_confirmed') return new AuthError('Confirm your email first: open the link we sent you, then sign in.', { code: 'email_not_confirmed' });
  if (code === 'user_already_exists' || code === 'email_exists') return new AuthError('An account with this email already exists.', { code: 'email_taken', fieldErrors: { email: 'An account with this email already exists.' } });
  if (code === 'weak_password') return new AuthError(`Use at least ${PASSWORD_MIN} characters.`, { code: 'weak_password', fieldErrors: { password: `Use at least ${PASSWORD_MIN} characters.` } });
  if (code === 'same_password') return new AuthError('Choose a password you have not used for this account.', { code: 'validation', fieldErrors: { password: 'Choose a password you have not used for this account.' } });
  if (code === 'over_request_rate_limit' || code === 'over_email_send_rate_limit' || status === 429) return new AuthError('Too many attempts. Wait a few minutes.', { code: 'rate_limited' });
  if (code === 'otp_expired' || code === 'flow_state_expired') return new AuthError(RESET_MESSAGES.expired, { code: 'token_expired' });
  if (code === 'flow_state_not_found' || code === 'bad_code_verifier') return new AuthError(RESET_MESSAGES.invalid, { code: 'token_invalid' });
  if (code === 'session_not_found' || code === 'refresh_token_not_found' || status === 401) return new AuthError('Your session has expired. Please sign in again.', { code: 'session_expired' });
  return new AuthError(err?.message || 'Something went wrong. Please try again.', { code: code || 'auth_error' });
}

/**
 * @param {object} o
 * @param {string} o.url       Supabase project URL (config.SUPABASE.url)
 * @param {string} o.key       the public anon / publishable key (never the secret key)
 * @param {object} o.local     core/storage.js store for this browser (session, remembered accounts)
 * @param {object} o.session   core/storage.js store for this tab (reset-link state)
 * @param {object} [o.client]  an existing supabase-js client (tests)
 * @param {string} [o.redirectTo] where the confirmation email's link leads (default: this site's sign-in page)
 * @param {object} [o.clientOptions] extra supabase-js options (Node tests: a Realtime transport, as Node 20 has no WebSocket)
 */
export function createSupabaseAuthAdapter({ url, key, local, session, client = null, redirectTo = null, clientOptions = {} }) {
  const sb = client ?? createClient(url, key, {
    ...clientOptions,
    auth: {
      flowType: 'pkce',
      persistSession: true,
      autoRefreshToken: Boolean(globalThis.document),
      detectSessionInUrl: false,
      storageKey: SESSION_KEY,
      storage: {
        getItem: (k) => local.get(k, null),
        setItem: (k, v) => local.set(k, v),
        removeItem: (k) => local.remove(k),
      },
    },
  });
  let lastUserId; // the user this tab knows about (undefined = not checked yet)
  let checkedWithServer = false;
  let endedByServer = false; // the server refused the saved session (takeSessionEnded)
  // supabase-js reports this tab's own sign-in / sign-out while the call is still running:
  // those are not "changes in another tab", so watch() ignores events during our own calls.
  let ownCalls = 0;
  const own = async (fn) => {
    ownCalls += 1;
    try {
      return await fn();
    } finally {
      setTimeout(() => { ownCalls -= 1; }, 0);
    }
  };

  const remember = (user) => {
    if (!user?.email) return;
    const list = (local.get(KNOWN, []) || []).filter((a) => a.email !== user.email);
    local.trySet(KNOWN, [{ email: user.email, full_name: user.full_name }, ...list].slice(0, 10));
  };
  const knownAccounts = () => (local.get(KNOWN, []) || []).filter((a) => a?.email);

  async function sessionUser() {
    const { data } = await sb.auth.getSession();
    return toUser(data.session?.user ?? null);
  }

  /** The signed-in user. The first call on a page also asks the server (a revoked session ends here). */
  async function getUser() {
    let user = await sessionUser();
    if (user && !checkedWithServer) {
      const { data, error } = await sb.auth.getUser();
      if (error && !(error.name === 'AuthRetryableFetchError')) {
        await own(() => sb.auth.signOut({ scope: 'local' })).catch(() => {});
        user = null;
        endedByServer = true;
      } else {
        checkedWithServer = true; // offline (D7): the saved session is used
        if (data?.user) user = toUser(data.user);
      }
    }
    lastUserId = user?.id ?? null;
    return user;
  }

  async function signUp({ full_name, email, password, confirm_password }) {
    const { value, errors } = validateRegistration({ full_name, email, password, confirm_password });
    if (Object.keys(errors).length) throw new AuthError('Please correct the highlighted fields.', { code: 'validation', fieldErrors: errors });
    const emailRedirectTo = redirectTo ?? (globalThis.location ? new URL('index.html', globalThis.location.href).href : undefined);
    const { data, error } = await sb.auth.signUp({ email: value.email, password, options: { data: { full_name: value.full_name }, emailRedirectTo } });
    if (error) throw mapAuthError(error);
    // With email confirmation on there is no session yet, and Supabase does not say whether the
    // email was already registered (no account probing): the screen says "check your email".
    return toUser(data.user) ?? { id: null, email: value.email, full_name: value.full_name, created_at: null, is_sample: false };
  }

  async function signIn({ email, password }) {
    const address = String(email ?? '').trim().toLowerCase();
    if (!address || !password) {
      const fieldErrors = {};
      if (!address) fieldErrors.email = 'Enter your email address.';
      if (!password) fieldErrors.password = 'Enter your password.';
      throw new AuthError('Please correct the highlighted fields.', { code: 'validation', fieldErrors });
    }
    const { data, error } = await own(() => sb.auth.signInWithPassword({ email: address, password }));
    if (error) throw mapAuthError(error);
    const user = toUser(data.user);
    lastUserId = user.id;
    checkedWithServer = true;
    remember(user);
    return user;
  }

  async function signOut({ scope = 'local' } = {}) {
    lastUserId = null;
    try {
      await own(() => sb.auth.signOut({ scope }));
    } catch { /* offline: the local session is removed below anyway */ }
    local.remove(SESSION_KEY);
  }

  // ---- Forgot password: the reset PIN (Edge Function reset-with-pin) ------------------------

  async function callResetFunction(body) {
    const { data, error } = await sb.functions.invoke('reset-with-pin', { body });
    if (!error) return data;
    if (error.name === 'FunctionsFetchError' || error.name === 'FunctionsRelayError') throw mapAuthError({ name: 'FunctionsFetchError' });
    let info = {};
    try {
      info = await error.context.json();
    } catch { /* not JSON */ }
    if (info.code === 'pin_wrong') {
      const left = Number(info.tries_left) || 0;
      throw new AuthError('Wrong PIN.', { code: 'pin_wrong', fieldErrors: { pin: `Wrong PIN. ${left} ${left === 1 ? 'try' : 'tries'} left.` } });
    }
    if (info.code === 'pin_locked') {
      const mins = Number(info.minutes) || 15;
      throw new AuthError(info.just_locked ? `Wrong PIN. Too many wrong tries: try again in ${mins} minutes.` : `Too many wrong PINs. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`, { code: 'pin_locked' });
    }
    if (info.code === 'validation') throw new AuthError('Enter the reset PIN.', { code: 'validation', fieldErrors: { pin: 'Enter the reset PIN.' } });
    if (info.code === 'no_single_account') throw new AuthError(info.message, { code: 'no_accounts' });
    if (info.code === 'not_configured') throw new AuthError(info.message, { code: 'not_available' });
    throw new AuthError('Something went wrong. Please try again.', { code: 'auth_error' });
  }

  /**
   * A right PIN gives a one-time reset token:
   *   - for `email` when it is given (chosen from this device's list), else
   *   - for the only account remembered on this device, else
   *   - { accounts } to choose from, when several are remembered (the PIN is checked first), else
   *   - for the project's only account (one-user app; no account remembered on this device).
   * @returns {Promise<{ token: string } | { accounts: Array<{ email, full_name }> }>}
   */
  async function resetWithPin({ pin, email = '' }) {
    const typed = String(pin ?? '').trim();
    if (!typed) throw new AuthError('Enter the reset PIN.', { code: 'validation', fieldErrors: { pin: 'Enter the reset PIN.' } });
    const known = knownAccounts();
    let target = String(email ?? '').trim().toLowerCase();
    if (!target && known.length === 1) target = known[0].email;
    if (!target && known.length > 1) {
      await callResetFunction({ pin: typed, check_only: true });
      return { accounts: known.map((a) => ({ email: a.email, full_name: a.full_name })) };
    }
    const r = await callResetFunction(target ? { pin: typed, email: target } : { pin: typed });
    return { token: r.token_hash };
  }

  /** @returns {Promise<{ ok: true, email } | { ok: false, reason: 'invalid'|'expired'|'used' }>} */
  async function checkResetToken(token) {
    if (!token) return { ok: false, reason: 'invalid' };
    if ((session.get(USED, []) || []).includes(token)) return { ok: false, reason: 'used' };
    const verified = session.get(VERIFIED, null);
    if (verified?.token === token) {
      const user = await sessionUser();
      if (user?.email === verified.email) return { ok: true, email: verified.email };
    }
    const { data, error } = await own(() => sb.auth.verifyOtp({ token_hash: token, type: 'recovery' }));
    if (error) {
      if (error.name === 'AuthRetryableFetchError') throw mapAuthError(error);
      return { ok: false, reason: error.code === 'otp_expired' ? 'expired' : 'invalid' };
    }
    // The recovery link signs this tab in (Supabase): the new password is set with that session.
    lastUserId = data.user?.id ?? null;
    session.trySet(VERIFIED, { token, email: data.user.email });
    return { ok: true, email: data.user.email };
  }

  async function resetPassword({ token, password, confirm_password }) {
    const fieldErrors = {};
    if (!password) fieldErrors.password = 'Choose a new password.';
    else if (password.length < PASSWORD_MIN) fieldErrors.password = `Use at least ${PASSWORD_MIN} characters.`;
    if (password && password !== confirm_password) fieldErrors.confirm_password = 'Passwords do not match.';
    if (Object.keys(fieldErrors).length) throw new AuthError('Please correct the highlighted fields.', { code: 'validation', fieldErrors });
    const check = await checkResetToken(token);
    if (!check.ok) throw new AuthError(RESET_MESSAGES[check.reason], { code: `token_${check.reason}` });
    const { error } = await own(() => sb.auth.updateUser({ password }));
    if (error) throw mapAuthError(error);
    session.trySet(USED, [...(session.get(USED, []) || []), token].slice(-20));
    session.remove(VERIFIED);
    await signOut({ scope: 'global' }); // every session ends after a password change
    return { email: check.email };
  }

  /** Changes made in another tab (supabase-js shares the session between tabs). */
  function watch(fn) {
    const { data } = sb.auth.onAuthStateChange((event, s) => {
      if (!['SIGNED_IN', 'SIGNED_OUT'].includes(event)) return;
      const id = s?.user?.id ?? null;
      if (ownCalls > 0) return; // this tab's own sign-in / sign-out
      if (lastUserId === undefined || id === lastUserId) return; // nothing new
      lastUserId = id;
      fn();
    });
    return () => data.subscription.unsubscribe();
  }

  return {
    mode: 'supabase',
    capabilities: SUPABASE_AUTH_CAPABILITIES,
    policies: SUPABASE_AUTH_POLICIES,
    getUser, signUp, signIn, signOut, resetWithPin, checkResetToken, resetPassword, watch,
    /** Batch 2.12: true once after getUser() ended a session the server no longer accepts. */
    takeSessionEnded() {
      const ended = endedByServer;
      endedByServer = false;
      return ended;
    },
    /** The supabase-js client, for the Supabase data adapter (Batch 2.8): one session per tab. */
    client: sb,
  };
}
