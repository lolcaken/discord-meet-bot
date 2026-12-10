import { listConferenceRecords } from "./googleMeet.js";
import { countInside } from "./liveMeetings.js";

/**
 * The call that has people in it, according to the Meet API.
 *
 * The bot used to answer this from its own memory - the list of links it had
 * handed out. That is a cache of its own behaviour rather than a fact about
 * the world: it is per-server, it lives on disk, and a redeploy that wipes
 * the data folder erases it while the call is still live.
 *
 * The Meet API keeps a record of every call on the account, and that record
 * depends on nothing the bot has to remember. So this asks the API.
 */

/** How many recent calls to look at before giving up. */
export const DEFAULT_SCAN_LIMIT = 8;

/** Spaces inspected at once. Four keeps the scan snappy without bursting Google's limits. */
export const SCAN_CONCURRENCY = 4;

/**
 * The space a conference record refers to.
 *
 * The API hands back the space's resource name - a string like
 * "spaces/e8-pccwsxMgB" - but an object with a `name` is accepted too, so
 * both shapes work.
 */
function spaceNameOf(record) {
  const space = record?.space;
  if (typeof space === "string") return space;
  if (space && typeof space === "object" && typeof space.name === "string") return space.name;
  return null;
}

/**
 * Finds the newest call that has people in it right now.
 *
 * @param options.listRecords how to list the account's calls
 * @param options.inspect how to read a space (the Meet API, in production)
 * @param options.limit how many recent calls to consider
 * @param options.accept optional predicate for a live candidate; return false
 *   to keep scanning, which is how a caller restricts the scan to its own
 *   server's calls
 * @returns {{ call: object|null, checked: number, unreadable: number }} the
 *   live call, or null - plus how many were looked at and how many could not
 *   be read, so the caller can tell "nobody's in a call" apart from "I
 *   couldn't check"
 */
export async function findLiveCalls({
  listRecords = listConferenceRecords,
  inspect = countInside,
  limit = DEFAULT_SCAN_LIMIT,
  accept = () => true,
  concurrency = SCAN_CONCURRENCY,
} = {}) {
  const records = await listRecords({ pageSize: limit });

  // Already-ended records can never be live, so they never cost an inspect
  // call. Records with no readable space name are skipped the same way.
  const candidates = [];
  for (const record of Array.isArray(records) ? records.slice(0, limit) : []) {
    const space = spaceNameOf(record);
    if (!space || record?.endTime) continue;
    candidates.push({ record, space });
  }

  // Inspect concurrently (bounded), keeping each result in its original
  // newest-first slot: the winner below is still the newest live call,
  // however fast the slower spaces answer. `checked` is every candidate
  // looked at; `unreadable` counts throws *and* `{kind:"unreadable"}`
  // results, which is what the real inspect returns instead of throwing.
  const results = new Array(candidates.length);
  let unreadable = 0;
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, candidates.length || 1)) }, async () => {
    while (next < candidates.length) {
      const i = next++;
      try {
        results[i] = await inspect({ name: candidates[i].space });
      } catch {
        results[i] = null;
      }
      if (results[i] == null || results[i]?.kind === "unreadable") unreadable++;
    }
  });
  await Promise.all(workers);

  const checked = candidates.length;
  for (let i = 0; i < candidates.length; i++) {
    const result = results[i];
    if (result?.kind !== "live") continue;

    const { record, space } = candidates[i];
    const call = {
      space,
      conferenceId: record.name ?? null,
      code: result.space?.meetingCode ?? null,
      uri: result.space?.meetingUri ?? null,
      count: result.count,
      participants: result.participants ?? [],
      names: result.names ?? [],
      startedAt: record.startTime ?? null,
    };

    // The caller decides whether this is a call it should show. Returning
    // false keeps the scan going rather than stopping at a call the caller
    // doesn't want - which is how `last` stays inside its own server.
    if (!accept(call)) continue;

    return { call, checked, unreadable };
  }

  return { call: null, checked, unreadable };
}
