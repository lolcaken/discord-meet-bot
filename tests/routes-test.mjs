/**
 * The command routing table.
 *
 * The dispatcher used to be a 435-line if-chain, where a typed command and a
 * slash command of the same name had to be told apart by hand. The subtle
 * case is `meet`: a typed `meet` must post the standing room, while /meet
 * mints a fresh link, even though both are called "meet". If the slash branch
 * were checked first, a typed `meet` would silently start handing out random
 * links - which is exactly the bug this table exists to make impossible.
 */
import { writeFileSync } from "node:fs";
import { routeFor, OWNER_COMMANDS } from "../src/routes.js";

const out = [];
const say = (s) => { out.push(s); writeFileSync(new URL("routes-test.txt", import.meta.url), out.join("\n") + "\n", "utf8"); };

let fail = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  say(`  ${ok ? "PASS" : "FAIL"}  ${label.padEnd(52)} got ${JSON.stringify(got)}${ok ? "" : ` want ${JSON.stringify(want)}`}`);
};

const route = (name, isText = false) => {
  const r = routeFor(name, isText);
  return r ? r.handler : null;
};

say("=== a typed `meet` is the standing room, never a fresh link ===");
check("typed meet", route("meet", true), "room");
check("typed meet gets slot 1", routeFor("meet", true).slot, "1");
check("typed meet2", route("meet2", true), "room");
check("typed meet2 gets slot 2", routeFor("meet2", true).slot, "2");
check("typed meet9", routeFor("meet9", true).slot, "9");
check("typed meet12", routeFor("meet12", true).slot, "12");
check("but /meet mints a fresh one", route("meet"), "meet");
check("and /meet is not a room", routeFor("meet").slot, undefined);

say("\n=== the typed branches that fall through ===");
// A typed `rand` is also a text command, and it must reach the random branch.
check("typed rand falls through to rand", route("rand", true), "rand");
check("typed rand is not a room", routeFor("rand", true).slot, undefined);

say("\n=== `last` is typed-only ===");
check("typed last", route("last", true), "last");
check("typed last has no slot", routeFor("last", true).slot, undefined);

say("\n=== the owner's commands ===");
for (const name of OWNER_COMMANDS) {
  check(`typed ${name}`, route(name, true), "owner");
  check(`slash ${name}`, route(name), "owner");
}
check("there are three of them", OWNER_COMMANDS.length, 3);

say("\n=== the shared commands ===");
check("servers", route("servers"), "servers");
check("typed servers", route("servers", true), "servers");
check("giverole", route("giverole"), "giveRole");
check("typed giverole", route("giverole", true), "giveRole");
check("schedule", route("schedule"), "schedule");
check("end", route("end"), "end");
check("rand", route("rand"), "rand");

say("\n=== `who` works both ways ===");
check("typed who", route("who", true), "who");
check("slash who", route("who"), "who");
check("who is not a standing room", routeFor("who", true).slot, undefined);

say("\n=== nothing else is claimed ===");
check("an unknown command", route("wat"), null);
check("an empty name", route(""), null);
check("no name at all", routeFor(undefined), null);
check("meet1 is not a room", route("meet1", true), null);
check("meets is not a room", route("meets", true), null);
check("a slash-prefixed name", route("/meet"), null);

say(`\n${fail === 0 ? "ALL PASSED" : fail + " FAILED"}`);
process.exitCode = fail ? 1 : 0;
