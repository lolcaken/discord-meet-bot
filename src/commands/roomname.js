import { PermissionsBitField } from "discord.js";
import { isOwner } from "../owner.js";
import { safeReply } from "../reply.js";
import { where } from "../context.js";
import { featureEnabled } from "../config.js";
import { listGuildRooms } from "../guildRooms.js";
import { countInside } from "../liveMeetings.js";
import { renderNamedPresence, renderPresence } from "../presence.js";
import { loadRoomNames, setRoomName, NAMED_SLOTS } from "../roomNames.js";
import { cooldowns, secondsLeft } from "../cooldowns.js";
import { logEvent, logBlocked } from "../logger.js";

/**
 * Named standing rooms: `/roomname` sets the friendly alias for one of the
 * four standing rooms, `/rooms` (and typed `rooms`) lists them with live
 * headcounts. Housekeeping is gated like other server-admin work: the bot
 * owner, or anyone here with Manage Channels / Manage Guild / Administrator.
 */

export function canManageRooms(interaction) {
  if (isOwner(interaction.user?.id)) return true;
  const perms = interaction.member?.permissions;
  if (!perms?.has) return false;
  return (
    perms.has(PermissionsBitField.Flags.ManageChannels) ||
    perms.has(PermissionsBitField.Flags.ManageGuild) ||
    perms.has(PermissionsBitField.Flags.Administrator)
  );
}

export async function handleRoomName(interaction) {
  const guildId = interaction.guildId ?? interaction.guild?.id ?? null;
  if (!guildId) {
    await safeReply(interaction, { content: "`/roomname` only works in a server.", ephemeral: true });
    return;
  }
  if (!canManageRooms(interaction)) {
    const why = "You need Manage Channels or Manage Guild in this server to rename a standing room.";
    await logEvent("warn", "command.denied", {
      ...where(interaction),
      command: "roomname",
      reason: why,
    });
    await safeReply(interaction, { content: why, ephemeral: true });
    return;
  }

  const slot = interaction.options.getInteger("slot");
  const rawName = interaction.options.getString("name");
  if (slot === null || slot === undefined || !NAMED_SLOTS.includes(String(slot))) {
    await safeReply(interaction, {
      content: `Pick a room slot from 1 to 4.`,
      ephemeral: true,
    });
    return;
  }

  try {
    const names = await setRoomName(guildId, slot, rawName?.trim() ? rawName : null);
    const alias = names[String(slot)] ?? null;
    await logEvent("info", alias ? "room.named" : "room.name_cleared", {
      ...where(interaction),
      command: "roomname",
      slot: String(slot),
      alias,
      summary: alias
        ? `Room ${slot} is now aliased "${alias}".`
        : `Room ${slot}'s alias was cleared.`,
    });
    await safeReply(interaction, {
      content: alias
        ? `Room ${slot} is now **${alias}** — type \`meet ${alias}\` to post it.`
        : `Cleared the name for room ${slot}.`,
      ephemeral: true,
    });
  } catch (err) {
    await safeReply(interaction, {
      content: `That room name doesn't work: names are 1-24 letters, numbers, dashes or underscores, and can't be quiet/squad/meet words. (${err.message})`,
      ephemeral: true,
    });
  }
}

export async function handleRooms(interaction, { inspect = countInside } = {}) {
  const guildId = interaction.guildId ?? interaction.guild?.id ?? null;
  if (!guildId) {
    await safeReply(interaction, "`rooms` needs a server, so it can't be used in a DM.");
    return;
  }

  const wait = cooldowns.rooms.remaining(interaction.channelId);
  if (wait > 0) {
    await logBlocked({
      command: "rooms",
      guildId,
      channelId: interaction.channelId,
      user: interaction.user?.username,
      gate: "rooms",
      retryInSeconds: Number(wait.toFixed(1)),
    });
    await safeReply(interaction, `${secondsLeft(wait)} left`);
    return;
  }
  cooldowns.rooms.mark(interaction.channelId);

  const [rooms, names] = await Promise.all([listGuildRooms(guildId), loadRoomNames(guildId)]);
  const slots = NAMED_SLOTS.filter((s) => rooms[s]);
  if (!slots.length) {
    await safeReply(interaction, "No standing rooms minted yet in this server — type `meet` to create room 1.");
    return;
  }

  const showNames = featureEnabled("participantNames");
  const lines = [`rooms — ${slots.length} standing room(s)`];
  const rows = await Promise.all(
    slots.map(async (slot) => {
      const code = rooms[slot];
      let presence = "couldn't read";
      try {
        const result = await inspect({ name: `spaces/${code}` });
        if (result?.kind === "unreadable") {
          presence = "couldn't read";
        } else if (showNames && (result?.count ?? 0) > 0 && result?.names?.length) {
          presence = renderNamedPresence(result.count, result.names);
        } else {
          presence = renderPresence(result?.participants ?? [], { names: showNames });
        }
      } catch {
        presence = "couldn't read";
      }
      const alias = names[slot];
      const label = alias ? `meet ${alias}` : slot === "1" ? "meet" : `meet${slot}`;
      return `   ${slot}. ${label} — ${code} — ${presence}`;
    })
  );
  lines.push(...rows);

  let body = lines.join("\n");
  while (body.length > 1950 && lines.length > 1) {
    lines.pop();
    body = lines.join("\n");
  }
  await safeReply(interaction, body);
  await logEvent("info", "rooms.listed", {
    ...where(interaction),
    command: "rooms",
    rooms: slots.length,
    summary: `Listed ${slots.length} standing room(s).`,
  });
}
