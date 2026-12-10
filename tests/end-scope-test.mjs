/**
 * `/end code:` must stay inside its own server. An explicit code used to
 * resolve any space the bot's account owned — including another server's
 * live call — because scoping only applied to the no-code path.
 */
import { writeFileSync } from "node:fs";

process.env.GOOGLE_CLIENT_ID ??= "test-client";
process.env.GOOGLE_CLIENT_SECRET ??= "test-secret";
process.env.GOOGLE_REFRESH_TOKEN ??= "test-refresh";

const out = [];
const say = (s) => { out.push(s); writeFileSync(new URL("end-scope-test.txt", import.meta.url), out.join("\n") + "\n", "utf8"); };

let fail = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  say(`  ${ok ? "PASS" : "FAIL"}  ${label.padEnd(54)} got ${JSON.stringify(got)}${ok ? "" : ` want ${JSON.stringify(want)}`}`);
};

const { resolveSpace } = await import("../src/commands/end.js");

const ixFor = (code) => ({
  guildId: "1550540829112795187",
  channelId: "chan-1",
  user: { id: "1550540829112795301" },
  options: { getString: (k) => (k === "code" ? code : null) },
});

say("=== explicit codes are scoped to this server ===");
{
  let fetched = [];
  const deps = {
    codesFor: async () => ["aaa-bbbb-ccc", "ddd-eeee-fff"],
    fetchSpace: async (name) => { fetched.push(name); return { name: "spaces/CANONICAL", meetingUri: "https://meet.google.com/aaa-bbbb-ccc" }; },
  };

  const foreign = await resolveSpace(ixFor("zzz-yyyy-xxx"), deps);
  check("a foreign code resolves to nothing", foreign, null);
  check("and never costs an API call", fetched, []);

  const own = await resolveSpace(ixFor("AAA-BBBB-CCC"), deps);
  check("an own code resolves (case-insensitive)", own?.code, "aaa-bbbb-ccc");
  check("via the canonical name lookup", fetched, ["spaces/aaa-bbbb-ccc"]);
  check("with the canonical space name", own?.name, "spaces/CANONICAL");

  const junk = await resolveSpace(ixFor("not-a-code"), deps);
  check("a non-code string resolves to nothing", junk, null);
  check("still no extra API call", fetched.length, 1);
}

say(`\n${fail === 0 ? "ALL PASSED" : fail + " FAILED"}`);
process.exitCode = fail ? 1 : 0;
