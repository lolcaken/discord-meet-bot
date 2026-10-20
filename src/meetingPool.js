import { createOpenMeetSpace } from "./googleMeet.js";
import { logFailure } from "./logger.js";
import { limit } from "./config.js";

// The pool size. config.json is the place for it; MEETING_POOL_SIZE in the
// environment still wins if it's set, for anyone who prefers to set it there.
const POOL_SIZE = Number(process.env.MEETING_POOL_SIZE) || limit("poolSize");

// If a create fails at boot, don't leave the pool short until somebody happens
// to use /meet. Retry the shortfall on a timer for a while, then give up and let
// the normal top-up path handle it.
const HEAL_ATTEMPTS = 4;
const HEAL_DELAY_MS = 30_000;

/**
 * A pool of pre-created meeting spaces.
 *
 * Built by a factory rather than a module-level singleton, so the tests can
 * drive it with a fake API. The bot uses the one at the bottom of this file.
 *
 * @param create how a new space is made (the Meet API, in production)
 * @param size how many spaces to keep ready
 * @param healAttempts how many times a shortfall is retried after boot
 * @param healDelayMs how long to wait between those attempts
 */
export function createMeetingPool({
  create = createOpenMeetSpace,
  size = POOL_SIZE,
  healAttempts = HEAL_ATTEMPTS,
  healDelayMs = HEAL_DELAY_MS,
  log = console.log,
  logError = console.error,
  report = logFailure,
} = {}) {
  const pool = [];
  let inFlightRefills = 0;
  let healTimer = null;

  const summarise = (err) => ({
    code: err?.code ?? err?.cause?.code ?? null,
    message: String(err?.message ?? err).slice(0, 300),
  });

  async function createAndPush() {
    try {
      const space = await create();
      pool.push(space);
      return true;
    } catch (err) {
      logError(
        `Failed to pre-create a pooled meeting (${err?.code ?? "error"}):`,
        err?.message ?? err
      );
      await report({ area: "meetingPool", ...summarise(err) });
      return false;
    } finally {
      inFlightRefills--;
    }
  }

  /**
   * Fire-and-forget: tops the pool back up toward `size` without blocking the
   * caller. The in-flight count is what stops a burst of requests from each
   * topping the pool up again.
   */
  function topUp() {
    const deficit = size - pool.length - inFlightRefills;
    for (let i = 0; i < deficit; i++) {
      inFlightRefills++;
      createAndPush();
    }
  }

  /**
   * Retries a shortfall a few times after boot. A single connect timeout to
   * Google shouldn't leave the pool permanently one link short, because the only
   * other thing that refills it is someone actually asking for a meeting.
   */
  function scheduleHeal(attemptsLeft) {
    if (healTimer || attemptsLeft <= 0) return;
    healTimer = setTimeout(async () => {
      healTimer = null;
      const deficit = size - pool.length;
      if (deficit <= 0) return;

      log(`Healing meeting pool: ${deficit} short, attempt ${healAttempts - attemptsLeft + 1}/${healAttempts}`);
      inFlightRefills += deficit;
      const results = await Promise.all(
        Array.from({ length: deficit }, () => createAndPush())
      );
      if (results.some(Boolean)) {
        log(`✅ Meeting pool healed (${pool.length}/${size})`);
        return;
      }
      scheduleHeal(attemptsLeft - 1);
    }, healDelayMs);
    // Don't hold the process open just to heal a pool.
    healTimer.unref?.();
  }

  return {
    /**
     * Fills the pool before the bot starts accepting commands, so even the
     * very first /meet after startup is instant instead of paying the
     * Meet-API round trip.
     */
    async init() {
      const needed = size - pool.length;
      if (needed <= 0) return pool.length;
      inFlightRefills += needed;
      await Promise.all(Array.from({ length: needed }, () => createAndPush()));

      const ready = pool.length;
      log(`✅ Meeting pool ready (${ready}/${size} pre-created)`);
      if (ready < size) {
        log(`Pool is ${size - ready} short; scheduling a heal.`);
        scheduleHeal(healAttempts);
      }
      return ready;
    },

    /**
     * Instantly hands back a pre-created meeting space and kicks off a
     * replacement in the background. Falls back to creating one on the spot
     * if the pool is empty (e.g. a burst of requests drained it) — this path
     * is never slower than not having a pool at all, just not faster.
     */
    async take() {
      const space = pool.shift();
      topUp();
      if (space) return space;
      return create();
    },

    /** Current pool depth — handy for a status command or logs. */
    depth() {
      return pool.length;
    },

    /** How many refills are in flight right now. */
    pending() {
      return inFlightRefills;
    },
  };
}

/** The pool the bot actually uses. */
const pool = createMeetingPool();

/** Fills the pool at boot. */
export async function initPool() {
  return pool.init();
}

/** Hands out a space, pre-created if possible. */
export async function takeMeeting() {
  return pool.take();
}

/** Current pool depth — handy for a status command or logs. */
export function poolSize() {
  return pool.depth();
}
