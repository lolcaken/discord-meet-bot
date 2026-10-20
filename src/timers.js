/**
 * Repeating work that reports its own failures.
 *
 * A bare `setInterval(asyncFn, ...)` whose promise rejects is caught by the
 * process handler, so the bot stays up - but that particular sweep stops
 * running, and the generic log line doesn't say which one. This attaches the
 * label and keeps the interval alive.
 *
 * Deliberately not unref'd: these sweeps are registered after the gateway
 * connects, and holding the event loop open is what keeps the bot running.
 */
export function every(ms, label, fn, { onError } = {}) {
  return setInterval(() => {
    Promise.resolve()
      .then(fn)
      .catch((err) => {
        if (onError) return onError(label, err);
        console.error(`${label} failed:`, err);
      });
  }, ms);
}
