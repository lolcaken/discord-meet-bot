import { withRetry } from "./retry.js";
import { logFailure } from "./logger.js";

/**
 * Best-effort reply helper: never throws, so a failed error-reply can't crash
 * anything, and retries when the failure is a network blip rather than a
 * rejected request. A refused connection to Discord's edge dropped replies
 * outright; two short retries ride that out without the user seeing anything.
 */
export async function safeReply(interaction, payload) {
  try {
    return await withRetry("reply to Discord", async () => {
      if (interaction.deferred || interaction.replied) {
        return await interaction.editReply(payload);
      }
      return await interaction.reply(payload);
    });
  } catch (err) {
    console.error("Failed to send a reply to Discord:", err?.code ?? err?.message ?? err);
    await logFailure({
      area: "discord.reply",
      command: interaction?.commandName ?? null,
      guildId: interaction?.guildId ?? null,
      channelId: interaction?.channelId ?? null,
      reason: String(err?.message ?? err).slice(0, 300),
      summary: "Could not deliver a reply to Discord.",
    });
    return null;
  }
}
