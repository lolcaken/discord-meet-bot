import { allSpaces } from "../spaceRegistry.js";
import { findLiveMeeting } from "../liveMeetings.js";
import { safeReply } from "../reply.js";
import { renderPresence } from "../presence.js";
import { where, scopeOf } from "../context.js";
import { cooldowns, secondsLeft } from "../cooldowns.js";
import { logEvent, logBlocked } from "../logger.js";

/**
 * `who`: who is in the call right now.
 *
 * The live counter on the meeting message already names the people, but that
 * means going to look at the message. This answers in the channel instead.
 *
 * The names come from Google. The Meet API has no email and no Discord name,
 * so what shows is the name on someone's Google account - and anyone who
 * joined without signing in is "Anon".
 *
 * Servers only: a DM has no server to look in, so there is nothing to search.
 */
export async function handleWho(interaction, { inspect } = {}) {
  if (!interaction.guildId) {
    await safeReply(interaction, "`who` needs a server, so it can't be used in a DM.");
    return;
  }

  // The same scan /last does, and the same cost, so the same kind of gate.
  const wait = cooldowns.who.remaining(interaction.channelId);
  if (wait > 0) {
    await logBlocked({
      command: "who",
      guildId: interaction.guildId ?? null,
      channelId: interaction.channelId,
      user: interaction.user?.username,
      gate: "who",
      retryInSeconds: Number(wait.toFixed(1)),
    });
    await safeReply(interaction, `${secondsLeft(wait)} left`);
    return;
  }
  cooldowns.who.mark(interaction.channelId);

  const candidates = await allSpaces(scopeOf(interaction));
  const found = await findLiveMeeting(candidates, inspect ? { inspect } : {});

  if (!found.entry) {
    await safeReply(interaction, "nobody's in a call rn");
    await logEvent("info", "who.empty", {
      ...where(interaction),
      checked: found.checked,
      unreadable: found.unreadable,
      summary: "No live meeting found in this server.",
    });
    return;
  }

  const body =
    `👤 ${renderPresence(found.participants)}\n` +
    `${found.entry.uri ?? `https://meet.google.com/${found.entry.code}`}`;

  await safeReply(interaction, body);
  await logEvent("info", "who.listed", {
    ...where(interaction),
    meetingCode: found.entry.code ?? null,
    peopleCount: found.count,
    checked: found.checked,
    summary: `Listed ${found.count} person(s) in the live call.`,
  });
}
