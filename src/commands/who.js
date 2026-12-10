import { safeReply } from "../reply.js";
import { renderPresence } from "../presence.js";
import { where, scopeOf } from "../context.js";
import { cooldowns, secondsLeft } from "../cooldowns.js";
import { findLiveCalls } from "../liveCalls.js";
import { serverCodesFor, allPrivateCodes } from "../serverCodes.js";
import { logEvent, logBlocked } from "../logger.js";

/**
 * `who`: who is in the call right now.
 *
 * The live counter on the meeting message already names the people, but that
 * means going to look at the message. This answers in the channel instead.
 *
 * The answer comes from the Meet API's own record of the account's calls, not
 * from the bot's memory of the links it handed out. That matters: the memory
 * is per-server and lives on disk, so a redeploy that wipes the data folder
 * used to leave the bot saying "nobody's in a call" while the call was still
 * live and full.
 *
 * The names come from Google. The Meet API has no email and no Discord name,
 * so what shows is the name on someone's Google account - and anyone who
 * joined without signing in is "Anon".
 *
 * Servers only: a DM has no server to look in, so there is nothing to search.
 */
export async function handleWho(interaction, { listRecords, inspect } = {}) {
  if (!interaction.guildId) {
    await safeReply(interaction, "`who` needs a server, so it can't be used in a DM.");
    return;
  }

  // The scan below can take longer than Discord's 3-second interaction
  // deadline; defer first (typed invocations defer harmlessly into a reply).
  await interaction.deferReply?.();

  // The same scan /last does, and the same cost, so the same kind of gate.
  const wait = cooldowns.who.remaining(interaction.channelId);
  if (wait > 0) {
    await logBlocked({
      command: "who",
      guildId: interaction.guildId ?? null,
      channelId: interaction.channelId,
      user: interaction.user?.username,
      gate: "who",
      retryInSeconds: Number(wait.toFixed(1)),
    });
    await safeReply(interaction, `${secondsLeft(wait)} left`);
    return;
  }
  cooldowns.who.mark(interaction.channelId);

  const scope = scopeOf(interaction);
  const mine = await serverCodesFor(scope);
  // Private calls never surface here, whichever server or DM they belong
  // to: `who` scans the whole account, so the exclusion is account-wide.
  const privateCodes = await allPrivateCodes().catch(() => new Set());

  const scan = await findLiveCalls({
    listRecords,
    inspect,
    accept: (call) => !(call.code && privateCodes.has(String(call.code).toLowerCase())),
  });
  const call = scan.call;

  if (!call) {
    // Nothing live. But if every space came back unreadable, that is not the
    // same as an empty call - and saying "nobody's in a call" would be a lie
    // the user cannot act on.
    if (scan.checked > 0 && scan.unreadable === scan.checked) {
      await safeReply(interaction, "couldn't read the meetings rn - google might be rate limiting me");
      await logEvent("warn", "who.unreadable", {
        ...where(interaction),
        checked: scan.checked,
        summary: "Could not read any of the account's spaces.",
      });
      return;
    }

    await safeReply(interaction, "nobody's in a call rn");
    await logEvent("info", "who.empty", {
      ...where(interaction),
      checked: scan.checked,
      summary: "No live meeting on this account.",
    });
    return;
  }

  // Is this call one of this server's? The codes are how a space is
  // recognised, because the canonical space name cannot be derived from a
  // meeting code.
  const elsewhere = call.code ? !mine.includes(call.code) : true;

  const head = elsewhere ? "a call is live in another server:" : "";
  const body =
    `${head}\n${renderPresence(call.participants)}\n` +
    `${call.uri ?? `https://meet.google.com/${call.code}`}`;

  await safeReply(interaction, body.trim());
  await logEvent("info", "who.listed", {
    ...where(interaction),
    meetingCode: call.code ?? null,
    peopleCount: call.count,
    elsewhere,
    summary: `Listed ${call.count} person(s) in ${call.code ?? "a call"}.`,
  });
}
