/**
 * The `last` command: re-post the call that has people in it.
 *
 * It used to look for the meeting in the bot's own list of links it had
 * handed out. That list is per-server and lives on disk, so a redeploy that
 * wiped the data folder left the bot saying "No people active rn lol" while
 * the call was still live and full.
 *
 * The answer now comes from the Meet API's own record of the account's calls,
 * restricted to this server's own meeting codes. A call in another server is
 * `globallast`'s business and must never be posted by `last`.
 */
import { writeFileSync } from "node:fs";
import { mkdtempSync, rmSync, writeFileSync as wf, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const tmp = mkdtempSync(path.join(tmpdir(), "meetbot-last-"));
process.env.DATA_DIR = tmp;

process.env.GOOGLE_CLIENT_ID ??= "test-client";
process.env.GOOGLE_CLIENT_SECRET ??= "test-secret";
process.env.GOOGLE_REFRESH_TOKEN ??= "test-refresh";

const out = [];
const say = (s) => { out.push(s); writeFileSync(new URL("last-command-test.txt", import.meta.url), out.join("\n") + "\n", "utf8"); };

let fail = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  const detail = ok ? "" : ` want ${JSON.stringify(want)}`;
  say(`  ${ok ? "PASS" : "FAIL"}  ${label.padEnd(54)} got ${JSON.stringify(got)}${detail}`);
};

const alice = { signedinUser: { user: "users/1", displayName: "Alice Smith" } };
const bob = { signedinUser: { user: "users/2", displayName: "Bob Jones" } };

const GUILD = "111111111111111111";
const SPACE = "spaces/live-one";
const CODE = "abc-defg-hij";

mkdirSync(path.join(tmp, "guilds", GUILD), { recursive: true });
wf(path.join(tmp, "guilds", GUILD, "rooms.json"), JSON.stringify({ 1: CODE }), "utf8");
wf(
  path.join(tmp, "guilds", GUILD, "spaces.json"),
  JSON.stringify([
    { name: SPACE, code: CODE, uri: `https://meet.google.com/${CODE}`, channelId: "chan-A", requestedBy: "owner" },
  ]),
  "utf8"
);

const { handleLast } = await import("../src/commands/last.js");

const makeInteraction = (channelId = "chan-A") => {
  const replies = [];
  return {
    replies,
    interaction: {
      commandName: "last",
      user: { id: "123456789012345678", username: "someone" },
      guildId: GUILD,
      channelId,
      guild: { id: GUILD, name: "Test Guild" },
      channel: { name: "general" },
      isTextCommand: true,
      deferred: false,
      replied: false,
      async reply(payload) { replies.push(payload); return { content: String(payload), id: "m1" }; },
      async editReply(payload) { replies.push(payload); return { content: String(payload), id: "m1" }; },
    },
  };
};

const record = (space, over = {}) => ({
  name: `conferenceRecords/${space}`,
  space,
  startTime: "2026-10-20T14:27:07.722Z",
  endTime: null,
  ...over,
});

const liveSpace = (space, participants, code) => ({
  kind: "live",
  count: participants.length,
  participants,
  conferenceRecord: `conferenceRecords/${space}`,
  space: {
    name: space,
    meetingCode: code,
    meetingUri: `https://meet.google.com/${code}`,
  },
});

const emptySpace = (space) => ({
  kind: "empty",
  count: 0,
  participants: [],
  conferenceRecord: null,
  space: { name: space, meetingCode: "x", meetingUri: "https://meet.google.com/x" },
});

say("=== it re-posts the call that has people in it ===");
{
  const m = makeInteraction();
  await handleLast(m.interaction, {
    listRecords: async () => [record(SPACE)],
    inspect: async () => liveSpace(SPACE, [alice, bob], CODE),
  });
  check("it replied", m.replies.length, 1);
  const body = String(m.replies[0]?.content ?? m.replies[0] ?? "");
  check("it posts the link", body.includes(`https://meet.google.com/${CODE}`), true);
  check("it marks it as a repost", body.includes("- latest -"), true);
  check("it says it's from this server", /another server/i.test(body), false);
}

say("\n=== a call in another server is never revealed ===");
{
  const m = makeInteraction("chan-B");
  await handleLast(m.interaction, {
    listRecords: async () => [record("spaces/forgotten")],
    inspect: async () => liveSpace("spaces/forgotten", [alice], "other-code"),
  });
  check("it replied", m.replies.length, 1);
  const body = String(m.replies[0]?.content ?? m.replies[0] ?? "");
  check("it does not post the other server's link", body.includes("other-code"), false);
  check("it does not mention another server", /another server/i.test(body), false);
  check("it says nobody is active here", /no people active/i.test(body), true);
}

say("\n=== it skips another server's call and finds this server's ===");
{
  // A fresh channel: `last` has a per-channel gate, and reusing the one above
  // would be throttled before the scan ever runs.
  const m = makeInteraction("chan-B2");
  const seen = [];
  await handleLast(m.interaction, {
    listRecords: async () => [record("spaces/other"), record(SPACE)],
    inspect: async (entry) => {
      seen.push(entry.name);
      return entry.name === "spaces/other"
        ? liveSpace("spaces/other", [alice], "other-code")
        : liveSpace(SPACE, [bob], CODE);
    },
  });
  check("it looked past the other server's call", seen, ["spaces/other", SPACE]);
  const body = String(m.replies[0]?.content ?? m.replies[0] ?? "");
  check("it posts this server's link", body.includes(`https://meet.google.com/${CODE}`), true);
  check("it never posts the other server's link", body.includes("other-code"), false);
}

say("\n=== when nobody is in a call ===");
{
  const m = makeInteraction("chan-C");
  await handleLast(m.interaction, {
    listRecords: async () => [record(SPACE)],
    inspect: async () => emptySpace(SPACE),
  });
  check("it replied", m.replies.length, 1);
  const body = String(m.replies[0]?.content ?? m.replies[0] ?? "");
  check("it says so in plain words", /no people active/i.test(body), true);
}

say("\n=== when the API could not be read ===");
{
  const m = makeInteraction("chan-D");
  await handleLast(m.interaction, {
    listRecords: async () => [record(SPACE), record("spaces/other")],
    inspect: async () => { throw new Error("Google Meet API error (429): slow down"); },
  });
  check("it replied", m.replies.length, 1);
  const body = String(m.replies[0]?.content ?? m.replies[0] ?? "");
  check("it admits it could not check", /couldn'?t/i.test(body), true);
  check("it does not claim nobody is there", /no people active/i.test(body), false);
}

say(`\n${fail === 0 ? "ALL PASSED" : fail + " FAILED"}`);
rmSync(tmp, { recursive: true, force: true });
process.exitCode = fail ? 1 : 0;
