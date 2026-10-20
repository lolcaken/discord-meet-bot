/**
 * The one and only shape a posted meeting takes: an @everyone ping, a nudge,
 * and the bare link. Every path — /meet, /rand and the preloaded links — goes
 * through here so they can't drift apart.
 *
 * `label` adds one quiet line above the link. It exists so `last` can mark
 * itself as a repost without inventing a second message shape; everything
 * else omits it and gets the plain two-liner.
 */
export const meetPost = (uri, label) => ({
  content: `@everyone join meet!!${label ? `\n${label}` : ""}\n${uri}`,
  allowedMentions: { parse: ["everyone"] },
});

/**
 * The marker `last` puts above the link. Just a word between dashes, sitting
 * where a title would sit — quiet enough that the ping and the link still lead,
 * and plain text, so it needs no glyph to read as deliberate.
 */
export const LATEST_LABEL = "- latest -";
