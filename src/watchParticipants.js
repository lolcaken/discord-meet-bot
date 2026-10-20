import { countInside } from "./liveMeetings.js";
import { featureEnabled } from "./config.js";
import { shouldStopWatching, PARTICIPANT_WATCH_MS } from "./participantWatch.js";

/**
 * The live headcount under a posted meeting.
 *
 * The counter is a nicety, but it used to cost 480 Google calls for every
 * posted meeting - 15-second polls for the full two hours, even after the last
 * person left. It now stops once the call has been empty for a few polls.
 */
const COUNTER_EMOJI = "\u{1F464}"; // ??
const PARTICIPANT_POLL_MS = 15_000;

export async function watchParticipants(message, spaceRef) {
  if (!message || !spaceRef) return;

  // The live headcount is a feature that can be switched off in config.json.
  // The link still posts; it just doesn't get a count under it.
  if (!featureEnabled("participantCounter")) return;

  // The body stays byte-identical to what was posted; the count lives on its
  // own line underneath, so an edit can only ever replace that one line.
  const base = message.content;
  let current = base;

  const update = async () => {
    const result = await countInside({ name: spaceRef });
    // An unreadable space is the one case worth stopping for: the account
    // can't read it, so it will 403 on every poll for the next two hours.
    if (result.kind === "unreadable") throw result.error;

    const count = result.kind === "live" ? result.count : 0;
    const next = `${base}\n${COUNTER_EMOJI} ${count}`;
    if (next !== current) {
      current = next;
      // parse: [] stops the edit re-pinging @everyone on every poll.
      await message.edit({ content: next, allowedMentions: { parse: [] } });
    }
    return count;
  };

  const startedAt = Date.now();
  let consecutiveZero = 0;

  const timer = setInterval(async () => {
    if (Date.now() - startedAt > PARTICIPANT_WATCH_MS) {
      clearInterval(timer);
      return;
    }
    try {
      const count = await update();
      consecutiveZero = count === 0 ? consecutiveZero + 1 : 0;
      if (shouldStopWatching({ elapsedMs: Date.now() - startedAt, consecutiveZero })) {
        clearInterval(timer);
      }
    } catch (err) {
      // A space this account can't read (wrong Google account) 403s forever,
      // so stop rather than poll for two hours. One line, not a JSON dump.
      clearInterval(timer);
      const status = /\((\d+)\)/.exec(err.message)?.[1] ?? "?";
      console.error(`Participant count stopped for ${spaceRef} (HTTP ${status})`);
    }
  }, PARTICIPANT_POLL_MS);

  // Show the line straight away instead of leaving it absent for 15s.
  update().catch(() => {});
}
