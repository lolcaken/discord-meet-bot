import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  UserSelectMenuBuilder,
} from "discord.js";
import { takeMeetingWithCooldown } from "./meet.js";
import { rememberSpace } from "../spaceRegistry.js";
import { safeReply } from "../reply.js";
import { meetPost, sanitizeTopic } from "../meetPost.js";
import { watchParticipants } from "../watchParticipants.js";
import { where, scopeOf } from "../context.js";
import { apiHint } from "../apiHint.js";
import { logMeetCreated, logFailure } from "../logger.js";

/**
 * `/privatemeet` and typed `privatemeet`: a Meet link sent only to chosen
 * people by DM, never posted where the whole server can see it.
 *
 * In a DM it behaves like /meet without the ping. In a server the link is
 * minted only after the recipient list is settled (slash options, typed
 * mentions + the author, or the ephemeral picker), then DM'd to each
 * person. The space is still recorded (`private: true`) and logged, but
 * `last`/`who` exclude private codes, and the sweeper keeps recaps for
 * server-origin private calls out of server channels. Owner tooling
 * (`globallast`) still sees them live, tagged private.
 */

export const SELECT_CUSTOM_ID = "privatemeet:select";
export const JUST_ME_CUSTOM_ID = "privatemeet:justme";
const PICK_TTL_MS = 15 * 60 * 1000;

/** Picker state by `${channelId}:${ownerId}`: who may answer it, and its topic. */
const pendingPicks = new Map();

const pickKey = (channelId, userId) => `${channelId ?? "?"}:${userId ?? "?"}`;

function prunePicks() {
  const now = Date.now();
  for (const [id, pick] of pendingPicks) {
    if (now - pick.createdAt > PICK_TTL_MS) pendingPicks.delete(id);
  }
}

async function defaultSendDM(user, payload) {
  const dm = await user.createDM();
  return dm.send(payload);
}

/** Discord's "Cannot send messages to this user" (closed DMs). */
export function isClosedDMError(err) {
  return err?.code === 50007 || /50007|cannot send messages/i.test(err?.message ?? "");
}

const userLabel = (user) => user?.username ?? user?.tag ?? String(user?.id ?? "someone");

/** Ephemeral-ready summary of a delivery round, naming nobody's link. */
export function summarizeDelivery(delivered, failed) {
  const lines = [];
  if (delivered.length) {
    lines.push(`Sent privately to: ${delivered.map(userLabel).join(", ")}`);
  }
  if (failed.length) {
    lines.push(
      `Couldn't reach (DMs closed?): ${failed.map((f) => userLabel(f.user)).join(", ")}`
    );
  }
  if (!lines.length) lines.push("Nobody to send to.");
  return lines.join("\n");
}

function uniquePeople(users) {
  const seen = new Set();
  const out = [];
  for (const user of users ?? []) {
    if (!user?.id || user.bot) continue;
    if (seen.has(user.id)) continue;
    seen.add(user.id);
    out.push(user);
  }
  return out;
}

function mentionedUsers(interaction) {
  const coll = interaction.mentions?.users;
  if (!coll) return [];
  if (typeof coll.values === "function") return [...coll.values()];
  if (Array.isArray(coll)) return coll;
  return [];
}

function topicOf(interaction, override) {
  if (override !== undefined) return sanitizeTopic(override);
  const options = interaction?.options;
  return sanitizeTopic(
    options?.getString?.("title") ?? options?.getString?.("topic") ?? options?.topic ?? null
  );
}

/**
 * Mint (through the new-space cooldown), DM the link to every recipient,
 * watch each DM message, then record + log the space once. Returns the
 * delivery summary, or null when minting was refused (cooldown/error
 * already answered).
 */
async function mintAndDeliver(interaction, recipients, topic, { mintSpace, sendDM, watch }) {
  // Nobody valid to send to (e.g. a picker selection of only bots): never
  // burn a minted space on an empty delivery round.
  if (!recipients?.length) return { space: null, delivered: [], failed: [], skipped: true };

  let space;
  try {
    space = await mintSpace(interaction);
  } catch (err) {
    console.error("Failed to create private Meet space:", err);
    await logFailure({
      ...where(interaction),
      command: "privatemeet",
      private: true,
      reason: err.message,
    });
    await safeReply(interaction, "? Couldn't create a meeting. " + apiHint(err));
    return null;
  }
  if (!space) return null; // cooling down; already replied

  const delivered = [];
  const failed = [];
  for (const user of recipients) {
    // The DM text is exactly this, per recipient, link on the next line.
    const content = `yo bro <@${user.id}> send la priv meet join${topic ? ` — ${topic}` : ""}\n${space.meetingUri}`;
    try {
      const message = await sendDM(user, { content, allowedMentions: { parse: [], users: [user.id] } });
      delivered.push(user);
      if (message) {
        watch(message, space.name, {
          code: space.meetingCode,
          uri: space.meetingUri,
          scope: scopeOf(interaction),
          privateMeet: true,
        });
      }
    } catch (err) {
      failed.push({ user, closed: isClosedDMError(err) });
      console.error(`Couldn't DM private link to ${userLabel(user)}:`, err?.code ?? err?.message ?? err);
    }
  }

  await rememberSpace(scopeOf(interaction), {
    name: space.name,
    code: space.meetingCode,
    uri: space.meetingUri,
    channelId: interaction.channelId,
    requestedBy: interaction.user?.username,
    private: true,
  });
  await logMeetCreated({
    ...where(interaction),
    command: "privatemeet",
    private: true,
    topic,
    meetingCode: space.meetingCode,
    meetingUri: space.meetingUri,
    deliveredTo: delivered.map((u) => u.id),
    failedCount: failed.length,
  });

  return { space, delivered, failed };
}

export async function handlePrivateMeet(interaction, deps = {}) {
  const mintSpace = deps.mintSpace ?? ((i) => takeMeetingWithCooldown(i));
  const sendDM = deps.sendDM ?? defaultSendDM;
  const watch = deps.watch ?? watchParticipants;
  const topic = topicOf(interaction);
  prunePicks();

  // DM: same as /meet without the ping, posted in the DM itself.
  if (!interaction.guildId) {
    if (!interaction.isTextCommand) await interaction.deferReply?.();
    let space;
    try {
      space = await mintSpace(interaction);
    } catch (err) {
      console.error("Failed to create private Meet space:", err);
      await logFailure({
        ...where(interaction),
        command: "privatemeet",
        private: true,
        reason: err.message,
      });
      await safeReply(interaction, "? Couldn't create a meeting. " + apiHint(err));
      return;
    }
    if (!space) return; // cooling down; already replied

    const post = meetPost(space.meetingUri, { topic, pingMode: "quiet" });
    const message = interaction.isTextCommand
      ? await safeReply(interaction, post)
      : await interaction.editReply(post);

    if (message) {
      watch(message, space.name, {
        code: space.meetingCode,
        uri: space.meetingUri,
        scope: scopeOf(interaction),
        privateMeet: true,
      });
    }
    await rememberSpace(scopeOf(interaction), {
      name: space.name,
      code: space.meetingCode,
      uri: space.meetingUri,
      channelId: interaction.channelId,
      requestedBy: interaction.user?.username,
      private: true,
    });
    await logMeetCreated({
      ...where(interaction),
      command: "privatemeet",
      via: interaction.isTextCommand ? "typed-dm" : "slash-dm",
      private: true,
      topic,
      meetingCode: space.meetingCode,
      meetingUri: space.meetingUri,
    });
    return;
  }

  // Server, typed: author + mentions, link only ever in DMs. The channel
  // gets a no-link acknowledgement (mentioning who could not be reached).
  if (interaction.isTextCommand) {
    const recipients = uniquePeople([interaction.user, ...mentionedUsers(interaction)]);
    const result = await mintAndDeliver(interaction, recipients, topic, { mintSpace, sendDM, watch });
    if (!result) return;
    const base = `📩 Sent the private link by DM to ${result.delivered.length} ${
      result.delivered.length === 1 ? "person" : "people"
    }.`;
    const failedNote = result.failed.length
      ? ` Couldn't reach: ${result.failed.map((f) => userLabel(f.user)).join(", ")} (DMs closed?).`
      : "";
    await safeReply(interaction, base + failedNote);
    return;
  }

  // Server, slash: users from options when given…
  const chosen = uniquePeople(
    [1, 2, 3, 4, 5].map((i) => interaction.options?.getUser?.(`user${i}`) ?? null)
  );

  if (chosen.length) {
    await interaction.deferReply({ ephemeral: true });
    // The caller always gets a copy too, same as typed privatemeet.
    const recipients = uniquePeople([interaction.user, ...chosen]);
    const result = await mintAndDeliver(interaction, recipients, topic, { mintSpace, sendDM, watch });
    if (result) {
      await safeReply(interaction, summarizeDelivery(result.delivered, result.failed));
    }
    return;
  }

  // …otherwise an ephemeral picker: pick people (or Just me), then mint+DM.
  await interaction.deferReply({ ephemeral: true });
  const select = new UserSelectMenuBuilder()
    .setCustomId(SELECT_CUSTOM_ID)
    .setPlaceholder("Pick who gets the link")
    .setMinValues(1)
    .setMaxValues(10);
  const justMe = new ButtonBuilder()
    .setCustomId(JUST_ME_CUSTOM_ID)
    .setLabel("Just me")
    .setStyle(ButtonStyle.Primary);
  // Register the pick *before* posting it, keyed by channel+owner, so a
  // fast click can never beat the bookkeeping (the message object from
  // editReply is not needed to find the pending pick later).
  const key = pickKey(interaction.channelId, interaction.user?.id);
  pendingPicks.set(key, { ownerId: interaction.user?.id, topic, createdAt: Date.now() });
  try {
    await interaction.editReply({
      content: `Who should get the private link?${topic ? ` (${topic})` : ""}`,
      components: [
        new ActionRowBuilder().addComponents(select),
        new ActionRowBuilder().addComponents(justMe),
      ],
    });
  } catch (err) {
    pendingPicks.delete(key);
    throw err;
  }
}

/**
 * The picker answered: only the original caller may. Mints, DMs the
 * chosen users, and rewrites the ephemeral message with the summary.
 */
export async function handlePrivateMeetComponent(interaction, deps = {}) {
  const mintSpace = deps.mintSpace ?? ((i) => takeMeetingWithCooldown(i));
  const sendDM = deps.sendDM ?? defaultSendDM;
  const watch = deps.watch ?? watchParticipants;
  const key = pickKey(interaction.channelId, interaction.user?.id);
  const pending = pendingPicks.get(key);

  // Not yours (or expired): an ephemeral refusal is the one safe reply.
  // The picker message itself is only ever visible to its owner, so this
  // path is defence in depth, not the common case.
  if (!pending || Date.now() - pending.createdAt > PICK_TTL_MS) {
    if (pending) pendingPicks.delete(key);
    await interaction
      .reply?.({
        content: "This picker isn't yours (or it expired) — run `/privatemeet` again.",
        ephemeral: true,
      })
      .catch(() => {});
    return;
  }

  // One send at a time per picker: a second click while the first mint is
  // still running gets a refusal, not a duplicate round of DMs. Checked
  // and set synchronously here, before any await, so clicks can't race.
  if (pending.inFlight) {
    await interaction
      .reply?.({ content: "Already sending that link…", ephemeral: true })
      .catch(() => {});
    return;
  }
  pending.inFlight = true;

  // Acknowledge immediately with deferUpdate, then take as long as the
  // mint needs. (The old update-then-update flow could strand the picker
  // on "Sending…" forever when minting was refused: the cooldown/error
  // reply went nowhere and no final summary was ever posted.)
  await interaction.deferUpdate?.().catch(() => {});

  let recipients;
  if (interaction.customId === JUST_ME_CUSTOM_ID) {
    recipients = uniquePeople([interaction.user]);
  } else {
    const ids = interaction.values ?? [];
    const users = [];
    for (const id of ids) {
      const user =
        interaction.client?.users?.cache?.get?.(id) ??
        (await interaction.client?.users?.fetch?.(id).catch(() => null));
      if (user) users.push(user);
    }
    recipients = uniquePeople(users);
  }

  // The caller always gets a copy too, even when the picker named others.
  if (interaction.customId !== JUST_ME_CUSTOM_ID) {
    recipients = uniquePeople([interaction.user, ...recipients]);
  }

  if (!recipients.length) {
    pendingPicks.delete(key);
    await interaction
      .editReply?.({ content: "Nobody valid to send to (bots and unresolved users were skipped)." })
      .catch(() => {});
    return;
  }

  const result = await mintAndDeliver(interaction, recipients, pending.topic, { mintSpace, sendDM, watch });
  // Mint refused (cooldown, Google timeout, …): safeReply already posted
  // why via editReply on the deferred update. The picker itself stays
  // registered (components untouched by that edit), so the caller can
  // simply click again once Google answers — no re-running the command.
  if (!result) {
    pending.inFlight = false;
    return;
  }
  pendingPicks.delete(key);
  await interaction
    .editReply({ content: summarizeDelivery(result.delivered, result.failed) })
    .catch(() => {});
}
