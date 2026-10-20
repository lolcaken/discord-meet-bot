import { handleGiveRole } from "../roles.js";
import { safeReply } from "../reply.js";

export async function handleTypedGiveRole(interaction) {
  const mentioned = interaction.mentions?.users?.first?.() ?? null;
  const mentionedRole = interaction.mentions?.roles?.first?.() ?? null;

  // The role name: a mentioned role, or the text after the mention.
  const args = interaction.options?.args ?? "";
  const roleName = mentionedRole?.name ?? args.replace(/<@!?\d+>/g, "").trim();

  if (!mentioned) {
    await safeReply(interaction, "Mention the person who gets the role, like `giverole @person Admin`.");
    return;
  }
  if (!roleName) {
    await safeReply(interaction, "Say which role to give, like `giverole @person Admin`.");
    return;
  }

  // "admin" as a word asks for the new role to have Administrator.
  const admin = /\badmin(istrator)?\b/i.test(roleName) && !mentionedRole;

  await handleGiveRole(interaction, {
    userId: mentioned.id,
    roleName,
    admin,
  });
}

/**
 * /giverole as a slash command.
 *
 * The typed version and this one differ only in where the arguments come from:
 * a typed message carries a mention and the rest of the line, a slash command
 * carries named options.
 */
export async function handleSlashGiveRole(interaction) {
  const user = interaction.options.getUser("user");
  const roleName = interaction.options.getString("role");
  const admin = interaction.options.getBoolean("admin") ?? false;

  if (!user || !roleName) {
    await safeReply(interaction, {
      content: "I need both a person and a role name.",
      ephemeral: true,
    });
    return;
  }

  // Creating a role and checking the hierarchy can take longer than
  // Discord's 3-second deadline, so take the pressure off first.
  await interaction.deferReply();
  await handleGiveRole(interaction, { userId: user.id, roleName, admin });
  return;
}
