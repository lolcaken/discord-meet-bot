import { takeMeeting } from "../meetingPool.js";
import { rememberSpace } from "../spaceRegistry.js";
import { getSpace } from "../googleMeet.js";
import { safeReply } from "../reply.js";
import { meetPost, topicOptionsFor } from "../meetPost.js";
import { watchParticipants } from "../watchParticipants.js";
import { where, scopeOf, isMainGuild } from "../context.js";
import { cooldowns, secondsLeft } from "../cooldowns.js";
import { featureEnabled } from "../config.js";
import { resolveGuildRoom } from "../guildRooms.js";
import { PRELOADED_MEETS } from "../preloadedMeets.js";
import { logBlocked, logMeetCreated, logRoomPosted, logFailure } from "../logger.js";
import { roomSlotForAlias } from "../roomNames.js";
import { findSquadRoleId } from "./squad.js";

/**
 * The standing-room code for a slot, per server.
 *
 * `data/guilds/<guildId>/rooms.json` decides, so you can change a link by
 * editing that file - the next `meet` picks it up with no restart. The main
 * guild's file is seeded from PRELOADED_MEETS on boot, so it starts out with
 * those four codes and keeps anything you change afterwards. Other servers
 * have no seed, so their slots are minted on first use. A DM has no server
 * and therefore no rooms; it gets a pooled link instead.
 */
export async function roomCodeFor(guildId, slot) {
  if (!guildId) return null; // DMs have no rooms; they use /meet and /rand
  // Standing rooms are a feature that can be switched off. With them off, a
  // typed `meet` in a server has no room to post, so the caller falls back to
  // a pooled link.
  if (!featureEnabled("standingRooms")) return null;
  const seed = isMainGuild(guildId) ? PRELOADED_MEETS[slot] : undefined;
  return resolveGuildRoom(guildId, slot, { seed });
}

/**
 * A typed standing room: `meet`, `cd`, `meet2`...`meet9`.
 *
 * `slotKey` is the room number, "1" for plain `meet`.
 */
export async function handleTypedRoom(interaction, slotKey) {
  const name = interaction.commandName ?? "";
  // The hangout topic / quiet tail the parser lifted off the typed words.
  const post = topicOptionsFor(interaction);
  if (post.pingMode === "squad") post.squadRoleId = findSquadRoleId(interaction.guild);

  // A topic whose first word is a room alias (`meet gaming`) routes to that
  // named standing room instead of the typed slot. The topic still shows
  // in the header; only the room changes.
  let effectiveSlot = slotKey;
  if (interaction.guildId && post.topic) {
    const word = post.topic.split(/\s+/)[0];
    const aliasSlot = await roomSlotForAlias(interaction.guildId, word).catch(() => null);
    if (aliasSlot) effectiveSlot = aliasSlot;
  }


    // Anti-spam gate runs BEFORE any room is minted, so a burst of spam
    // can never burn Google's create quota. Separate from the "new" gate on
    // purpose: reposting a room burns no quota, so it shouldn't lock you
    // out of /meet.
    const wait = cooldowns.preloaded.remaining(interaction.channelId);
    if (wait > 0) {
      await logBlocked({
        command: name,
        slot: effectiveSlot,
        guildId: interaction.guildId ?? null,
        channelId: interaction.channelId,
        user: interaction.user?.username,
        gate: "preloaded",
        retryInSeconds: Number(wait.toFixed(1)),
      });
      await safeReply(interaction, `${secondsLeft(wait)} left`);
      return;
    }
    cooldowns.preloaded.mark(interaction.channelId);

    let code = null;
    try {
      code = await roomCodeFor(interaction.guildId ?? null, effectiveSlot);
    } catch (err) {
      // Google refused or rate limited the mint. Rather than leaving
      // everyone in the channel without a link, fall back to a pooled one.
      const fallback = await takeMeeting();
      code = fallback.meetingCode;
      await logFailure({
        command: name,
        slot: effectiveSlot,
        guildId: interaction.guildId ?? null,
        user: interaction.user?.username,
        reason: err.message,
        fellBackTo: code,
        summary: `Couldn't mint room ${effectiveSlot} for server ${interaction.guildId}, posted a pooled link instead.`,
      });
    }

    if (!code) {
      // A DM has no server, so there are no standing rooms to hand out.
      // Give a fresh pooled link instead of quietly doing nothing, which
      // matches what /meet would have done in the same place.
      const fresh = await takeMeeting();
      const message = await safeReply(interaction, meetPost(fresh.meetingUri, post));
      watchParticipants(message, fresh.name, {
        code: fresh.meetingCode,
        uri: fresh.meetingUri,
        scope: scopeOf(interaction),
      });

      await rememberSpace(scopeOf(interaction), {
        name: fresh.name,
        code: fresh.meetingCode,
        uri: fresh.meetingUri,
        channelId: interaction.channelId,
        requestedBy: interaction.user?.username,
      });
      await logMeetCreated({
        ...where(interaction),
        command: `/${name}`,
        topic: post.topic,
        ping: post.ping,
        meetingCode: fresh.meetingCode,
        meetingUri: fresh.meetingUri,
        note: "typed room requested in a DM; no rooms exist there, posted a pooled link",
      });
      return;
    }

    const message = await safeReply(interaction, meetPost(`https://meet.google.com/${code}`, post));

    // Live count. Every room is minted through this project's own token, so
    // the Meet API lets us read the space and count who's in it. The watch
    // logs one line and stops if a read ever fails.
    watchParticipants(message, `spaces/${code}`, {
      code,
      uri: `https://meet.google.com/${code}`,
      scope: scopeOf(interaction),
    });

    // Registered too, so a bare /end in this channel ends the room people
    // are actually sitting in rather than the last /meet link. The
    // canonical name is needed here for the same reason resolveSpace
    // resolves it: endActiveConference rejects a meeting-code alias.
    let canonicalName = `spaces/${code}`;
    try {
      canonicalName = (await getSpace(`spaces/${code}`)).name;
    } catch {
      // Unreadable space: the link still posts, the count just won't work.
    }
    await rememberSpace(scopeOf(interaction), {
      name: canonicalName,
      code,
      uri: `https://meet.google.com/${code}`,
      channelId: interaction.channelId,
      requestedBy: interaction.user?.username,
    });

    await logRoomPosted({
      command: name,
      slot: slotKey,
      topic: post.topic,
      ping: post.ping,
      guildId: interaction.guildId ?? null,
      channelId: interaction.channelId,
      user: interaction.user?.username,
      userId: interaction.user?.id,
      meetingCode: code,
      isMainGuild: isMainGuild(interaction.guildId ?? null),
    });
    return;
}
