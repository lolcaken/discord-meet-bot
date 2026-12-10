import { PermissionsBitField } from "discord.js";
import { findRoleByName, hierarchyProblem, resolveBotMember } from "../roles.js";
import { safeReply } from "../reply.js";
import { logEvent } from "../logger.js";

/**
 * The Call Squad: an opt-in role for friend-group hangouts.
 *
 * `/pingme` toggles the role on the caller (creating it the first time).
 * Squad-mode posts (`meet squad …`, `/meet ping_mode:squad`) ping only
 * this role instead of @everyone, so the whole server is not summoned for
 * a friend-group call. Unlike giverole, toggling yourself needs no
 * permission of your own — the bot's Manage Roles and hierarchy position
 * are the only gates, same as any role the bot hands out.
 */

export const SQUAD_ROLE_NAME = "Call Squad";

const createInFlight = new Map();

/** The existing Call Squad role, or null. Never creates anything. */
export function findSquadRole(guild) {
  if (!guild) return null;
  return findRoleByName(guild, SQUAD_ROLE_NAME);
}

/** The Call Squad role id for squad-mode posts, or null when there is none. */
export function findSquadRoleId(guild) {
  return findSquadRole(guild)?.id ?? null;
}

/**
 * The Call Squad role, created with no permissions the first time it is
 * needed. Concurrent first toggles share one creation, so a server never
 * ends up with two roles both named Call Squad.
 */
export async function ensureSquadRole(guild, requestedBy) {
  const existing = findSquadRole(guild);
  if (existing) return existing;

  const key = guild.id;
  if (createInFlight.has(key)) return createInFlight.get(key);

  const task = guild.roles
    .create({
      name: SQUAD_ROLE_NAME,
      permissions: [],
      reason: `Created by ${requestedBy ?? "a member"} for /pingme`,
    })
    .finally(() => createInFlight.delete(key));
  createInFlight.set(key, task);
  return task;
}

export async function handlePingMe(interaction) {
  const guild = interaction.guild;
  if (!guild) {
    await safeReply(interaction, { content: "`/pingme` only works in a server.", ephemeral: true });
    return;
  }

  const botMember = await resolveBotMember(interaction.client, guild);
  if (!botMember) {
    await safeReply(interaction, {
      content: "I can't work out my own role in this server, so I can't toggle roles here.",
      ephemeral: true,
    });
    return;
  }
  if (!botMember.permissions?.has(PermissionsBitField.Flags.ManageRoles)) {
    await safeReply(interaction, {
      content:
        "I don't have the Manage Roles permission in this server. In Server Settings → Roles, pick my role (`hadi`), turn on Manage Roles, and drag it above the Call Squad role.",
      ephemeral: true,
    });
    return;
  }

  const targetMember =
    interaction.member ??
    guild.members.cache.get(interaction.user.id) ??
    (await guild.members.fetch(interaction.user.id).catch(() => null));
  if (!targetMember) {
    await safeReply(interaction, {
      content: "I couldn't find you in this server's member list, so I can't toggle the role.",
      ephemeral: true,
    });
    return;
  }

  let role;
  try {
    role = await ensureSquadRole(guild, interaction.user?.username);
  } catch (err) {
    const missing = err?.code === 50013 || /Missing Permissions/i.test(err?.message ?? "");
    await safeReply(interaction, {
      content: missing
        ? "I don't have permission to create the Call Squad role here. I need Manage Roles, and my role above where new roles land."
        : "I couldn't create the Call Squad role. Check the bot's logs.",
      ephemeral: true,
    });
    return;
  }

  const problem = hierarchyProblem({ botMember, targetMember, role });
  if (problem) {
    await safeReply(interaction, { content: problem, ephemeral: true });
    return;
  }

  const joined = !targetMember.roles.cache.has(role.id);
  try {
    if (joined) await targetMember.roles.add(role.id);
    else await targetMember.roles.remove(role.id);
  } catch (err) {
    const missing = err?.code === 50013 || /Missing Permissions/i.test(err?.message ?? "");
    await safeReply(interaction, {
      content: missing
        ? `I couldn't ${joined ? "give" : "remove"} the **${SQUAD_ROLE_NAME}** role — I'm missing permission or outranked here.`
        : "Something went wrong toggling the Call Squad role. Check the bot's logs.",
      ephemeral: true,
    });
    return;
  }

  await logEvent("info", "squad.toggled", {
    guildId: guild.id,
    user: interaction.user?.username,
    userId: interaction.user?.id,
    roleName: role.name,
    joined,
    summary: `${interaction.user?.username ?? "Someone"} ${joined ? "joined" : "left"} Call Squad.`,
  });
  await safeReply(interaction, {
    content: joined
      ? `You're in **${SQUAD_ROLE_NAME}** — squad hangouts will ping you.`
      : `You've left **${SQUAD_ROLE_NAME}** — squad hangouts won't ping you.`,
    ephemeral: true,
  });
}
