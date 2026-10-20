/**
 * Per-channel cooldowns, one tracker per gate.
 *
 * Gates are separate on purpose: minting a new space counts against Google's
 * create quota, while re-posting a standing room costs nothing. `last` also has
 * its own gate, so a recent `meet` can't stop someone from finding the link
 * they lost.
 */

const PRUNE_ABOVE = 200;

/**
 * @param {number} seconds how long a channel stays blocked after a mark
 * @param {{ now?: () => number }} options clock, injectable for tests
 */
export function createCooldown(seconds, { now = Date.now } = {}) {
  const seen = new Map();

  return {
    /** Seconds left on this channel, 0 when it may post. */
    remaining(channelId) {
      const last = seen.get(channelId);
      if (last === undefined) return 0;
      const elapsed = (now() - last) / 1000;
      return elapsed >= seconds ? 0 : seconds - elapsed;
    },

    /** Records a post, and keeps the map from growing without bound. */
    mark(channelId) {
      seen.set(channelId, now());
      if (seen.size <= PRUNE_ABOVE) return;
      const cutoff = now() - seconds * 1000;
      for (const [id, at] of seen) {
        if (at < cutoff) seen.delete(id);
      }
    },
  };
}
