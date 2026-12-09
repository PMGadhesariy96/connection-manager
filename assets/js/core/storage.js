// Safe key/value storage with JSON encoding and a key prefix.
//
//   storage         → window.localStorage  (survives browser restarts)
//   sessionStore    → window.sessionStorage (cleared when the tab closes)
//   createMemoryStorage() → in-memory store for Node unit tests
//
// Write styles:
//   set()    → throws StorageError (important data - the UI must report failures)
//   trySet() → returns true/false   (preferences like theme)
//
// Read styles:
//   get(key, fallback)  → fallback if missing OR unreadable (preferences)
//   getStrict(key)      → undefined if missing, throws StorageError if the
//                         stored value is corrupt. Used for user data so a
//                         damaged record is reported, never silently replaced.

import { config } from './config.js';

export class StorageError extends Error {
  constructor(message, { cause, code = 'storage_error' } = {}) {
    super(message);
    this.name = 'StorageError';
    this.code = code;
    this.cause = cause;
  }
}

export function createStorage(getBackend, prefix = config.STORAGE_PREFIX) {
  const backend = () => {
    try {
      return getBackend();
    } catch {
      return null; // storage disabled by browser privacy settings
    }
  };

  return {
    prefix,

    isAvailable() {
      const b = backend();
      if (!b) return false;
      try {
        const k = `${prefix}__probe`;
        b.setItem(k, '1');
        b.removeItem(k);
        return true;
      } catch {
        return false;
      }
    },

    get(key, fallback = null) {
      try {
        const v = this.getStrict(key);
        return v === undefined ? fallback : v;
      } catch {
        return fallback;
      }
    },

    getStrict(key) {
      const b = backend();
      if (!b) throw new StorageError('Browser storage is not available. Check that site data is allowed for this page.', { code: 'unavailable' });
      const rawValue = b.getItem(prefix + key);
      if (rawValue === null) return undefined;
      try {
        return JSON.parse(rawValue);
      } catch (err) {
        throw new StorageError(`Saved data "${key}" is damaged and could not be read.`, { cause: err, code: 'corrupt' });
      }
    },

    set(key, value) {
      const b = backend();
      if (!b) throw new StorageError('Browser storage is not available. Check that site data is allowed for this page.', { code: 'unavailable' });
      try {
        b.setItem(prefix + key, JSON.stringify(value));
      } catch (err) {
        const full = err?.name === 'QuotaExceededError' || err?.code === 22;
        throw new StorageError(
          full ? 'Browser storage is full. Export a backup and delete old data.' : 'Could not save to browser storage.',
          { cause: err, code: full ? 'quota' : 'write_failed' },
        );
      }
    },

    trySet(key, value) {
      try {
        this.set(key, value);
        return true;
      } catch (err) {
        console.warn('[storage]', err.message);
        return false;
      }
    },

    remove(key) {
      try {
        backend()?.removeItem(prefix + key);
      } catch {
        /* ignore */
      }
    },

    /** Keys (without the prefix) that start with `startsWith`. */
    keys(startsWith = '') {
      const b = backend();
      if (!b) return [];
      const out = [];
      for (let i = 0; i < b.length; i++) {
        const k = b.key(i);
        if (k?.startsWith(prefix + startsWith)) out.push(k.slice(prefix.length));
      }
      return out;
    },

    /** Approximate bytes used by keys starting with `startsWith` (UTF-16). */
    usageBytes(startsWith = '') {
      const b = backend();
      if (!b) return 0;
      let bytes = 0;
      for (const k of this.keys(startsWith)) bytes += (prefix.length + k.length + (b.getItem(prefix + k)?.length ?? 0)) * 2;
      return bytes;
    },
  };
}

/** Minimal Web Storage–compatible object kept in memory (tests). */
export function createMemoryBackend() {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
  };
}

export function createMemoryStorage(backend = createMemoryBackend()) {
  return createStorage(() => backend);
}

export const storage = createStorage(() => globalThis.localStorage);
export const sessionStore = createStorage(() => globalThis.sessionStorage);

/** Keys for browser-level preferences (kept separate from demo data). */
export const PREF_KEYS = Object.freeze({
  THEME: 'pref.theme', // 'light' | 'dark' | 'system'
});
