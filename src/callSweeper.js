import { loadAllCalls, markReported, markAttempt } from "./callStore.js";
import { renderReport, humanDuration } from "./callReport.js";
import { COUNTER_EMOJI } from "./presence.js";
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

    // Private calls started in a server never get a public recap: the
    // report would land in a server channel naming a call only certain
    // people were sent. Mark it handled so the sweep moves on; private
    // calls filed under a DM scope still recap in that DM.
    if (call.private === true && call.__scope?.guildId) {
      await markReported(call.__scope, call.conferenceId, {
        reportedAt: new Date(now).toISOString(),
        attendees,
      });
      reported++;
      await logEvent("info", "call.ended_private_skipped", {
        guildId: call.__scope.guildId,
        channelId: call.channelId ?? null,
        meetingCode: call.code ?? null,
        peopleCount: attendees.length,
        summary: `Private call ${call.code ?? ""} ended; recap kept out of the server channel.`,
      });
      continue;
    }

    const report = renderReport({
      code: call.code,
      participants: attendees,
      startedAt: record.startTime ?? call.startedAt ?? null,
      endedAt: record.endTime,
    });

    const startedMs = Date.parse(record.startTime ?? call.startedAt ?? endedMs);
    const callLengthMs = Number.isNaN(startedMs) ? 0 : Math.max(0, endedMs - startedMs);
    const posted = await postReport(client, call, report, callLengthMs);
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
      callLengthMs,
      summary: `Reported ${attendees.length} person(s) in ${call.code ?? "a call"}.`,
    });
  }

  return { reported, failed };
}

/**
 * Rewrites the original post's presence line to `Call ended (<duration>)`,
 * so scrolling back to the link does not show a stale live headcount.
 * Best-effort only: a missing message, no presence line, or a failed edit
 * changes nothing about the report itself. The watcher also stops editing
 * a message whose last line reads this way (see watchParticipants).
 */
async function markEndedOnOriginal(original, durationMs) {
  try {
    const content = original?.content;
    if (typeof content !== "string" || !content || typeof original.edit !== "function") return;
    const lines = content.split("\n");
    if (!(lines[lines.length - 1] ?? "").startsWith(COUNTER_EMOJI)) return;
    lines[lines.length - 1] = `Call ended (${humanDuration(durationMs)})`;
    await original.edit({ content: lines.join("\n"), allowedMentions: { parse: [] } });
  } catch (err) {
    console.error(`Couldn't mark the original post ended for ${original?.id ?? "?"}:`, err?.message ?? err);
  }
}

/**
 * Posts the report as a reply to the original meeting message, so it hangs
 * off the call it is about, and marks that message's presence line ended.
 */
async function postReport(client, call, report, durationMs = 0) {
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
        await markEndedOnOriginal(original, durationMs);
        return true;
      }
      if (original) await markEndedOnOriginal(original, durationMs);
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
