/**
 * The `who` command: who is in the call right now.
 *
 * The live counter on the meeting message already names the people, but that
 * means looking at the message. This answers in the channel instead.
 *
 * The names come from Google - the API has no Discord name and no email - so
 * they are the name on someone's Google account, and anyone who joined
 * without signing in is "Anon".
 */
import { writeFileSync } from "node:fs";
import { mkdtempSync, rmSync, writeFileSync as wf, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const tmp = mkdtempSync(path.join(tmpdir(), "meetbot-who-"));
process.env.DATA_DIR = tmp;

process.env.GOOGLE_CLIENT_ID ??= "test-client";
process.env.GOOGLE_CLIENT_SECRET ??= "test-secret";
process.env.GOOGLE_REFRESH_TOKEN ??= "test-refresh";

const out = [];
const say = (s) => { out.push(s); writeFileSync(new URL("who-test.txt", import.meta.url), out.join("\n") + "\n", "utf8"); };

let fail = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  say(`  ${ok ? "PASS" : "FAIL"}  ${label.padEnd(54)} got ${JSON.stringify(got)}${ok ? "" : ` want ${JSON.stringify(want)}`}`);
};

const alice = { signedinUser: { user: "users/1", displayName: "Alice Smith" } };
const bob = { signedinUser: { user: "users/2", displayName: "Bob Jones" } };
const anon = { anonymousUser: { displayName: "" } };

const GUILD = "111111111111111111";
const SPACE = "spaces/live-one";
const CODE = "abc-defg-hij";

// A server with one live meeting recorded.
mkdirSync(path.join(tmp, "guilds", GUILD), { recursive: true });
wf(
  path.join(tmp, "guilds", GUILD, "spaces.json"),
  JSON.stringify([
    { name: SPACE, code: CODE, uri: `https://meet.google.com/${CODE}`, channelId: "chan-A", requestedBy: "owner" },
  ]),
  "utf8"
);

const { handleWho } = await import("../src/commands/who.js");

const makeInteraction = (channelId = "chan-A") => {
  const replies = [];
  return {
    replies,
    interaction: {
      commandName: "who",
      user: { id: "123456789012345678", username: "someone" },
      guildId: GUILD,
      channelId,
      guild: { id: GUILD, name: "Test Guild" },
      channel: { name: "general" },
      isTextCommand: false,
      deferred: false,
      replied: false,
      async reply(payload) { replies.push(payload); return { content: String(payload) }; },
      async editReply(payload) { replies.push(payload); return { content: String(payload) }; },
    },
  };
};

const live = (participants) => ({
  kind: "live",
  count: participants.length,
  participants,
  conferenceRecord: "conferenceRecords/abc",
});

say("=== the command names the people in the call ===");
{
  const m = makeInteraction();
  await handleWho(m.interaction, { inspect: async () => live([alice, bob]) });
  check("it replied", m.replies.length, 1);
  const body = String(m.replies[0] ?? "");
  check("it names Alice", body.includes("Alice"), true);
  check("it names Bob", body.includes("Bob"), true);
  check("it says how many", body.includes("2"), true);
  check("it shows the link", body.includes(`https://meet.google.com/${CODE}`), true);
}

say("\n=== an anonymous joiner is Anon ===");
{
  const m = makeInteraction("chan-B");
  await handleWho(m.interaction, { inspect: async () => live([alice, anon]) });
  const body = String(m.replies[0] ?? "");
  check("it names Alice", body.includes("Alice"), true);
  check("it calls the other one Anon", body.includes("Anon"), true);
}

say("\n=== when nobody is in a call ===");
{
  const m = makeInteraction("chan-C");
  await handleWho(m.interaction, {
    inspect: async () => ({ kind: "empty", count: 0, participants: [], conferenceRecord: null }),
  });
  check("it replied", m.replies.length, 1);
  const body = String(m.replies[0] ?? "");
  check("it says so in plain words", /nobody/i.test(body), true);
  check("it does not claim anyone is there", body.includes("Alice"), false);
}

say("\n=== asking twice in a row is throttled ===");
{
  const m = makeInteraction("chan-D");
  await handleWho(m.interaction, { inspect: async () => live([alice]) });
  check("the first ask works", String(m.replies[0] ?? "").includes("Alice"), true);

  const second = makeInteraction("chan-D");
  let scanned = false;
  await handleWho(second.interaction, {
    inspect: async () => { scanned = true; return live([alice]); },
  });
  check("the second ask is refused", second.replies.length, 1);
  check("it says how long to wait", /second/i.test(String(second.replies[0] ?? "")), true);
  check("it did not scan again", scanned, false);
}

say("\n=== a DM has no server to look in ===");
{
  const m = makeInteraction("chan-E");
  m.interaction.guildId = null;
  let called = false;
  await handleWho(m.interaction, { inspect: async () => { called = true; return live([alice]); } });
  check("it replied", m.replies.length, 1);
  check("it did not go looking", called, false);
  check("it explained why", /server/i.test(String(m.replies[0] ?? "")), true);
}

say(`\n${fail === 0 ? "ALL PASSED" : fail + " FAILED"}`);
rmSync(tmp, { recursive: true, force: true });
process.exitCode = fail ? 1 : 0;
