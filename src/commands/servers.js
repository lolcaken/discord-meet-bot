import { rebuild as rebuildInventory, render as renderInventory } from "../inventory.js";
import { PRELOADED_MEETS } from "../preloadedMeets.js";
import { safeReply } from "../reply.js";
import { where, isMainGuild, MAIN_GUILD_ID } from "../context.js";
import { logEvent } from "../logger.js";

export async function handleServers(interaction) {
  if (!isMainGuild(interaction.guildId)) {
    await safeReply(interaction, "Servers can only be listed from the main server.");
    return;
  }

  const { rows } = await rebuildInventory(interaction.client, {
    isMainGuild,
    seeds: PRELOADED_MEETS,
    mainGuildId: MAIN_GUILD_ID,
  });

  await safeReply(interaction, renderInventory(rows));
  await logEvent("info", "inventory.listed", {
    ...where(interaction),
    servers: rows.length,
    summary: `Listed ${rows.length} server(s) the bot is in.`,
  });
}
