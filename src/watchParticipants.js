import { countInside } from "./liveMeetings.js";
import { featureEnabled } from "./config.js";
import { shouldStopWatching, PARTICIPANT_WATCH_MS } from "./participantWatch.js";
import { renderPresence } from "./presence.js";

/**
 * The live headcount under a posted meeting.
 *
 * The counter is a nicety, but it used to cost 480 Google calls for every
 * posted meeting - 15-second polls for the full two hours, even after the last
 * person left. It now stops once the call has been empty for a few polls.
 *
 * It also used to throw the participant list away and keep only the number.
 * Now it names the people, which is the same data at no extra cost.
 */

const PARTICIPANT_POLL_MS = 15_000;

/**
 * Watches a posted meeting and edits the message with the live headcount.
 *
 * @param message the message to edit
 * @param spaceRef the space to read, as "spaces/abc-defg-hij"
 * @param options.intervalMs how often to poll
 * @param options.inspect how to read the space (the Meet API, in production)
 * @returns {{ stop: () => void }} a handle for stopping the watcher
 */
export function watchParticipants(
  message,
  spaceRef,
  { intervalMs = PARTICIPANT_POLL_MS, inspect = countInside } = {}
) {
  if (!message || !spaceRef) return { stop: () => {} };

  // The live headcount is a feature that can be switched off in config.json.
  // The link still posts; it just doesn't get a count under it.
  if (!featureEnabled("participantCounter")) return { stop: () => {} };

  // The names are a separate switch, so the counter can go back to being
  // just a number without losing the count entirely.
  const names = featureEnabled("liveNames");

  // The body stays byte-identical to what was posted; the count lives on its
  // own line underneath, so an edit can only ever replace that one line.
  const base = message.content;
  let current = base;

  const update = async () => {
    const result = await inspect({ name: spaceRef });
    // An unreadable space is the one case worth stopping for: the account
    // can't read it, so it will 403 on every poll for the next two hours.
    if (result.kind === "unreadable") throw result.error;

    const next = `${base}\n${renderPresence(result.participants ?? [], { names })}`;
    if (next !== current) {
      current = next;
      // parse: [] stops the edit re-pinging @everyone on every poll.
      await message.edit({ content: next, allowedMentions: { parse: [] } });
    }
    return result;
  };

  const startedAt = Date.now();
  let consecutiveZero = 0;
  let stopped = false;

  const timer = setInterval(async () => {
    if (stopped) return;
    if (Date.now() - startedAt > PARTICIPANT_WATCH_MS) {
      stopped = true;
      clearInterval(timer);
      return;
    }
    try {
      const result = await update();
      consecutiveZero = result.count === 0 ? consecutiveZero + 1 : 0;
      if (shouldStopWatching({ elapsedMs: Date.now() - startedAt, consecutiveZero })) {
        stopped = true;
        clearInterval(timer);
      }
    } catch (err) {
      // A space this account can't read (wrong Google account) 403s forever,
      // so stop rather than poll for two hours. One line, not a JSON dump.
      stopped = true;
      clearInterval(timer);
      const status = /\((\d+)\)/.exec(err.message)?.[1] ?? "?";
      console.error(`Participant count stopped for ${spaceRef} (HTTP ${status})`);
    }
  }, intervalMs);

  // Show the line straight away instead of leaving it absent for 15s.
  update().catch(() => {});

  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}
