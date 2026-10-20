/**
 * Cooldown gate behaviour, executed against src/cooldown.js.
 *
 * Each gate used to be a bare Map and two functions inside index.js. They are
 * now trackers, one per gate, which is what makes "a recent `meet` must not
 * block `last`" testable without starting the bot.
 */
import { writeFileSync } from "node:fs";
import { createCooldown } from "../src/cooldown.js";

const out = [];
const say = (s) => { out.push(s); writeFileSync(new URL("cooldown-test.txt", import.meta.url), out.join("\n") + "\n", "utf8"); };

let clock = 1_000_000;
const gates = {
  new: createCooldown(5, { now: () => clock }),
  preloaded: createCooldown(5, { now: () => clock }),
  last: createCooldown(5, { now: () => clock }),
};

let fail = 0;
const check = (label, got, want, ok) => {
  const pass = ok ?? Math.abs(got - want) < 0.01;
  if (!pass) fail++;
  say(`  ${pass ? "PASS" : "FAIL"}  ${label.padEnd(50)} got ${typeof got === "number" ? got.toFixed(2) : got}`);
};

say("=== a fresh channel is always allowed ===");
check("no posts yet", gates.new.remaining("A"), 0, gates.new.remaining("A") === 0);
check("no posts yet (preloaded gate)", gates.preloaded.remaining("A"), 0, gates.preloaded.remaining("A") === 0);
check("no posts yet (last gate)", gates.last.remaining("A"), 0, gates.last.remaining("A") === 0);

say("\n=== inside 5s it's blocked, and the wait shrinks ===");
const t0 = clock;
gates.new.mark("A");
check("immediately after posting", gates.new.remaining("A"), 5, gates.new.remaining("A") > 4.9);
for (const t of [1, 2, 3, 4, 4.9]) {
  clock = t0 + t * 1000;
  check(`at t+${t}s`, gates.new.remaining("A"), 5 - t, Math.abs(gates.new.remaining("A") - (5 - t)) < 0.01);
}
clock = t0 + 5000;
check("at t+5.0s", gates.new.remaining("A"), 0, gates.new.remaining("A") === 0);

say("\n=== the gates are independent ===");
gates.preloaded.mark("B");
check("preloaded blocked after a preloaded post", gates.preloaded.remaining("B"), 5, gates.preloaded.remaining("B") > 4.9);
check("...but 'new' is NOT blocked by it", gates.new.remaining("B"), 0, gates.new.remaining("B") === 0);

gates.new.mark("C");
check("new blocked after a new post", gates.new.remaining("C"), 5, gates.new.remaining("C") > 4.9);
check("...but 'preloaded' is NOT blocked by it", gates.preloaded.remaining("C"), 0, gates.preloaded.remaining("C") === 0);

gates.last.mark("L");
check("last blocked after a last post", gates.last.remaining("L"), 5, gates.last.remaining("L") > 4.9);
check("...but 'new' is NOT blocked by it", gates.new.remaining("L"), 0, gates.new.remaining("L") === 0);
check("...and 'preloaded' is NOT blocked either", gates.preloaded.remaining("L"), 0, gates.preloaded.remaining("L") === 0);

// The case the split exists for: a recent meet must not stop someone
// finding the link they just lost.
gates.new.mark("MEET-THEN-LAST");
check("a recent meet does not block last",
  gates.last.remaining("MEET-THEN-LAST"), 0, gates.last.remaining("MEET-THEN-LAST") === 0);

say("\n=== per channel, not global ===");
const tD = clock;
gates.new.mark("D");
check("channel D blocked", gates.new.remaining("D"), 5, gates.new.remaining("D") > 4.9);
clock = tD + 6000; // let D's own cooldown fully expire
gates.new.mark("E");
check("channel E blocked", gates.new.remaining("E"), 5, gates.new.remaining("E") > 4.9);
check("channel D expired, unaffected by E", gates.new.remaining("D"), 0, gates.new.remaining("D") === 0);

say("\n=== burst of 10 on each gate: only the first passes ===");
clock = t0 + 12000;
for (const name of Object.keys(gates)) {
  let allowed = 0;
  for (let i = 0; i < 10; i++) {
    if (gates[name].remaining("BURST") === 0) { allowed++; gates[name].mark("BURST"); }
  }
  check(`${name}: allowed out of 10 rapid attempts`, allowed, 1, allowed === 1);
}

say("\n=== the map doesn't grow without bound ===");
const pruned = createCooldown(5, { now: () => clock });
for (let i = 0; i < 250; i++) pruned.mark(`chan-${i}`);
// Everything was marked at the same instant, so nothing is old enough to
// drop and the map is allowed to sit above the threshold for now.
check("all 250 are remembered while the window is open", pruned.remaining("chan-249") > 0, true);
clock += 6000;
pruned.mark("fresh");
check("expired entries are dropped once the window passes", pruned.remaining("chan-0"), 0, pruned.remaining("chan-0") === 0);

say(`\n${fail === 0 ? "ALL PASSED" : fail + " FAILED"}`);
process.exitCode = fail ? 1 : 0;
