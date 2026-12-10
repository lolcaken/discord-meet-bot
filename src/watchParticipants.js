import { countInside, participantNames } from "./liveMeetings.js";
import { featureEnabled } from "./config.js";
import { shouldStopWatching, PARTICIPANT_WATCH_MS } from "./participantWatch.js";
import { renderNamedPresence, renderPresence } from "./presence.js";
import { recordCall as recordCallInStore } from "./callStore.js";

/**
 * The live headcount under a posted meeting.
 *
 * The counter is a nicety, but it used to cost 480 Google calls for every
 * posted meeting - 15-second polls for the full two hours, even after the last
 * person left. It now stops once the call has been empty for a few polls.
 *
 * It also used to throw the participant list away and keep only the number.
 * Now it names the people, which is the same data at no extra cost.
 *
 * And the first time it sees the call live, it writes the call down. The
 * end-of-call report is posted by a sweep reading that list, which is what
 * lets the report survive the bot restarting halfway through a call.
 */

const PARTICIPANT_POLL_MS = 15_000;

/**
 * Watches a posted meeting and edits the message with the live headcount.
 *
 * @param message the message to edit
 * @param spaceRef the space to read, as "spaces/abc-defg-hij"
 * @param options.code the meeting code, for the report
 * @param options.uri the meeting link, for the report
 * @param options.scope where to file the call, for the report
 * @param options.intervalMs how often to poll
 * @param options.inspect how to read the space (the Meet API, in production)
 * @param options.record how to file the call (the store, in production)
 * @returns {{ stop: () => void }} a handle for stopping the watcher
 */
export function watchParticipants(
  message,
  spaceRef,
  {
    code = null,
    uri = null,
    scope = null,
    intervalMs = PARTICIPANT_POLL_MS,
    inspect = countInside,
    record = recordCallInStore,
  } = {}
) {
  if (!message || !spaceRef) return { stop: () => {} };

  // The live headcount is a feature that can be switched off in config.json.
  // The link still posts; it just doesn't get a count under it.
  if (!featureEnabled("participantCounter")) return { stop: () => {} };

  // The names are a separate switch, so the counter can go back to being
  // just a number without losing the count entirely. `participantNames`
  // is the newer gate for the parenthesised name list on the posted
  // message; either switch off returns the line to a plain count.
  const names = featureEnabled("liveNames") && featureEnabled("participantNames");

  // The body stays byte-identical to what was posted; the count lives on its
  // own line underneath, so an edit can only ever replace that one line.
  const base = message.content;
  let current = base;
  let recorded = false;

  const update = async () => {
    const result = await inspect({ name: spaceRef });
    // An unreadable space is the one case worth stopping for: the account
    // can't read it, so it will 403 on every poll for the next two hours.
    if (result.kind === "unreadable") throw result.error;

    // The first time the call is live, write it down. Only once - a `last`
    // repost starts a second watcher on the same call, and the report should
    // land on the first message, not the newest one.
    if (!recorded && result.conferenceRecord && scope) {
      recorded = true;
      try {
        await record(scope, {
          conferenceId: result.conferenceRecord,
          code,
          uri,
          channelId: message.channelId ?? null,
          messageId: message.id ?? null,
          startedAt: new Date().toISOString(),
        });
      } catch (err) {
        // Filing the call is a bonus - the counter is the thing that matters.
        console.error(`Couldn't remember the call: ${err?.message ?? err}`);
      }
    }

    // The body stays byte-identical to what was posted — header line,
    // topic and ping included — and the count lives on its own line
    // underneath, so an edit can only ever replace that one line.
    const participants = result.participants ?? [];
    const count = result.count ?? participants.length;
    const presenceLine =
      names && count > 0
        ? renderNamedPresence(
            count,
            Array.isArray(result.names) && result.names.length
              ? result.names
              : participantNames(participants)
          )
        : renderPresence(participants, { names });
    const next = `${base}\n${presenceLine}`;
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
