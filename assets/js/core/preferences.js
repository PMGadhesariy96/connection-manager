// Browser-level UI preferences (e.g. table vs card view). These are display
// conveniences for this browser only - not user data - so they live here
// rather than in the data-service layer, and are never exported or synced.
import { storage } from './storage.js';

export const getPref = (key, fallback = null) => storage.get(`pref.${key}`, fallback);
export const setPref = (key, value) => storage.trySet(`pref.${key}`, value);
