import { safeReply } from "../reply.js";
import { meetPost, LATEST_LABEL } from "../meetPost.js";
import { watchParticipants } from "../watchParticipants.js";
import { where, scopeOf } from "../context.js";
import { cooldowns, secondsLeft } from "../cooldowns.js";
import { findLiveCalls } from "../liveCalls.js";
import { serverCodesFor } from "../serverCodes.js";
import { logEvent, logBlocked } from "../logger.js";

/**
 * `last`: re-post the call that has people in it.
 *
 * It used to look for the meeting in the bot's own list of the links it had
 * handed out. That list is per-server and lives on disk, so a redeploy that
 * wiped the data folder left the bot saying "No people active rn lol" while
 * the call was still live and full.
 *
 * The answer now comes from the Meet API's own record of the account's calls,
 * which depends on nothing the bot has to remember.
 */
export async function handleLast(interaction, { listRecords, inspect } = {}) {
  // Typed-only and server-only: a DM has no server to search, so nothing to do.
  if (!interaction.guildId) return;

  // Its own gate. `meet` and `last` guard different things - one mints a
  // space, the other reads the ones already out there - so a recent `meet`
  // must not stop someone finding the link they lost.
  const wait = cooldowns.last.remaining(interaction.channelId);
  if (wait > 0) {
    await logBlocked({
      command: "last",
      guildId: interaction.guildId,
      channelId: interaction.channelId,
      user: interaction.user?.username,
      gate: "last",
      retryInSeconds: Number(wait.toFixed(1)),
    });
    await safeReply(interaction, `${secondsLeft(wait)} left`);
    return;
  }
  cooldowns.last.mark(interaction.channelId);

  const scope = scopeOf(interaction);
  const mine = await serverCodesFor(scope);

  const scan = await findLiveCalls({ listRecords, inspect });
  const call = scan.call;

  if (!call) {
    // Nothing live. But if every space came back unreadable, that is not the
    // same as an empty call - and saying "no people active" would be a lie the
    // user cannot act on.
    if (scan.checked > 0 && scan.unreadable === scan.checked) {
      await safeReply(interaction, "couldn't read the meetings rn - google might be rate limiting me");
      await logEvent("warn", "last.unreadable", {
        ...where(interaction),
        checked: scan.checked,
        summary: "Could not read any of the account's spaces.",
      });
      return;
    }

    await safeReply(interaction, "No people active rn lol");
    await logEvent("info", "last.empty", {
      ...where(interaction),
      checked: scan.checked,
      unreadable: scan.unreadable,
      summary: `Checked ${scan.checked} recent call(s), nobody is in one.`,
    });
    return;
  }

  // Is this call one of this server's? The codes are how a space is
  // recognised, because the canonical space name cannot be derived from a
  // meeting code.
  const elsewhere = call.code ? !mine.includes(call.code) : true;
  const link = call.uri ?? `https://meet.google.com/${call.code}`;

  // The same post every other path uses, plus the one quiet line that marks
  // this as a repost, then the shared live counter so the headcount ticks
  // instead of freezing at whatever it was when found.
  const payload = meetPost(link, LATEST_LABEL);
  const content = elsewhere
    ? `a call is live in another server:\n${payload.content}`
    : payload.content;

  const message = await safeReply(interaction, { ...payload, content });
  watchParticipants(message, call.space, {
    code: call.code ?? null,
    uri: call.uri ?? null,
    scope,
  });

  await logEvent("info", "last.posted", {
    ...where(interaction),
    meetingCode: call.code ?? null,
    peopleCount: call.count,
    elsewhere,
    checked: scan.checked,
    unreadable: scan.unreadable,
  });
}
