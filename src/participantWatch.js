/**
 * How long the live headcount keeps polling.
 *
 * The counter is a nicety, but it used to cost 480 Google calls for every
 * posted meeting - 15-second polls for the full two hours, even after the
 * last person left. These are the numbers the watcher decides with.
 */

/** No early stop before this, so a link isn't frozen at zero before anyone joins. */
export const PARTICIPANT_GRACE_MS = 10 * 60 * 1000;

/** Consecutive empty polls, after the grace, that mean the call is over. */
export const PARTICIPANT_IDLE_POLLS = 3;

/** The hard ceiling, unchanged: a call can't be watched for longer than this. */
export const PARTICIPANT_WATCH_MS = 2 * 60 * 60 * 1000;

/**
 * Should the poller give up?
 *
 * Two rules, in order:
 *
 *   1. The hard cap always wins.
 *   2. Before the grace period, never stop on an empty count. A meeting
 *      posted a minute ago legitimately has nobody in it yet; stopping then
 *      would leave the counter stuck at zero for the whole call.
 *   3. After the grace, a few consecutive empty polls mean everyone has left.
 */
export function shouldStopWatching({
  elapsedMs,
  consecutiveZero,
  graceMs = PARTICIPANT_GRACE_MS,
  idlePolls = PARTICIPANT_IDLE_POLLS,
  maxMs = PARTICIPANT_WATCH_MS,
}) {
  if (elapsedMs >= maxMs) return true;
  if (elapsedMs < graceMs) return false;
  return consecutiveZero >= idlePolls;
}
