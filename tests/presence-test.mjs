/**
 * The live line under a meeting link.
 *
 * It used to be a bare count. Now it names the people in the call, which is
 * the whole point of the feature: the number was already being fetched and
 * thrown away.
 *
 * Two shapes of participant come back from the API - one signed in to Google,
 * one not - and the names come from Google's own account, so there is no
 * Discord name to show and no email either.
 */
import { writeFileSync } from "node:fs";
import { renderPresence, displayNameOf, ANON_NAME, MAX_NAMES } from "../src/presence.js";

const out = [];
const say = (s) => { out.push(s); writeFileSync(new URL("presence-test.txt", import.meta.url), out.join("\n") + "\n", "utf8"); };

let fail = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  say(`  ${ok ? "PASS" : "FAIL"}  ${label.padEnd(52)} got ${JSON.stringify(got)}${ok ? "" : ` want ${JSON.stringify(want)}`}`);
};

/** A participant who signed in to Google. */
const signedIn = (name) => ({ signedinUser: { user: "users/1", displayName: name } });
/** A participant who joined without signing in. */
const anonymous = () => ({ anonymousUser: { displayName: "" } });
/** A participant who dialled in. */
const phone = (name) => ({ phoneUser: { displayName: name } });

say("=== the name of a participant ===");
check("a signed-in user shows their display name", displayNameOf(signedIn("Alice Smith")), "Alice");
check("an anonymous user is Anon", displayNameOf(anonymous()), ANON_NAME);
check("a phone user shows their name", displayNameOf(phone("Bob Jones")), "Bob");
check("an empty display name is Anon", displayNameOf({ signedinUser: { displayName: "" } }), ANON_NAME);
check("a participant with nothing is Anon", displayNameOf({}), ANON_NAME);
check("a full name is trimmed", displayNameOf(signedIn("  Carol  ")), "Carol");

say("\n=== the live line ===");
check("an empty call", renderPresence([]), "👤 0");
check("one person", renderPresence([signedIn("Alice")]), "👤 1 · Alice");
check("three people", renderPresence([signedIn("Alice"), signedIn("Bob"), signedIn("Charlie")]),
  "👤 3 · Alice, Bob, Charlie");

say("\n=== people who did not sign in ===");
check("one anonymous among two named",
  renderPresence([signedIn("Alice"), signedIn("Bob"), anonymous()]),
  "👤 3 · Alice, Bob, Anon");
check("two anonymous among one named",
  renderPresence([signedIn("Alice"), anonymous(), anonymous()]),
  "👤 3 · Alice, Anon, Anon");
check("all anonymous",
  renderPresence([anonymous(), anonymous()]),
  "👤 2 · Anon, Anon");

say("\n=== a long call gets truncated ===");
check("the cap is five", MAX_NAMES, 5);
const six = ["A", "B", "C", "D", "E", "F"].map((n) => signedIn(n));
check("six people shows five and a count",
  renderPresence(six), "👤 6 · A, B, C, D, E +1 more");
check("exactly five shows all of them",
  renderPresence(six.slice(0, 5)), "👤 5 · A, B, C, D, E");
const ten = Array.from({ length: 10 }, (_, i) => signedIn(`P${i}`));
check("ten people shows five and five more",
  renderPresence(ten), "👤 10 · P0, P1, P2, P3, P4 +5 more");

say("\n=== anonymous people count towards the cap ===");
const mixed = [signedIn("A"), signedIn("B"), signedIn("C"), anonymous(), anonymous(), anonymous()];
check("the cap counts everyone, not just the named",
  renderPresence(mixed), "👤 6 · A, B, C, Anon, Anon +1 more");

say("\n=== the count is always the real number ===");
check("the count is everyone, named and not",
  renderPresence([signedIn("A"), anonymous(), anonymous(), anonymous(), anonymous(), anonymous(), anonymous()]),
  "👤 7 · A, Anon, Anon, Anon, Anon +2 more");

say("\n=== with the names switched off ===");
// The feature can be turned off in config.json, and then the counter goes
// back to being just a number - the way it was before the names existed.
check("a plain count", renderPresence([signedIn("Alice"), signedIn("Bob")], { names: false }), "👤 2");
check("an empty call is still empty", renderPresence([], { names: false }), "👤 0");
check("anonymous people are still counted", renderPresence([anonymous(), anonymous()], { names: false }), "👤 2");
check("the count is right even with more people than the cap",
  renderPresence(Array.from({ length: 9 }, () => signedIn("X")), { names: false }), "👤 9");

say(`\n${fail === 0 ? "ALL PASSED" : fail + " FAILED"}`);
process.exitCode = fail ? 1 : 0;
