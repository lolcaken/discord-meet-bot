import { writeUserInfo } from "./scopeInfo.js";

/**
 * The guild that owns the fixed standing rooms and the commands reserved for
 * it. Every other server gets its own generated rooms and the shared command
 * set.
 */
export const MAIN_GUILD_ID = process.env.MAIN_GUILD_ID || "";
export const isMainGuild = (guildId) => guildId === MAIN_GUILD_ID;

/** Reserved for the main guild only. */
export const MAIN_ONLY = new Set(["end"]);
/** Fine in any server, but meaningless in a DM where there's no channel list. */
export const GUILD_ONLY = new Set(["schedule", "roomname", "rooms", "pingme", "leaderboard", "recent"]);

/**
 * Where a command's data belongs: a server folder, or a per-user folder for a
 * DM. Every store is keyed on this, so nothing written in one place can be
 * read back in another.
 */
export function scopeOf(interaction) {
  return interaction.guildId ? { guildId: interaction.guildId } : { userId: interaction.user?.id };
}

/** Where a command came from. Spread into every log call so the file and the
 * webhook carry the same shape whatever triggered it. */
export function where(interaction) {
  return {
    guildId: interaction.guildId ?? null,
    guildName: interaction.guild?.name ?? null,
    channelId: interaction.channelId ?? null,
    channelName: interaction.channel?.name ?? null,
    user: interaction.user?.username ?? null,
    userId: interaction.user?.id ?? null,
    via: interaction.isTextCommand ? "typed" : "slash",
  };
}

/**
 * Makes sure a DM folder says whose it is. Only DMs need this - server folders
 * are described wholesale at boot and on join, from the gateway cache.
 */
export async function describeScope(interaction) {
  if (interaction.guildId) return;
  const user = interaction.user;
  if (!user?.id) return;
  try {
    await writeUserInfo(user);
  } catch (err) {
    // Never let bookkeeping break a command.
    console.error("Couldn't record DM profile:", err.message);
  }
}

/** One place that answers "may this command run here?", so the rules can't drift. */
export function checkAllowed(interaction) {
  const name = interaction.commandName;
  const guildId = interaction.guildId ?? null;

  if (MAIN_ONLY.has(name) && !isMainGuild(guildId)) {
    return `\`/${name}\` is only available in the main server.`;
  }
  if (GUILD_ONLY.has(name) && !guildId) {
    return `\`/${name}\` needs a server, so it can't be used in a DM.`;
  }
  return null;
}
