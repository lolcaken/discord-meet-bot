/**
 * The meeting pool: pre-created spaces, handed out instantly.
 *
 * The pool is what makes the first /meet after a restart instant instead of
 * costing a Meet-API round trip. It also has the subtle parts: a top-up that
 * must not overshoot, a heal after a failed boot, and an in-flight count so
 * two people asking at once don't mint two extra spaces.
 *
 * The pool is built by a factory, so the tests can drive it with a fake
 * Google API instead of the real one.
 */
import { writeFileSync } from "node:fs";

// The pool imports the Meet API module, which insists on credentials being
// present. The fake API below means none of them are ever used, but the
// module still checks at import time - so they are set first, and the import
// is dynamic so the assignment has actually happened by then.
process.env.GOOGLE_CLIENT_ID ??= "test-client";
process.env.GOOGLE_CLIENT_SECRET ??= "test-secret";
process.env.GOOGLE_REFRESH_TOKEN ??= "test-refresh";

const { createMeetingPool } = await import("../src/meetingPool.js");

const out = [];
const say = (s) => { out.push(s); writeFileSync(new URL("pool-test.txt", import.meta.url), out.join("\n") + "\n", "utf8"); };

let fail = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  say(`  ${ok ? "PASS" : "FAIL"}  ${label.padEnd(56)} got ${JSON.stringify(got)}${ok ? "" : ` want ${JSON.stringify(want)}`}`);
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const quiet = { log: () => {}, logError: () => {}, report: async () => {} };

const space = (n) => ({ name: `spaces/space-${n}`, meetingCode: `code-${n}`, meetingUri: `https://meet.google.com/code-${n}` });

say("=== a fresh pool fills itself ===");
{
  let made = 0;
  const pool = createMeetingPool({
    ...quiet,
    size: 3,
    create: async () => space(++made),
  });

  const depth = await pool.init();
  check("it made the whole pool", made, 3);
  check("and reports that depth", depth, 3);
  check("the pool is that deep", pool.depth(), 3);
}

say("\n=== taking a space hands one out and tops up behind it ===");
{
  let made = 0;
  const pool = createMeetingPool({
    ...quiet,
    size: 2,
    create: async () => space(++made),
  });

  await pool.init();
  // Measured before the await: the replacement is created in the background,
  // so awaiting first would let it land and hide the dip.
  const pending = pool.take();
  check("the pool is one short now", pool.depth(), 1);
  const taken = await pending;
  check("it hands out a pre-created space", taken.name, "spaces/space-1");

  await sleep(20);
  check("and the gap is filled in the background", pool.depth(), 2);
  check("so a replacement was made", made, 3);
}

say("\n=== an empty pool still serves, by creating one ===");
{
  let made = 0;
  const pool = createMeetingPool({
    ...quiet,
    size: 0,
    create: async () => space(++made),
  });

  await pool.init();
  const taken = await pool.take();
  check("it still hands out a link", taken.name, "spaces/space-1");
  check("made on the spot", made, 1);
}

say("\n=== two people asking at once don't over-create ===");
{
  let made = 0;
  const pool = createMeetingPool({
    ...quiet,
    size: 2,
    create: async () => space(++made),
  });

  await pool.init();
  await pool.take();
  await sleep(20); // let the top-up land, so the pool is full again

  const before = made;
  const first = pool.take();
  const second = pool.take();
  const [a, b] = await Promise.all([first, second]);

  check("both callers get a link", [a?.name, b?.name].filter(Boolean).length, 2);
  check("they are different links", a?.name !== b?.name, true);

  await sleep(20);
  // Two background top-ups (the pool was emptied by both takes) plus one
  // on-the-spot create for the caller who found it empty. The in-flight count
  // is what stops the second top-up from also creating two.
  check("the pool never overshot its size", pool.depth() <= 2, true);
  check("and it isn't short either", pool.depth(), 2);
  check("the extra work was bounded", made - before <= 4, true);
}

say("\n=== a failed boot heals itself ===");
{
  let made = 0;
  const pool = createMeetingPool({
    ...quiet,
    size: 2,
    healDelayMs: 5,
    create: async () => {
      made++;
      if (made === 1) throw new Error("connect timeout");
      return space(made);
    },
  });

  const depth = await pool.init();
  check("one of the two failed", depth, 1);
  check("so the pool is short", pool.depth(), 1);

  await sleep(60);
  check("the heal filled it back up", pool.depth(), 2);
}

say("\n=== a pool that keeps failing gives up instead of looping ===");
{
  let made = 0;
  const pool = createMeetingPool({
    ...quiet,
    size: 2,
    healAttempts: 2,
    healDelayMs: 5,
    create: async () => {
      made++;
      throw new Error("nope");
    },
  });

  await pool.init();
  await sleep(80);

  // Two at boot, then two heal attempts of two each.
  check("it stopped trying", made, 6);
  check("and the pool is empty", pool.depth(), 0);
}

say(`\n${fail === 0 ? "ALL PASSED" : fail + " FAILED"}`);
process.exitCode = fail ? 1 : 0;
