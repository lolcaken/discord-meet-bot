/**
 * When the live participant counter should stop polling.
 *
 * It used to poll every 15 seconds for two hours, no matter what - 480
 * Google calls per posted meeting, and it kept going for two hours after the
 * last person left. It now stops once the call has been empty for a few polls.
 *
 * The grace period is the subtle part, and the reason this is a separate
 * decision from the timer: a link posted a minute ago has nobody in it yet,
 * so "three empty polls" must not mean "stop 45 seconds after posting".
 */
import { writeFileSync } from "node:fs";
import {
  shouldStopWatching,
  PARTICIPANT_GRACE_MS,
  PARTICIPANT_IDLE_POLLS,
  PARTICIPANT_WATCH_MS,
} from "../src/participantWatch.js";

const out = [];
const say = (s) => { out.push(s); writeFileSync(new URL("participant-watch-test.txt", import.meta.url), out.join("\n") + "\n", "utf8"); };

let fail = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  say(`  ${ok ? "PASS" : "FAIL"}  ${label.padEnd(56)} got ${JSON.stringify(got)}${ok ? "" : ` want ${JSON.stringify(want)}`}`);
};

const at = (elapsedMs, consecutiveZero) =>
  shouldStopWatching({ elapsedMs, consecutiveZero });

say("=== the shapes of the rule ===");
check("grace is ten minutes", PARTICIPANT_GRACE_MS, 10 * 60 * 1000);
check("three empty polls is the idle mark", PARTICIPANT_IDLE_POLLS, 3);
check("the hard cap is still two hours", PARTICIPANT_WATCH_MS, 2 * 60 * 60 * 1000);

say("\n=== a freshly posted link is never stopped early ===");
// This is the case that would have broken a naive "three zeros -> stop":
// the link goes up, nobody has joined yet, and 45 seconds later the counter
// would freeze at zero for the rest of the call.
check("0s, five empty polls", at(0, 5), false);
check("1 minute, five empty polls", at(60_000, 5), false);
check("just before the grace ends", at(PARTICIPANT_GRACE_MS - 1, 99), false);

say("\n=== after the grace, an empty call stops ===");
check("at the grace mark, three empty polls", at(PARTICIPANT_GRACE_MS, 3), true);
check("at the grace mark, two empty polls", at(PARTICIPANT_GRACE_MS, 2), false);
check("half an hour in, three empty polls", at(30 * 60_000, 3), true);

say("\n=== but a call with people in it keeps going ===");
check("someone is still in it", at(30 * 60_000, 0), false);
check("people just left", at(30 * 60_000, 1), false);

say("\n=== the hard cap wins regardless ===");
check("two hours with a full call", at(PARTICIPANT_WATCH_MS, 0), true);
check("one second before the cap", at(PARTICIPANT_WATCH_MS - 1000, 0), false);

say("\n=== callers may override the numbers ===");
check("a shorter grace is honoured",
  shouldStopWatching({ elapsedMs: 1000, consecutiveZero: 3, graceMs: 500 }), true);
check("a higher idle mark is honoured",
  shouldStopWatching({ elapsedMs: 30 * 60_000, consecutiveZero: 3, idlePolls: 5 }), false);

say(`\n${fail === 0 ? "ALL PASSED" : fail + " FAILED"}`);
process.exitCode = fail ? 1 : 0;
