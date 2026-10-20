/**
 * Long-lived sweeps must not die silently.
 *
 * A `setInterval` whose promise rejects keeps the process alive (the global
 * handler catches it) but the sweep itself stops running, and nothing says so.
 * That is how scheduled meetings would quietly stop firing.
 */
import { writeFileSync } from "node:fs";
import { every } from "../src/timers.js";

const out = [];
const say = (s) => { out.push(s); writeFileSync(new URL("timers-test.txt", import.meta.url), out.join("\n") + "\n", "utf8"); };

let fail = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  say(`  ${ok ? "PASS" : "FAIL"}  ${label.padEnd(56)} got ${JSON.stringify(got)}${ok ? "" : ` want ${JSON.stringify(want)}`}`);
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

say("=== a failing sweep is reported and keeps running ===");
let calls = 0;
const errors = [];
const timer = every(
  10,
  "Test sweep",
  async () => {
    calls++;
    if (calls === 1) throw new Error("boom");
  },
  { onError: (label, err) => errors.push([label, err.message]) }
);

await sleep(70);
clearInterval(timer);

check("the failure is reported", errors[0], ["Test sweep", "boom"]);
check("it is reported only once", errors.length, 1);
check("the sweep kept running", calls >= 3, true);

say("\n=== a synchronous throw is caught too ===");
const syncErrors = [];
const syncTimer = every(
  10,
  "Sync sweep",
  () => { throw new Error("sync boom"); },
  { onError: (label, err) => syncErrors.push(err.message) }
);

await sleep(35);
clearInterval(syncTimer);

check("a sync throw is reported", syncErrors[0], "sync boom");
check("and it doesn't kill the interval", syncErrors.length >= 2, true);

say("\n=== without onError it still reports, and still doesn't crash ===");
let logged = null;
const realError = console.error;
console.error = (...args) => { logged = args; };
const defaultTimer = every(10, "Default sweep", () => { throw new Error("default boom"); });
await sleep(35);
clearInterval(defaultTimer);
console.error = realError;

check("the default handler names the sweep", String(logged?.[0] ?? "").includes("Default sweep"), true);

say("\n=== clearInterval really stops it ===");
let afterClear = 0;
const stopped = every(10, "Stopped", () => { afterClear++; }, { onError: () => {} });
await sleep(30);
clearInterval(stopped);
const countAtClear = afterClear;
await sleep(40);
check("no further runs after clear", afterClear, countAtClear);

say(`\n${fail === 0 ? "ALL PASSED" : fail + " FAILED"}`);
process.exitCode = fail ? 1 : 0;
