// What the two places a service is asked have in common: lib/usage.js, for the
// plan's figures, and lib/cloud.js, for the sessions in the cloud. Each keeps
// its own books and sets its own waits. How a sign-in is told from the next,
// and how a service's own word on waiting is read, are the same for both, and
// are written once so that they stay the same.

const crypto = require('crypto');

const RETRY_AFTER_MAX_MS = 24 * 60 * 60 * 1000; // the longest wait a service is taken at its word for

// Enough of a hash to tell one sign-in from the next, and nothing to recover one from.
function tagOf(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex').slice(0, 12);
}

// Retry-After is a number of seconds or an HTTP date.
function retryAfterMs(value, now) {
  if (!value) return 0;
  const secs = Number(value);
  const ms = Number.isFinite(secs) ? secs * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, RETRY_AFTER_MAX_MS) : 0;
}

module.exports = { RETRY_AFTER_MAX_MS, tagOf, retryAfterMs };
