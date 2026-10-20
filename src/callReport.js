import { EmbedBuilder } from "discord.js";
import { displayNameOf } from "./presence.js";

/**
 * The end-of-call report: who was actually there.
 *
 * Two numbers that are not the same - the call's own length, and how long
 * each person was in it. Someone who joins twenty minutes late was not
 * there for the whole call, and the report says so rather than implying
 * otherwise.
 *
 * The times are Discord's own timestamp format, so each person sees them in
 * their own timezone instead of the bot's.
 */

/** How many people to name before the rest become a count. */
const MAX_LISTED = 20;

/** Discord's embed description limit, with room for the footer. */
const MAX_DESCRIPTION = 3800;

/**
 * A duration as a short human string: "43s", "2m 23s", "1h 2m".
 */
export function humanDuration(ms) {
  const seconds = Math.max(0, Math.round(Number(ms) / 1000));
  if (seconds < 60) return `${seconds}s`;

  const minutes = Math.floor(seconds / 60);
  const restSeconds = seconds % 60;
  if (minutes < 60) {
    return restSeconds ? `${minutes}m ${restSeconds}s` : `${minutes}m`;
  }

  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  return restMinutes ? `${hours}h ${restMinutes}m` : `${hours}h`;
}

/**
 * An ISO time as a Discord timestamp, so Discord renders it in the reader's
 * own timezone. The short form is the time of day.
 */
export function discordTime(iso) {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  return `<t:${Math.floor(ms / 1000)}:t>`;
}

/**
 * The report: a line of text and an embed.
 *
 * @param options.code the meeting code
 * @param options.participants everyone who was in the call
 * @param options.startedAt when the call began
 * @param options.endedAt when it ended, or null if it is still going
 */
export function renderReport({ code, participants = [], startedAt = null, endedAt = null }) {
  const list = Array.isArray(participants) ? participants : [];

  const content = `call ended, people who was in \`${code}\``;

  const lines = [];
  for (const person of list.slice(0, MAX_LISTED)) {
    const name = displayNameOf(person);
    const inAt = discordTime(person.earliestStartTime);
    const outAt = person.latestEndTime ? discordTime(person.latestEndTime) : "";

    let when = inAt;
    let howLong = "";

    if (person.earliestStartTime) {
      const leftMs = person.latestEndTime
        ? Date.parse(person.latestEndTime)
        : Date.now();
      const stayed = leftMs - Date.parse(person.earliestStartTime);
      if (!Number.isNaN(stayed) && stayed >= 0) howLong = humanDuration(stayed);
    }

    if (outAt) {
      lines.push(`**${name}** · ${when} → ${outAt}${howLong ? ` · ${howLong}` : ""}`);
    } else {
      lines.push(`**${name}** · ${when}${howLong ? ` · ${howLong}` : ""} · still in`);
    }
  }

  const hidden = list.length - lines.length;
  if (hidden > 0) lines.push(`…and ${hidden} more`);

  if (!lines.length) lines.push("nobody was in it");

  let description = lines.join("\n");
  if (description.length > MAX_DESCRIPTION) {
    description = description.slice(0, MAX_DESCRIPTION) + "\n…";
  }

  // The call's own length, which is not the same as anyone's time in it.
  let footer = `${list.length} ${list.length === 1 ? "person" : "people"}`;
  if (startedAt && endedAt) {
    const ran = Date.parse(endedAt) - Date.parse(startedAt);
    if (!Number.isNaN(ran) && ran >= 0) footer += ` · call ran ${humanDuration(ran)}`;
  }

  const embed = new EmbedBuilder()
    .setTitle(`Call ended · ${code}`)
    .setDescription(description)
    .setFooter({ text: footer })
    .setColor(0x5865f2);

  // Plain JSON, so the caller can hand it straight to Discord and a test can
  // read the fields without knowing about EmbedBuilder.
  return { content, embeds: [embed.toJSON()] };
}
