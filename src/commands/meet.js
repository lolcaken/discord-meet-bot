import { takeMeeting } from "../meetingPool.js";
import { rememberSpace } from "../spaceRegistry.js";
import { safeReply } from "../reply.js";
import { meetPost, topicOptionsFor } from "../meetPost.js";
import { watchParticipants } from "../watchParticipants.js";
import { where, scopeOf, isMainGuild } from "../context.js";
import { cooldowns, secondsLeft } from "../cooldowns.js";
import { apiHint } from "../apiHint.js";
import { logBlocked, logMeetCreated, logFailure } from "../logger.js";
import { findSquadRoleId } from "./squad.js";

/**
 * Mints a new space, gated by the quota-protecting "new" cooldown.
 */
export async function takeMeetingWithCooldown(interaction) {
  const wait = cooldowns.new.remaining(interaction.channelId);
  if (wait > 0) {
    await logBlocked({
      command: interaction.commandName,
      guildId: interaction.guildId ?? null,
      channelId: interaction.channelId,
      user: interaction.user?.username,
      gate: "new",
      retryInSeconds: Number(wait.toFixed(1)),
    });
    await safeReply(interaction, `${secondsLeft(wait)} left`);
    return null;
  }
  cooldowns.new.mark(interaction.channelId);
  return takeMeeting();
}

/**
 * /meet: a fresh meeting link, right now.
 */
export async function handleMeet(interaction) {
  await interaction.deferReply(); // Meet API call can take a second or two

  try {
    const space = await takeMeetingWithCooldown(interaction);
    if (!space) return; // cooling down; already replied

    const post = topicOptionsFor(interaction);
    if (post.pingMode === "squad") post.squadRoleId = findSquadRoleId(interaction.guild);
    const message = await interaction.editReply(meetPost(space.meetingUri, post));

    watchParticipants(message, space.name, {
      code: space.meetingCode,
      uri: space.meetingUri,
      scope: scopeOf(interaction),
    });

    await rememberSpace(scopeOf(interaction), {
      name: space.name,
      code: space.meetingCode,
      uri: space.meetingUri,
      channelId: interaction.channelId,
      requestedBy: interaction.user.username,
    });

    await logMeetCreated({
      ...where(interaction),
      command: "/meet",
      topic: post.topic,
      ping: post.ping,
      pingMode: post.pingMode,
      meetingCode: space.meetingCode,
      meetingUri: space.meetingUri,
      isMainGuild: isMainGuild(interaction.guildId ?? null),
    });
  } catch (err) {
    console.error("Failed to create Meet space:", err);
    await logFailure({
      ...where(interaction),
      command: "/meet",
      reason: err.message,
    });
    await safeReply(interaction,
      "? Couldn't create a Meet link. Check the bot's logs — this usually " +
        "means the Google OAuth token expired or the Meet API isn't enabled " +
        "on the Google Cloud project."
    );
  }
  return;
}

/**
 * /rand: the same as /meet, under the name people actually use.
 */
export async function handleRand(interaction) {
  await interaction.deferReply();

  try {
    const space = await takeMeetingWithCooldown(interaction);
    if (!space) return; // cooling down; already replied
    const post = topicOptionsFor(interaction);
    if (post.pingMode === "squad") post.squadRoleId = findSquadRoleId(interaction.guild);
    const message = await interaction.editReply(meetPost(space.meetingUri, post));
    watchParticipants(message, space.name, {
      code: space.meetingCode,
      uri: space.meetingUri,
      scope: scopeOf(interaction),
    });

    await rememberSpace(scopeOf(interaction), {
      name: space.name,
      code: space.meetingCode,
      uri: space.meetingUri,
      channelId: interaction.channelId,
      requestedBy: interaction.user.username,
    });

    await logMeetCreated({
      ...where(interaction),
      command: "/rand",
      topic: post.topic,
      ping: post.ping,
      pingMode: post.pingMode,
      meetingCode: space.meetingCode,
      meetingUri: space.meetingUri,
      isMainGuild: isMainGuild(interaction.guildId ?? null),
    });
  } catch (err) {
    console.error("Failed to create Meet space for /rand:", err);
    await logFailure({
      ...where(interaction),
      command: "/rand",
      reason: err.message,
    });
    await safeReply(interaction, "? Couldn't create a meeting. " + apiHint(err));
  }
  return;
}
