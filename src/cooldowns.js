import { createCooldown } from "./cooldown.js";
import { limit } from "./config.js";

/**
 * Minimum seconds between two meeting posts, per channel.
 *
 * Three gates, because they guard different things:
 *
 *   "new"       - /meet and rand mint a space, and every creation counts
 *                 against Google's CreateSpacePerMinutePerUser quota. A burst
 *                 can exhaust it and fail the command outright with a 429.
 *   "preloaded" - cd and meet2-4 just repost a fixed URL, so there's no quota
 *                 to protect. This gate exists to stop channel spam.
 *   "last"      - /last reads the spaces already out there, so it protects
 *                 nothing but its own cost. It has a gate of its own so a
 *                 recent /meet never stops someone finding a lost link.
 *   "who"       - /who does the same scan, for the same reason, so it gets
 *                 its own gate too rather than sharing /last's.
 *   "rooms"     - /rooms reads every standing room live, so it gets a gate
 *                 of its own rather than sharing one with whoever posted.
 *
 * Scoped per channel on purpose: two busy channels shouldn't block each other,
 * and one chatty channel is where the spam actually comes from.
 */
export const MEET_COOLDOWN_S = limit("cooldownSeconds");

export const cooldowns = {
  new: createCooldown(MEET_COOLDOWN_S),
  preloaded: createCooldown(MEET_COOLDOWN_S),
  last: createCooldown(MEET_COOLDOWN_S),
  who: createCooldown(MEET_COOLDOWN_S),
  rooms: createCooldown(MEET_COOLDOWN_S),
};

/** Whole seconds, rounded up so it never says "0" while still blocking. */
export function secondsLeft(wait) {
  return `${Math.ceil(wait)} second${Math.ceil(wait) === 1 ? "" : "s"}`;
}
