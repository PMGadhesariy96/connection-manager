// Error types thrown by the data-service and auth layers. Pages catch these
// and show friendly messages; `fieldErrors` maps form field names to text.

export class ValidationError extends Error {
  constructor(fieldErrors, message = 'Please correct the highlighted fields.') {
    super(message);
    this.name = 'ValidationError';
    this.fieldErrors = fieldErrors;
  }
}

export class NotFoundError extends Error {
  constructor(what = 'Record') {
    super(`${what} was not found. It may have been deleted in another tab.`);
    this.name = 'NotFoundError';
  }
}

/** The record changed somewhere else (another tab or action) after it was read. Nothing was saved. */
export class ConflictError extends Error {
  constructor(message = 'This record was changed somewhere else. Reload it and try again.') {
    super(message);
    this.name = 'ConflictError';
    this.code = 'conflict';
  }
}

export class AuthError extends Error {
  constructor(message, { code = 'auth_error', fieldErrors = null } = {}) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
    this.fieldErrors = fieldErrors;
  }
}

export class ImportError extends Error {
  constructor(message, errors = []) {
    super(message);
    this.name = 'ImportError';
    this.errors = errors;
  }
}

/**
 * The data could not be loaded or saved because the server could not be
 * reached (offline, timeout). Nothing was changed; trying again is safe.
 * (Demo Mode keeps data in this browser and never throws it.)
 */
export class NetworkError extends Error {
  constructor(message = 'Could not reach the server. Check your connection and try again.', { cause } = {}) {
    super(message);
    this.name = 'NetworkError';
    this.code = 'network';
    if (cause) this.cause = cause;
  }
}

/** The sign-in has expired (e.g. HTTP 401). The data service sends the user to the sign-in page. */
export class SessionExpiredError extends Error {
  constructor(message = 'Your session has expired. Please sign in again.') {
    super(message);
    this.name = 'SessionExpiredError';
    this.code = 'session_expired';
  }
}

/** Maps low-level failures (fetch TypeError, HTTP 401) to the error types above. */
export function normalizeError(err) {
  if (!err || err instanceof NetworkError || err instanceof SessionExpiredError) return err;
  if (err.status === 401 || err.code === 'session_expired' || err.code === 'PGRST301') return new SessionExpiredError();
  if ((err.name === 'TypeError' && /fetch|network|load failed/i.test(err.message)) || err.code === 'network') return new NetworkError(undefined, { cause: err });
  return err;
}
