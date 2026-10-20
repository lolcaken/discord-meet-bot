import { allSpaces } from "../spaceRegistry.js";
import { findLiveMeeting } from "../liveMeetings.js";
import { safeReply } from "../reply.js";
import { meetPost, LATEST_LABEL } from "../meetPost.js";
import { watchParticipants } from "../watchParticipants.js";
import { where, scopeOf } from "../context.js";
import { cooldowns, secondsLeft } from "../cooldowns.js";
import { logEvent, logBlocked } from "../logger.js";

export async function handleLast(interaction) {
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
  const candidates = await allSpaces(scope);
  const { entry, count, checked, unreadable } = await findLiveMeeting(candidates);

  if (entry) {
    // The same post every other path uses, plus the one quiet line that marks
    // this as a repost, then the shared live counter so the headcount ticks
    // instead of freezing at whatever it was when found.
    const message = await safeReply(
      interaction,
      meetPost(entry.uri ?? `https://meet.google.com/${entry.code}`, LATEST_LABEL)
    );
    watchParticipants(message, entry.name, {
      code: entry.code ?? null,
      uri: entry.uri ?? null,
      scope: scopeOf(interaction),
    });

    await logEvent("info", "last.posted", {
      ...where(interaction),
      meetingCode: entry.code ?? null,
      peopleCount: count,
      checked,
      unreadable,
    });
    return;
  }

  await safeReply(interaction, "No people active rn lol");
  await logEvent("info", "last.empty", {
    ...where(interaction),
    checked,
    unreadable,
    summary: `Checked ${checked} recorded space(s), nobody is in one.`,
  });
}
