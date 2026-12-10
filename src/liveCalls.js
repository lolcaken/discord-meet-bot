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
} = {}) {
  const records = await listRecords({ pageSize: limit });
  let checked = 0;
  let unreadable = 0;

  for (const record of Array.isArray(records) ? records.slice(0, limit) : []) {
    const space = spaceNameOf(record);
    if (!space) continue;

    checked++;
    let result;
    try {
      result = await inspect({ name: space });
    } catch {
      // A space the account cannot read is not a reason to stop the scan.
      unreadable++;
      continue;
    }

    if (result?.kind !== "live") continue;

    const call = {
      space,
      conferenceId: record.name ?? null,
      code: result.space?.meetingCode ?? null,
      uri: result.space?.meetingUri ?? null,
      count: result.count,
      participants: result.participants ?? [],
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
