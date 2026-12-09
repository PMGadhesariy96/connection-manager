// ⚠ DEMO AUTHENTICATION - Phase 1 only. NOT real security.
//
// Simulates sign-up / sign-in / password reset entirely inside this browser
// so the screens can be built and tested before Supabase Auth exists.
// Anyone with access to this browser profile can read or change these
// accounts. Phase 2 replaces this file with Supabase Auth.
//
// Passwords are still never stored in plain text: they are hashed with
// PBKDF2-SHA-256 (Web Crypto). On an insecure origin (e.g. a LAN IP), where
// Web Crypto is unavailable, a weak fallback hash is used and flagged.
//
// Storage:
//   cm.demo.auth.users          (localStorage)   → [{ id, email, full_name, password, created_at, is_sample }]
//   cm.demo.auth.session        (localStorage if "keep me signed in", else sessionStorage)
//   cm.demo.auth.reset_tokens   (localStorage)   → simulated "email" reset links

import { validateRegistration, validateEmailOnly, PASSWORD_MIN } from '../../domain/validation.js';
import { uuid } from '../../core/utilities.js';
import { AuthError } from '../errors.js';
import { RESET_MESSAGES } from '../auth-messages.js';

const USERS = 'demo.auth.users';
const SESSION = 'demo.auth.session';
const TOKENS = 'demo.auth.reset_tokens';

const REMEMBER_DAYS = 30;
const SESSION_HOURS = 12;
const RESET_MINUTES = 30;
// Forgot password: a reset is allowed only with this PIN (the final design for
// every mode; there is no reset by email). In Demo Mode the PIN is in the app's
// code, which anyone can read; Phase 2 checks it on the server instead
// (docs/phase2-auth-security.md, "Forgot password with the reset PIN").
const RESET_PIN = '9412';
const PIN_ATTEMPTS = 'demo.auth.reset_pin_attempts';
const PIN_MAX_TRIES = 5;
const PIN_LOCK_MINUTES = 15;
const PBKDF2_ITERATIONS = 150_000;

export const SAMPLE_ACCOUNT = Object.freeze({ email: 'sample@demo.local', full_name: 'Sample User' });

/**
 * What this auth adapter can do (pages show a feature only when it is true):
 *   sampleAccount   "Explore with sample data" (signInSample)
 *   rememberMe      "Keep me signed in" choice at sign-in
 *   demoAccounts    accounts exist only in this browser (Demo Mode wording)
 */
export const DEMO_AUTH_CAPABILITIES = Object.freeze({
  sampleAccount: true, rememberMe: true, demoAccounts: true,
});

/**
 * Rules of this auth mode (not features - so they are not capabilities):
 *   requiresEmailConfirmation  a new account must confirm its email before signing in
 */
export const DEMO_AUTH_POLICIES = Object.freeze({ requiresEmailConfirmation: false });

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const randomHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));

async function hashPassword(password, salt = randomHex(16)) {
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const key = await subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode(salt), iterations: PBKDF2_ITERATIONS }, key, 256);
    return { algo: 'pbkdf2-sha256', iterations: PBKDF2_ITERATIONS, salt, hash: hex(new Uint8Array(bits)) };
  }
  // Insecure-context fallback (demo only): FNV-1a - clearly weak.
  let h = 0x811c9dc5;
  for (const ch of salt + password) h = Math.imul(h ^ ch.codePointAt(0), 0x01000193) >>> 0;
  return { algo: 'fnv1a-insecure-demo', salt, hash: h.toString(16) };
}

async function verifyPassword(password, stored) {
  if (!stored) return false;
  if (stored.algo === 'pbkdf2-sha256' && !globalThis.crypto?.subtle) {
    throw new AuthError('This browser page cannot check passwords here. Open the app on http://localhost instead.', { code: 'insecure_context' });
  }
  const again = await hashPassword(password, stored.salt);
  if (again.algo !== stored.algo) return false;
  // Constant-time-style comparison.
  let diff = again.hash.length ^ stored.hash.length;
  for (let i = 0; i < Math.max(again.hash.length, stored.hash.length); i++) diff |= (again.hash.charCodeAt(i) || 0) ^ (stored.hash.charCodeAt(i) || 0);
  return diff === 0;
}

const publicUser = (u) => (u ? { id: u.id, email: u.email, full_name: u.full_name, created_at: u.created_at, is_sample: Boolean(u.is_sample) } : null);

/**
 * @param {object} p
 * @param {object} p.local    localStorage-backed store
 * @param {object} p.session  sessionStorage-backed store
 * @param {object} [p.clock]  { now(): Date }
 */
export function createDemoAuthAdapter({ local, session, clock = { now: () => new Date() } }) {
  const now = () => clock.now().getTime();
  const users = () => local.get(USERS, []) || [];
  const saveUsers = (list) => local.set(USERS, list);
  const findByEmail = (email) => users().find((u) => u.email === String(email ?? '').trim().toLowerCase());

  function startSession(user, remember) {
    const s = {
      user_id: user.id,
      created_at: new Date(now()).toISOString(),
      expires_at: new Date(now() + (remember ? REMEMBER_DAYS * 86_400_000 : SESSION_HOURS * 3_600_000)).toISOString(),
      remember: Boolean(remember),
    };
    local.remove(SESSION);
    session.remove(SESSION);
    (remember ? local : session).set(SESSION, s);
    return s;
  }

  function clearSession() {
    local.remove(SESSION);
    session.remove(SESSION);
  }

  /** Current session or null (expired sessions and deleted users are cleared). */
  function getSession() {
    const s = session.get(SESSION, null) || local.get(SESSION, null);
    if (!s?.user_id) return null;
    if (Date.parse(s.expires_at) <= now() || !users().some((u) => u.id === s.user_id)) {
      clearSession();
      return null;
    }
    return s;
  }

  function getUser() {
    const s = getSession();
    return s ? publicUser(users().find((u) => u.id === s.user_id)) : null;
  }

  async function signUp({ full_name, email, password, confirm_password, remember = true }) {
    const { value, errors } = validateRegistration({ full_name, email, password, confirm_password });
    if (Object.keys(errors).length) throw new AuthError('Please correct the highlighted fields.', { code: 'validation', fieldErrors: errors });
    // The sample account's address is reserved: a real account with it could be opened by the sample button.
    if (value.email.toLowerCase() === SAMPLE_ACCOUNT.email) {
      throw new AuthError('This email address is reserved for the sample account.', {
        code: 'validation', fieldErrors: { email: 'This email address is reserved for the sample account. Use another one.' },
      });
    }
    if (findByEmail(value.email)) {
      throw new AuthError('An account with this email already exists in this browser.', {
        code: 'email_taken', fieldErrors: { email: 'An account with this email already exists in this browser. Sign in instead.' },
      });
    }
    const user = { id: uuid(), email: value.email, full_name: value.full_name, password: await hashPassword(password), created_at: new Date(now()).toISOString(), is_sample: false };
    saveUsers([...users(), user]);
    startSession(user, remember);
    return publicUser(user);
  }

  async function signIn({ email, password, remember = true }) {
    const fieldErrors = {};
    if (!String(email ?? '').trim()) fieldErrors.email = 'Enter your email address.';
    if (!password) fieldErrors.password = 'Enter your password.';
    if (Object.keys(fieldErrors).length) throw new AuthError('Please correct the highlighted fields.', { code: 'validation', fieldErrors });
    const user = findByEmail(email);
    // Same message whether the email or the password is wrong.
    if (!user || user.is_sample || !(await verifyPassword(password, user.password))) {
      throw new AuthError('Email or password is incorrect.', { code: 'invalid_credentials' });
    }
    startSession(user, remember);
    return publicUser(user);
  }

  /** Signs in to the built-in sample account (created on first use). */
  async function signInSample() {
    // Only the account created by this button (is_sample) - never a real account that uses the same address.
    let user = users().find((u) => u.is_sample === true) || null;
    let created = false;
    if (!user && findByEmail(SAMPLE_ACCOUNT.email)) {
      throw new AuthError('The sample account is not available in this browser because another account uses its email address.', { code: 'sample_unavailable' });
    }
    if (!user) {
      // Random password nobody knows - the sample account is only reachable via this button.
      user = { id: uuid(), ...SAMPLE_ACCOUNT, password: await hashPassword(randomHex(16)), created_at: new Date(now()).toISOString(), is_sample: true };
      saveUsers([...users(), user]);
      created = true;
    }
    startSession(user, true);
    return { user: publicUser(user), created };
  }

  function signOut() {
    clearSession();
  }

  /**
   * Makes a one-time reset token for an account (used by resetWithPin; no email is
   * sent). Not part of the auth contract: pages never call it.
   */
  async function requestPasswordReset(email) {
    const { errors } = validateEmailOnly(email);
    if (errors.email) throw new AuthError(errors.email, { code: 'validation', fieldErrors: errors });
    const user = findByEmail(email);
    if (!user || user.is_sample) return { demoToken: null };
    const token = randomHex(24);
    const list = (local.get(TOKENS, []) || []).filter((t) => Date.parse(t.expires_at) > now() && !t.used_at);
    list.push({ token, user_id: user.id, created_at: new Date(now()).toISOString(), expires_at: new Date(now() + RESET_MINUTES * 60_000).toISOString(), used_at: null });
    local.set(TOKENS, list);
    return { demoToken: token };
  }

  /**
   * Forgot password with the reset PIN (no email needed). A right PIN gives a
   * one-time reset token, valid for RESET_MINUTES:
   *   - for `email` when it is given (chosen from the list below), else
   *   - for the only account in this browser, else
   *   - { accounts } to choose from, when there are several (call again with the email).
   * After PIN_MAX_TRIES wrong PINs, no PIN is accepted for PIN_LOCK_MINUTES.
   * @returns {Promise<{ token: string } | { accounts: Array<{ email, full_name }> }>}
   */
  async function resetWithPin({ pin, email = '' }) {
    const typed = String(pin ?? '').trim();
    if (!typed) throw new AuthError('Enter the reset PIN.', { code: 'validation', fieldErrors: { pin: 'Enter the reset PIN.' } });

    const tries = local.get(PIN_ATTEMPTS, null) || { count: 0, locked_until: null };
    if (tries.locked_until && Date.parse(tries.locked_until) > now()) {
      const mins = Math.ceil((Date.parse(tries.locked_until) - now()) / 60_000);
      throw new AuthError(`Too many wrong PINs. Try again in ${mins} minute${mins === 1 ? '' : 's'}.`, { code: 'pin_locked' });
    }
    if (typed !== RESET_PIN) {
      const count = (tries.locked_until ? 0 : tries.count) + 1;
      if (count >= PIN_MAX_TRIES) {
        local.set(PIN_ATTEMPTS, { count: 0, locked_until: new Date(now() + PIN_LOCK_MINUTES * 60_000).toISOString() });
        throw new AuthError(`Wrong PIN. Too many wrong tries: try again in ${PIN_LOCK_MINUTES} minutes.`, { code: 'pin_locked' });
      }
      local.set(PIN_ATTEMPTS, { count, locked_until: null });
      const left = PIN_MAX_TRIES - count;
      throw new AuthError('Wrong PIN.', { code: 'pin_wrong', fieldErrors: { pin: `Wrong PIN. ${left} ${left === 1 ? 'try' : 'tries'} left.` } });
    }
    local.set(PIN_ATTEMPTS, { count: 0, locked_until: null });

    // Accounts with a password in this browser (the sample account has none).
    const accounts = users().filter((u) => !u.is_sample);
    if (!accounts.length) throw new AuthError('There is no account in this browser yet. Create one instead.', { code: 'no_accounts' });
    const chosen = email ? findByEmail(email) : accounts.length === 1 ? accounts[0] : null;
    if (email && (!chosen || chosen.is_sample)) throw new AuthError('That account is not in this browser any more. Choose another.', { code: 'validation' });
    if (!chosen) return { accounts: accounts.map((u) => ({ email: u.email, full_name: u.full_name })) };
    const { demoToken } = await requestPasswordReset(chosen.email);
    return { token: demoToken };
  }

  /** @returns {{ ok: true, email } | { ok: false, reason: 'invalid'|'expired'|'used' }} */
  function checkResetToken(token) {
    const entry = (local.get(TOKENS, []) || []).find((t) => t.token === token);
    if (!entry) return { ok: false, reason: 'invalid' };
    if (entry.used_at) return { ok: false, reason: 'used' };
    if (Date.parse(entry.expires_at) <= now()) return { ok: false, reason: 'expired' };
    const user = users().find((u) => u.id === entry.user_id);
    return user ? { ok: true, email: user.email } : { ok: false, reason: 'invalid' };
  }

  async function resetPassword({ token, password, confirm_password }) {
    const check = checkResetToken(token);
    if (!check.ok) throw new AuthError(RESET_MESSAGES[check.reason], { code: `token_${check.reason}` });
    const fieldErrors = {};
    if (!password) fieldErrors.password = 'Choose a new password.';
    else if (password.length < PASSWORD_MIN) fieldErrors.password = `Use at least ${PASSWORD_MIN} characters.`;
    if (password && password !== confirm_password) fieldErrors.confirm_password = 'Passwords do not match.';
    if (Object.keys(fieldErrors).length) throw new AuthError('Please correct the highlighted fields.', { code: 'validation', fieldErrors });

    const list = users();
    const tokens = local.get(TOKENS, []) || [];
    const entry = tokens.find((t) => t.token === token);
    const user = list.find((u) => u.id === entry.user_id);
    user.password = await hashPassword(password);
    // Every reset link of this account stops working, not only the one used.
    const usedAt = new Date(now()).toISOString();
    for (const t of tokens) if (t.user_id === user.id && !t.used_at) t.used_at = usedAt;
    saveUsers(list);
    local.set(TOKENS, tokens);
    clearSession(); // sign out everywhere after a password change
    return { email: user.email };
  }

  /**
   * Calls `fn()` when the session may have changed in ANOTHER tab of this browser
   * (sign-in, sign-out or a cleared site). Returns a function that stops watching.
   */
  function watch(fn) {
    const handler = (e) => {
      if (e.key === null || e.key?.endsWith(SESSION)) fn();
    };
    globalThis.addEventListener?.('storage', handler);
    return () => globalThis.removeEventListener?.('storage', handler);
  }

  return { mode: 'demo', capabilities: DEMO_AUTH_CAPABILITIES, policies: DEMO_AUTH_POLICIES, getSession, getUser, signUp, signIn, signInSample, signOut, requestPasswordReset, resetWithPin, checkResetToken, resetPassword, watch };
}

// Shared with every auth adapter; re-exported for existing imports.
export { RESET_MESSAGES };
