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
 * but only calls owned by this server are accepted. A live call in another
 * server is `globallast`'s business, not this channel's, so `last` must never
 * post one. The server's meeting codes are what identify its spaces, and those
 * live in its own data folder.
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
  const mine = new Set(
    (await serverCodesFor(scope)).map((code) => String(code).toLowerCase())
  );

  const scan = await findLiveCalls({
    listRecords,
    inspect,
    // Only this server's calls. A standing room or a link handed out here is
    // the whole list of what "this server's meeting" means, and a call in
    // another server must not be named or posted here at all.
    accept: (candidate) =>
      Boolean(candidate.code) && mine.has(String(candidate.code).toLowerCase()),
  });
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

  const link = call.uri ?? `https://meet.google.com/${call.code}`;

  // The same post every other path uses, plus the one quiet line that marks
  // this as a repost, then the shared live counter so the headcount ticks
  // instead of freezing at whatever it was when found. The scan above already
  // guaranteed this call belongs to this server, so there is no cross-server
  // prefix to add.
  const message = await safeReply(interaction, meetPost(link, LATEST_LABEL));
  watchParticipants(message, call.space, {
    code: call.code ?? null,
    uri: call.uri ?? null,
    scope,
  });

  await logEvent("info", "last.posted", {
    ...where(interaction),
    meetingCode: call.code ?? null,
    peopleCount: call.count,
    ownCodes: mine.size,
    checked: scan.checked,
    unreadable: scan.unreadable,
  });
}
