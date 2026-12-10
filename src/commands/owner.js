import { isOwner, OWNER_ONLY_MESSAGE } from "../owner.js";
import {
  liveMeetingsEverywhere,
  rosterEverywhere,
  renderRoster,
  renderLiveMeetings,
} from "../globalMeetings.js";
import { safeReply } from "../reply.js";
import { where } from "../context.js";
import { logEvent } from "../logger.js";

export async function handleOwnerOnly(interaction, kind) {
  if (!isOwner(interaction.user?.id)) {
    await safeReply(interaction, OWNER_ONLY_MESSAGE);
    await logEvent("warn", "command.denied", {
      ...where(interaction),
      command: kind,
      reason: "owner-only command",
      summary: `Someone other than the owner tried to run ${kind}.`,
    });
    return;
  }

  // past here the scans can outlast Discord's 3-second interaction
  // deadline, so defer once the owner check has passed (refusals above
  // stay instant). Typed invocations defer harmlessly into a reply.
  await interaction.deferReply?.();

  if (kind === "globalroster") {
    const rows = await rosterEverywhere(interaction.client);
    await safeReply(interaction, renderRoster(rows));
    await logEvent("info", "roster.listed", {
      ...where(interaction),
      servers: rows.length,
      summary: `Listed the roster for ${rows.length} server(s).`,
    });
    return;
  }

  if (kind === "globallast") {
    const found = await liveMeetingsEverywhere(interaction.client);
    await safeReply(interaction, renderLiveMeetings(found));
    await logEvent("info", "global.last.listed", {
      ...where(interaction),
      servers: found.length,
      summary: `Listed ${found.length} live meeting(s) across all servers.`,
    });
    return;
  }

  // roster
  const rows = await rosterEverywhere(interaction.client, { scope: interaction.guildId });
  await safeReply(interaction, renderRoster(rows));
  await logEvent("info", "roster.listed", {
    ...where(interaction),
    servers: rows.length,
    summary: `Listed the roster for this server.`,
  });
}
