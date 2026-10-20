import { getSpace, listParticipants } from "./googleMeet.js";

/**
 * How many recorded spaces to check when hunting for a live meeting.
 *
 * A server keeps up to 50, and checking one costs two Google calls. The list
 * is newest-first, so the meeting people are actually in is nearly always in
 * the first few; the bound limits work without pretending to be exhaustive.
 */
export const CHECK_PER_GUILD = 8;

/**
 * How many people are in this space right now.
 *
 * Three outcomes, because the callers need to tell them apart:
 *
 *   live       - someone is in it, and `count` says how many
 *   empty      - readable, but nobody is in the call
 *   unreadable - Google refused or the space is gone (wrong account, ended,
 *                deleted); `error` carries why
 *
 * The distinction matters for the live counter: an unreadable space 403s
 * forever and should stop the poll, while an empty one is normal and should
 * not.
 *
 * The participants and the conference id come back too, because the caller
 * wants to name the people and remember which call this was. `conferenceRecord`
 * is null when the space has no live conference at all, and set when one is
 * running - which is how a caller tells "everyone left" from "the call is
 * over".
 *
 * @param {{name: string}} entry a spaces.json entry, or `{ name: "spaces/..." }`
 */
export async function countInside(
  entry,
  { getSpace: readSpace = getSpace, listParticipants: list = listParticipants } = {}
) {
  let space;
  try {
    space = await readSpace(entry.name);
  } catch (error) {
    return { kind: "unreadable", error };
  }

  const conferenceRecord = space?.activeConference?.conferenceRecord ?? null;
  if (!conferenceRecord) {
    return { kind: "empty", count: 0, participants: [], conferenceRecord: null, space: space ?? null };
  }

  try {
    const { participants = [] } = await list(conferenceRecord, { activeOnly: true });
    return {
      kind: participants.length ? "live" : "empty",
      count: participants.length,
      participants,
      conferenceRecord,
      space: space ?? null,
    };
  } catch (error) {
    return { kind: "unreadable", error };
  }
}

/**
 * The first entry, newest first, that has people in it.
 *
 * Returns `{ entry, count, checked, unreadable }`, with `entry` null when
 * nobody is anywhere. `checked` and `unreadable` are for the log line: they
 * say how much was looked at, so "nobody active" is distinguishable from
 * "nothing could be read".
 */
export async function findLiveMeeting(
  entries,
  { inspect = countInside, limit = CHECK_PER_GUILD } = {}
) {
  let checked = 0;
  let unreadable = 0;

  for (const entry of entries.slice(0, limit)) {
    checked++;
    const result = await inspect(entry);

    if (result.kind === "unreadable") {
      unreadable++;
      continue;
    }
    if (result.kind === "live") {
      return {
        entry,
        count: result.count,
        participants: result.participants ?? [],
        conferenceRecord: result.conferenceRecord ?? null,
        checked,
        unreadable,
      };
    }
  }

  return { entry: null, count: 0, participants: [], conferenceRecord: null, checked, unreadable };
}
