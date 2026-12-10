import { getSpace, endActiveConference } from "../googleMeet.js";
import { latestSpace } from "../spaceRegistry.js";
import { serverCodesFor } from "../serverCodes.js";
import { safeReply } from "../reply.js";
import { where, scopeOf } from "../context.js";
import { apiHint } from "../apiHint.js";
import { logDenied, logEnded, logFailure } from "../logger.js";

const NO_MEETING =
  "?? No meeting here yet. Run `/meet` first, or paste a link created by this bot's meet maker.";

/**
 * The space /end acts on: an explicit `code` option if given, otherwise the
 * most recent meeting handed out in this channel.
 */
export async function resolveSpace(interaction, { codesFor = serverCodesFor, fetchSpace = getSpace } = {}) {
  const code = interaction.options.getString("code");
  if (code) {
    const match = code.toLowerCase().match(/[a-z]{3}-[a-z]{4}-[a-z]{3}/)?.[0];
    if (!match) return null;
    // Scoped like every other path: an explicit code only counts when it
    // belongs to this server (its standing rooms or links handed out
    // here). Without this, anyone in the main guild who learned another
    // server's code could end that server's call through this bot.
    const mine = new Set((await codesFor(scopeOf(interaction))).map((c) => String(c).toLowerCase()));
    if (!mine.has(match)) return null;
    // The Meet API is inconsistent about identifiers: spaces.get accepts a
    // meeting-code alias, but endActiveConference rejects it with
    // PERMISSION_DENIED. So ask for the space by code, then use the canonical
    // name it hands back. Without this, /end code:abc-defg-hij always failed.
    try {
      const space = await fetchSpace(`spaces/${match}`);
      return { name: space.name, code: match, uri: space.meetingUri };
    } catch (err) {
      // A code we can't even read: unknown, or owned by another account.
      console.error(`Couldn't resolve space for code ${match}:`, err.message);
      return null;
    }
  }
  return latestSpace(scopeOf(interaction), interaction.channelId);
}

/**
 * /end: drop everyone who is still in the call.
 */
export async function handleEnd(interaction) {
  await interaction.deferReply();

  const space = await resolveSpace(interaction);
  if (!space) {
    await logDenied({
      ...where(interaction),
      command: "/end",
      reason: "no meeting on record for this channel",
    });
    return void (await safeReply(interaction, NO_MEETING));
  }

  try {
    // No active conference means nobody ever joined — not a failure.
    const current = await getSpace(space.name);
    if (!current.activeConference) {
      await logDenied({
        ...where(interaction),
        command: "/end",
        meetingCode: space.code,
        reason: "no live call to end",
      });
      return void (await safeReply(interaction, `? Nobody has joined \`${space.code}\` yet, so there's no call to end.`));
    }

    await endActiveConference(space.name);
    await logEnded({
      ...where(interaction),
      meetingCode: space.code,
      meetingUri: current.meetingUri,
    });
    await safeReply(interaction, `?? Ended the call in \`${space.code}\`. Everyone still in it was dropped.`);
  } catch (err) {
    console.error("Failed to end active conference:", err);
    // Everyone can leave between the check above and the call landing,
    // in which case Google answers FAILED_PRECONDITION, not an error
    // worth shouting about.
    if (/no active conference/i.test(err.message)) {
      return void (await safeReply(interaction, `? Everyone had already left \`${space.code}\`.`));
    }
    if (/\(403\)|PERMISSION_DENIED/i.test(err.message)) {
      return void (await safeReply(interaction,
        `? Google refused to end \`${space.code}\` - this host doesn't own that meeting, so it can't be ended from here.`
      ));
    }
    await logFailure({
      ...where(interaction),
      command: "/end",
      meetingCode: space.code,
      reason: err.message,
    });
    await safeReply(interaction, "? Couldn't end the meeting. " + apiHint(err));
  }
  return;
}
