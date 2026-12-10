/**
 * Who is in the call, as a line of text.
 *
 * The Meet API hands back one participant object per person, in one of three
 * shapes: signed in to Google, joined anonymously, or dialled in. Only the
 * signed-in shape carries an account, and even that has no email - just the
 * name on the person's Google account. So this renders what the API gives
 * and nothing more.
 *
 * The count comes first because it is the one thing that never lies: a name
 * list is truncated, a count is not.
 */

/** The headcount emoji the counter has always used. */
export const COUNTER_EMOJI = "\u{1F464}";

/** What someone who never signed in is called. */
export const ANON_NAME = "Anon";

/** How many names to show before the rest become a count. */
export const MAX_NAMES = 5;

/**
 * The name to show for a participant.
 *
 * The first word of the display name, so "Alice Smith" reads as "Alice" in a
 * one-line counter. Someone with no name at all - or one who joined without
 * signing in - is Anon.
 */
export function displayNameOf(participant, fallback = ANON_NAME) {
  const raw =
    participant?.signedinUser?.displayName ??
    participant?.anonymousUser?.displayName ??
    participant?.phoneUser?.displayName ??
    "";

  const name = String(raw).trim();
  if (!name) return fallback;

  // "Alice Smith" -> "Alice". A one-word name is left alone.
  return name.split(/\s+/)[0];
}

/**
 * The line under a meeting link.
 *
 * @param {Array} participants the participants from the Meet API
 * @param {{ names?: boolean }} options set names false for a plain count
 * @returns {string} e.g. "👤 3 · Alice, Bob, Charlie"
 */
export function renderPresence(participants, { names = true } = {}) {
  const list = Array.isArray(participants) ? participants : [];
  const total = list.length;

  if (!names) return `${COUNTER_EMOJI} ${total}`;
  if (total === 0) return `${COUNTER_EMOJI} 0`;

  const shown = list.slice(0, MAX_NAMES).map((p) => displayNameOf(p));
  const hidden = total - shown.length;

  let line = `${COUNTER_EMOJI} ${total} · ${shown.join(", ")}`;
  if (hidden > 0) line += ` +${hidden} more`;

  return line;
}

/**
 * The live line on the posted meeting message, naming the people in
 * parentheses: `👤 3 (Alice, Bob, Charlie)`.
 *
 * The count is the real headcount, not the length of the name list: names
 * are deduplicated before they get here, so two people sharing a display
 * name still count twice. Past the cap the rest become a `+N more` suffix,
 * counted from the headcount so the line never implies fewer people than
 * are in the call.
 *
 * @param {number} count everyone in the call
 * @param {string[]} names deduplicated display names, in join order
 * @returns {string} e.g. "👤 3 (Alice, Bob, Charlie)"
 */
export function renderNamedPresence(count, names) {
  const list = Array.isArray(names) ? names.filter((n) => n !== null && n !== undefined && String(n) !== "") : [];
  const total = Math.max(Number(count) || 0, list.length);
  if (total === 0 || !list.length) return `${COUNTER_EMOJI} ${total}`;

  const shown = list.slice(0, MAX_NAMES);
  const hidden = total - shown.length;

  let line = `${COUNTER_EMOJI} ${total} (${shown.join(", ")})`;
  if (hidden > 0) line += ` +${hidden} more`;

  return line;
}
