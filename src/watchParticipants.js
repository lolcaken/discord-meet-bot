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
 *
 * One poller per space: reposting a standing room (or `last` reposting a
 * live call) attaches the new message to the watcher already running for
 * that space instead of spawning a duplicate 15-second poller per post.
 * A single transient failure (a 429, a reset socket) never stops a watcher;
 * only a permanently unreadable space (403/404) or three failed polls in a
 * row do.
 */

const PARTICIPANT_POLL_MS = 15_000;

/** How many consecutive failed polls end a watcher. */
export const MAX_CONSECUTIVE_FAILURES = 3;

/** Live watchers by space ref: one poller each, however many posts watch it. */
const activeWatchers = new Map();

/** How many spaces are being watched right now (diagnostics and tests). */
export function activeWatchCount() {
  return activeWatchers.size;
}

/** True when the end-of-call sweep has already marked this message ended. */
function messageEnded(message) {
  const lines = String(message?.content ?? "").split("\n");
  return (lines[lines.length - 1] ?? "").startsWith("Call ended (");
}

function stopWatcher(state) {
  if (state.stopped) return;
  state.stopped = true;
  clearInterval(state.timer);
  if (activeWatchers.get(state.spaceRef) === state) activeWatchers.delete(state.spaceRef);
}

function detachMessage(state, entry) {
  state.messages.delete(entry);
  if (!state.messages.size) stopWatcher(state);
}

/**
 * Watches a posted meeting and edits the message with the live headcount.
 *
 * Repeat calls for a space already being watched attach their message to
 * the running watcher (and that handle's `stop()` only detaches its own
 * message), so a room can be reposted without multiplying pollers.
 *
 * @param message the message to edit
 * @param spaceRef the space to read, as "spaces/abc-defg-hij"
 * @param options.code the meeting code, for the report
 * @param options.uri the meeting link, for the report
 * @param options.scope where to file the call, for the report
 * @param options.intervalMs how often to poll
 * @param options.inspect how to read the space (the Meet API, in production)
 * @param options.record how to file the call (the store, in production)
 * @returns {{ stop: () => void }} a handle for stopping/detaching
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
    privateMeet = false,
  } = {}
) {
  if (!message || !spaceRef) return { stop: () => {} };

  // The live headcount is a feature that can be switched off in config.json.
  // The link still posts; it just doesn't get a count under it.
  if (!featureEnabled("participantCounter")) return { stop: () => {} };

  const existing = activeWatchers.get(spaceRef);
  if (existing && !existing.stopped) {
    const entry = { message, base: message.content, current: message.content };
    existing.messages.add(entry);
    // Show the line on the new post straight away, like a fresh watcher.
    existing.update().catch(() => {});
    return {
      stop() {
        detachMessage(existing, entry);
      },
    };
  }

  // The names gate for the parenthesised name list on the posted message.
  const names = featureEnabled("participantNames");

  const state = {
    spaceRef,
    inspect,
    record,
    code,
    uri,
    scope,
    privateMeet,
    names,
    messages: new Set(),
    startedAt: Date.now(),
    consecutiveZero: 0,
    failures: 0,
    busy: false,
    recorded: false,
    stopped: false,
    timer: null,
    update: null,
  };
  const entry = { message, base: message.content, current: message.content };
  state.messages.add(entry);
  activeWatchers.set(spaceRef, state);

  const failPoll = (err) => {
    state.failures++;
    const status = /\((\d+)\)/.exec(err?.message ?? "")?.[1] ?? "?";
    const permanent = status === "403" || status === "404";
    if (permanent || state.failures >= MAX_CONSECUTIVE_FAILURES) {
      console.error(`Participant count stopped for ${spaceRef} (HTTP ${status})`);
      stopWatcher(state);
    }
    // Otherwise: a transient blip. Skip this poll's edit and try again on
    // the next tick — the counter must not freeze over one 429.
  };

  const runUpdate = async () => {
    let result;
    try {
      result = await state.inspect({ name: spaceRef });
    } catch (err) {
      failPoll(err);
      return null;
    }
    // An unreadable space is a failed poll like any other: fatal only when
    // it is the permanent 403/404 kind (see failPoll).
    if (result?.kind === "unreadable") {
      failPoll(result.error);
      return null;
    }
    state.failures = 0;

    // The first time the call is live, write it down. Only once, however
    // many messages are attached: a `last` repost must not move the report
    // off the first message that posted the call.
    if (!state.recorded && result.conferenceRecord && scope) {
      state.recorded = true;
      try {
        await record(scope, {
          conferenceId: result.conferenceRecord,
          code,
          uri,
          ...(state.privateMeet ? { private: true } : {}),
          channelId: message.channelId ?? null,
          messageId: message.id ?? null,
          startedAt: new Date().toISOString(),
        });
      } catch (err) {
        // Filing the call is a bonus - the counter is the thing that matters.
        console.error(`Couldn't remember the call: ${err?.message ?? err}`);
      }
    }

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

    for (const attached of [...state.messages]) {
      // The body stays byte-identical to what was posted — header line,
      // topic and ping included — and the count lives on its own line
      // underneath, so an edit can only ever replace that one line.
      if (messageEnded(attached.message)) {
        state.messages.delete(attached);
        continue;
      }
      const next = `${attached.base}\n${presenceLine}`;
      if (next === attached.current) continue;
      attached.current = next;
      try {
        // parse: [] stops the edit re-pinging @everyone on every poll.
        await attached.message.edit({ content: next, allowedMentions: { parse: [] } });
      } catch {
        // Message deleted or unreachable: drop just this attachment.
        state.messages.delete(attached);
      }
    }
    if (!state.messages.size && !state.stopped) stopWatcher(state);
    return result;
  };

  // One poll at a time per space: a hung Meet call used to let interval
  // ticks pile up overlapping updates (and edits) behind it. A tick that
  // finds a poll already running simply skips.
  state.update = async () => {
    if (state.busy || state.stopped) return null;
    state.busy = true;
    try {
      return await runUpdate();
    } finally {
      state.busy = false;
    }
  };

  state.timer = setInterval(async () => {
    if (state.stopped) return;
    if (Date.now() - state.startedAt > PARTICIPANT_WATCH_MS) {
      stopWatcher(state);
      return;
    }
    try {
      const result = await state.update();
      if (!result || state.stopped) return;
      state.consecutiveZero = result.count === 0 ? state.consecutiveZero + 1 : 0;
      if (
        shouldStopWatching({
          elapsedMs: Date.now() - state.startedAt,
          consecutiveZero: state.consecutiveZero,
        })
      ) {
        stopWatcher(state);
      }
    } catch (err) {
      failPoll(err);
    }
  }, intervalMs);

  // Show the line straight away instead of leaving it absent for 15s.
  state.update().catch(() => {});

  return {
    stop() {
      detachMessage(state, entry);
    },
  };
}
