/**
 * The `who` command: who is in the call right now.
 *
 * The live counter on the meeting message already names the people, but that
 * means looking at the message. This answers in the channel instead.
 *
 * The answer comes from the Meet API's own record of the account's calls,
 * not from the bot's memory of the links it handed out. That matters: the
 * memory is per-server and lives on disk, so a redeploy that wipes the data
 * folder used to leave the bot saying "nobody's in a call" while the call was
 * still live and full.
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
  const detail = ok ? "" : ` want ${JSON.stringify(want)}`;
  say(`  ${ok ? "PASS" : "FAIL"}  ${label.padEnd(54)} got ${JSON.stringify(got)}${detail}`);
};

const alice = { signedinUser: { user: "users/1", displayName: "Alice Smith" } };
const bob = { signedinUser: { user: "users/2", displayName: "Bob Jones" } };
const anon = { anonymousUser: { displayName: "" } };

const GUILD = "111111111111111111";
const SPACE = "spaces/live-one";
const CODE = "abc-defg-hij";

// A server with one standing room and one handed-out link.
mkdirSync(path.join(tmp, "guilds", GUILD), { recursive: true });
wf(
  path.join(tmp, "guilds", GUILD, "rooms.json"),
  JSON.stringify({ 1: CODE }),
  "utf8"
);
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

/** A conference record, as the API hands it back. */
const record = (space, over = {}) => ({
  name: `conferenceRecords/${space}`,
  space,
  startTime: "2026-10-20T14:27:07.722Z",
  endTime: null,
  ...over,
});

/** A space with people in it. */
const liveSpace = (space, participants) => ({
  kind: "live",
  count: participants.length,
  participants,
  conferenceRecord: `conferenceRecords/${space}`,
  space: {
    name: space,
    meetingCode: space === SPACE ? CODE : "other-code",
    meetingUri: `https://meet.google.com/${space === SPACE ? CODE : "other-code"}`,
  },
});

const emptySpace = (space) => ({
  kind: "empty",
  count: 0,
  participants: [],
  conferenceRecord: null,
  space: { name: space, meetingCode: "x", meetingUri: "https://meet.google.com/x" },
});

say("=== the command names the people in the call ===");
{
  const m = makeInteraction();
  await handleWho(m.interaction, {
    listRecords: async () => [record(SPACE)],
    inspect: async () => liveSpace(SPACE, [alice, bob]),
  });
  check("it replied", m.replies.length, 1);
  const body = String(m.replies[0] ?? "");
  check("it names Alice", body.includes("Alice"), true);
  check("it names Bob", body.includes("Bob"), true);
  check("it says how many", body.includes("2"), true);
  check("it shows the link", body.includes(`https://meet.google.com/${CODE}`), true);
  check("it does not say 'another server'", /another server/i.test(body), false);
}

say("\n=== it finds a call the bot has no memory of ===");
{
  // The bot's own list of links is empty - after a redeploy, or because the
  // call was started somewhere else. The API still knows about it.
  const m = makeInteraction("chan-B");
  await handleWho(m.interaction, {
    listRecords: async () => [record("spaces/forgotten")],
    inspect: async () => liveSpace("spaces/forgotten", [alice]),
  });
  check("it replied", m.replies.length, 1);
  const body = String(m.replies[0] ?? "");
  check("it names the person", body.includes("Alice"), true);
  check("it shows the link", body.includes("https://meet.google.com/other-code"), true);
  check("it says the call is elsewhere", /another server/i.test(body), true);
}

say("\n=== an anonymous joiner is Anon ===");
{
  const m = makeInteraction("chan-C");
  await handleWho(m.interaction, {
    listRecords: async () => [record(SPACE)],
    inspect: async () => liveSpace(SPACE, [alice, anon]),
  });
  const body = String(m.replies[0] ?? "");
  check("it names Alice", body.includes("Alice"), true);
  check("it calls the other one Anon", body.includes("Anon"), true);
}

say("\n=== when nobody is in a call ===");
{
  const m = makeInteraction("chan-D");
  await handleWho(m.interaction, {
    listRecords: async () => [record(SPACE)],
    inspect: async () => emptySpace(SPACE),
  });
  check("it replied", m.replies.length, 1);
  const body = String(m.replies[0] ?? "");
  check("it says so in plain words", /nobody/i.test(body), true);
  check("it does not claim anyone is there", body.includes("Alice"), false);
}

say("\n=== when the API could not be read ===");
{
  // This is the case that used to say "nobody's in a call" when the truth was
  // that the bot could not check.
  const m = makeInteraction("chan-E");
  await handleWho(m.interaction, {
    listRecords: async () => [record(SPACE), record("spaces/other")],
    inspect: async () => { throw new Error("Google Meet API error (429): slow down"); },
  });
  check("it replied", m.replies.length, 1);
  const body = String(m.replies[0] ?? "");
  check("it admits it could not check", /couldn'?t/i.test(body), true);
  check("it does not claim nobody is there", /nobody/i.test(body), false);
}

say("\n=== asking twice in a row is throttled ===");
{
  const m = makeInteraction("chan-F");
  await handleWho(m.interaction, {
    listRecords: async () => [record(SPACE)],
    inspect: async () => liveSpace(SPACE, [alice]),
  });
  check("the first ask works", String(m.replies[0] ?? "").includes("Alice"), true);

  const second = makeInteraction("chan-F");
  let scanned = false;
  await handleWho(second.interaction, {
    listRecords: async () => { scanned = true; return [record(SPACE)]; },
    inspect: async () => liveSpace(SPACE, [alice]),
  });
  check("the second ask is refused", second.replies.length, 1);
  check("it says how long to wait", /second/i.test(String(second.replies[0] ?? "")), true);
  check("it did not scan again", scanned, false);
}

say("\n=== a DM has no server to look in ===");
{
  const m = makeInteraction("chan-G");
  m.interaction.guildId = null;
  let called = false;
  await handleWho(m.interaction, {
    listRecords: async () => { called = true; return []; },
    inspect: async () => liveSpace(SPACE, [alice]),
  });
  check("it replied", m.replies.length, 1);
  check("it did not go looking", called, false);
  check("it explained why", /server/i.test(String(m.replies[0] ?? "")), true);
}

say(`\n${fail === 0 ? "ALL PASSED" : fail + " FAILED"}`);
rmSync(tmp, { recursive: true, force: true });
process.exitCode = fail ? 1 : 0;
