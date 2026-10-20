import { loadAllCalls, markReported, markAttempt } from "./callStore.js";
import { renderReport } from "./callReport.js";
import { getConferenceRecord, listParticipants } from "./googleMeet.js";
import { logEvent, logFailure } from "./logger.js";

/**
 * The sweep that posts the end-of-call report.
 *
 * It reads the calls on disk, asks Google which ones have ended, and posts a
 * report for each - but only once the call has been over for a few minutes,
 * so someone stepping out for a coffee doesn't get a report about it.
 *
 * The report is posted from here rather than from the watcher, so there is
 * exactly one thing posting it, and so it survives the bot restarting: the
 * call is on disk, and this sweep finds it whichever boot it happens on.
 */

/** How long a call must have been over before it is reported. */
export const REPORT_AFTER_MS = 5 * 60 * 1000;

/** How many times to try posting a report before giving up on that call. */
const MAX_ATTEMPTS = 3;

/**
 * Looks for calls that have ended and reports them.
 *
 * @param options.client the Discord client
 * @param options.now the current time, for the test
 * @param options.getConferenceRecord how to read a call's record
 * @param options.listParticipants how to read who was in a call
 * @returns {{ reported: number, failed: number }}
 */
export async function sweepCalls({
  client,
  now = Date.now(),
  getConferenceRecord: readRecord = getConferenceRecord,
  listParticipants: readParticipants = listParticipants,
} = {}) {
  const calls = await loadAllCalls();
  let reported = 0;
  let failed = 0;

  for (const call of calls) {
    if (!call?.conferenceId) continue;
    if (call.reportedAt) continue; // already done
    if ((call.attempts ?? 0) >= MAX_ATTEMPTS) continue; // gave up on it

    let record;
    try {
      record = await readRecord(call.conferenceId);
    } catch (err) {
      // A space the bot cannot read is not a reason to stop the whole sweep.
      failed++;
      await markAttempt(call.__scope, call.conferenceId);
      console.error(
        `Couldn't read conference ${call.conferenceId}: ${err?.message ?? err}`
      );
      continue;
    }

    // Still going, or the record has no end yet.
    if (!record?.endTime) continue;

    // A call that just ended waits a few minutes, so someone stepping out
    // for a minute doesn't count as the end of the call.
    const endedMs = Date.parse(record.endTime);
    if (Number.isNaN(endedMs) || now - endedMs < REPORT_AFTER_MS) continue;

    let attendees = [];
    try {
      // listParticipants returns the response object - the people are inside
      // it, under `participants` - not the array itself.
      const response = await readParticipants(call.conferenceId, { activeOnly: false });
      attendees = response?.participants ?? [];
    } catch (err) {
      // The call is over and we know it, but we can't say who was in it. The
      // text still says the call ended; the embed is left out rather than
      // showing a lie.
      console.error(
        `Couldn't list participants for ${call.conferenceId}: ${err?.message ?? err}`
      );
    }

    const report = renderReport({
      code: call.code,
      participants: attendees,
      startedAt: record.startTime ?? call.startedAt ?? null,
      endedAt: record.endTime,
    });

    const posted = await postReport(client, call, report);
    if (!posted) {
      failed++;
      await markAttempt(call.__scope, call.conferenceId);
      continue;
    }

    await markReported(call.__scope, call.conferenceId, {
      reportedAt: new Date(now).toISOString(),
      attendees,
    });
    reported++;

    await logEvent("info", "call.ended", {
      guildId: call.__scope?.guildId ?? null,
      channelId: call.channelId ?? null,
      meetingCode: call.code ?? null,
      peopleCount: attendees.length,
      callLengthMs: endedMs - Date.parse(record.startTime ?? call.startedAt ?? endedMs),
      summary: `Reported ${attendees.length} person(s) in ${call.code ?? "a call"}.`,
    });
  }

  return { reported, failed };
}

/**
 * Posts the report as a reply to the original meeting message, so it hangs
 * off the call it is about.
 */
async function postReport(client, call, report) {
  try {
    const channel = await client.channels.fetch(call.channelId);
    if (!channel) return false;

    const payload = { content: report.content, embeds: report.embeds };

    // Reply to the original message when it is still there, so the report
    // sits under the link it describes.
    if (call.messageId && channel.messages?.fetch) {
      const original = await channel.messages.fetch(call.messageId).catch(() => null);
      if (original?.reply) {
        await original.reply(payload);
        return true;
      }
    }

    // The original message is gone, or never existed. The report still goes
    // out, just not threaded.
    await channel.send(payload);
    return true;
  } catch (err) {
    console.error(
      `Couldn't post the call report for ${call.conferenceId}: ${err?.message ?? err}`
    );
    return false;
  }
}
