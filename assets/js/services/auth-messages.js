// Messages of the auth contract shared by every auth adapter (Demo Mode and,
// in Phase 2, Supabase). Kept out of the adapters so a page can show them
// without loading any adapter's code.

/** Why a password reset link cannot be used (checkResetLink → reason). */
export const RESET_MESSAGES = Object.freeze({
  invalid: 'This reset link is not valid. Request a new one.',
  expired: 'This reset link has expired. Request a new one.',
  used: 'This reset link has already been used. Request a new one if you still need to reset your password.',
});
