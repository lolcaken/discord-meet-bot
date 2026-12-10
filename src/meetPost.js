/**
 * The one and only shape a posted meeting takes: a nudge, an optional topic,
 * and the bare link. Every path — /meet, /rand and the preloaded links — goes
 * through here so they can't drift apart.
 *
 * `label` adds one quiet line above the link. It exists so `last` can mark
 * itself as a repost without inventing a second message shape; everything
 * else omits it and gets the plain two-liner. The label may be passed either
 * as the plain string `last` has always used, or inside the options object.
 *
 * `topic` is the hangout topic the invoker typed (`meet movie night`), and
 * `ping` is whether the @everyone ping leads the post: with ping the header
 * is `@everyone join meet!! — <topic>`, quiet it is `join meet!! — <topic>`,
 * and with neither it is the plain `join meet!!` the bot has always posted.
 * Quiet also empties `allowedMentions`, so nothing in the post can ping.
 */

/** Longest topic the header will carry, matching the slash option limit. */
export const MAX_TOPIC_LENGTH = 80;

/**
 * A topic safe to put in the header: whitespace collapsed (so it can never
 * break onto its own line), every mention form stripped (so a topic can
 * never ping anyone the invoker was not already allowed to ping), and cut
 * to length. Returns null when nothing usable is left.
 */
export function sanitizeTopic(topic) {
  if (topic === null || topic === undefined) return null;
  const clean = String(topic)
    .replace(/<@[!&]?\d+>/g, " ")
    .replace(/@(everyone|here)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TOPIC_LENGTH)
    .trim();
  return clean || null;
}

/**
 * The topic/ping pair for a post, read off whichever shape invoked it: a
 * slash interaction carries named options, a typed message carries what the
 * parser put on its synthetic options. `title` is the legacy /meet label and
 * still works as a topic when no `topic` was given.
 *
 * Ping modes: `everyone` (the classic @everyone), `squad` (only the Call
 * Squad role — handlers resolve its id and pass it to meetPost), and
 * `quiet` (nobody). The typed bare forms still arrive as the `ping`
 * boolean, which maps onto everyone/quiet here.
 */
export function topicOptionsFor(interaction) {
  const options = interaction?.options;
  const topic =
    options?.getString?.("topic") ?? options?.getString?.("title") ?? null;
  const requested = options?.getString?.("ping_mode") ?? null;
  const ping = options?.getBoolean?.("ping") ?? null;
  const pingMode = ["everyone", "squad", "quiet"].includes(requested)
    ? requested
    : ping === false
      ? "quiet"
      : "everyone";
  return { topic: sanitizeTopic(topic), ping: pingMode === "everyone", pingMode };
}

export function meetPost(uri, labelOrOptions = {}) {
  const options =
    typeof labelOrOptions === "string" ? { label: labelOrOptions } : labelOrOptions ?? {};
  const topic = sanitizeTopic(options.topic);
  const requestedMode = options.pingMode ?? options.ping_mode ?? null;
  const mode = ["everyone", "squad", "quiet"].includes(requestedMode)
    ? requestedMode
    : options.ping === false
      ? "quiet"
      : "everyone";

  // Squad mode with no known role id degrades to quiet: pinging nobody is
  // always safer than falling back to @everyone unasked.
  let mention = "";
  let allowedMentions = { parse: [] };
  if (mode === "everyone") {
    mention = "@everyone ";
    allowedMentions = { parse: ["everyone"] };
  } else if (mode === "squad" && options.squadRoleId) {
    mention = `<@&${options.squadRoleId}> `;
    allowedMentions = { parse: [], roles: [String(options.squadRoleId)] };
  }

  const header = `${mention}join meet!!${topic ? ` — ${topic}` : ""}`;
  return {
    content: `${header}${options.label ? `\n${options.label}` : ""}\n${uri}`,
    allowedMentions,
  };
}

/**
 * The marker `last` puts above the link. Just a word between dashes, sitting
 * where a title would sit — quiet enough that the ping and the link still lead,
 * and plain text, so it needs no glyph to read as deliberate.
 */
export const LATEST_LABEL = "- latest -";
