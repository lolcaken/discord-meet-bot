/**
 * The live counter on a posted meeting.
 *
 * It used to edit the message with a bare number, even though it had the
 * whole participant list in its hand - it fetched them and threw them away.
 * Now it names the people who are in the call.
 *
 * The watcher runs on a timer, so the test drives it with a short interval
 * and a fake Meet API rather than waiting fifteen seconds for the real one.
 */
import { writeFileSync } from "node:fs";

// The import chain reaches googleMeet.js, which insists on credentials being
// present. The fake ones are never used - the test injects its own inspect.
process.env.GOOGLE_CLIENT_ID ??= "test-client";
process.env.GOOGLE_CLIENT_SECRET ??= "test-secret";
process.env.GOOGLE_REFRESH_TOKEN ??= "test-refresh";

const { watchParticipants, activeWatchCount } = await import("../src/watchParticipants.js");

const out = [];
const say = (s) => { out.push(s); writeFileSync(new URL("watcher-test.txt", import.meta.url), out.join("\n") + "\n", "utf8"); };

let fail = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  say(`  ${ok ? "PASS" : "FAIL"}  ${label.padEnd(56)} got ${JSON.stringify(got)}${ok ? "" : ` want ${JSON.stringify(want)}`}`);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const alice = { signedinUser: { user: "users/1", displayName: "Alice Smith" } };
const bob = { signedinUser: { user: "users/2", displayName: "Bob Jones" } };
const anon = { anonymousUser: { displayName: "" } };

const BASE = "@everyone join meet!!\nhttps://meet.google.com/abc-defg-hij";

/** A message that records every edit. */
const makeMessage = () => {
  const edits = [];
  return {
    edits,
    message: {
      id: "msg-1",
      channelId: "chan-A",
      content: BASE,
      async edit({ content }) {
        edits.push(content);
        this.content = content;
      },
    },
  };
};

const liveResult = (participants) => ({
  kind: "live",
  count: participants.length,
  participants,
  conferenceRecord: "conferenceRecords/abc",
});

say("=== the counter names the people in the call ===");
{
  const m = makeMessage();
  const watcher = watchParticipants(m.message, "spaces/abc", {
    intervalMs: 5,
    inspect: async () => liveResult([alice, bob]),
  });
  await sleep(30);
  watcher.stop();

  check("the message was edited", m.edits.length > 0, true);
  check("the edit keeps the original post", m.edits[0].startsWith(BASE), true);
  check("the edit adds the count", m.edits[0].includes("2"), true);
  check("the edit names Alice", m.edits[0].includes("Alice"), true);
  check("the edit names Bob", m.edits[0].includes("Bob"), true);
  check("the edit is one line below the post", m.edits[0].split("\n").length, 3);
}

say("\n=== the counter follows the room ===");
{
  const m = makeMessage();
  let who = [alice];
  const watcher = watchParticipants(m.message, "spaces/abc", {
    intervalMs: 5,
    inspect: async () => liveResult(who),
  });
  await sleep(30);
  who = [alice, bob, anon];
  await sleep(30);
  watcher.stop();

  check("it edited more than once", m.edits.length > 1, true);
  const last = m.edits[m.edits.length - 1];
  check("the last edit has the new count", last.includes("3"), true);
  check("the last edit has Bob", last.includes("Bob"), true);
  check("the last edit has the anonymous one", last.includes("Guest"), true);
  check("the last edit has no Alice-only line left", last.includes("1 ·"), false);
}

say("\n=== an empty call still shows a count ===");
{
  const m = makeMessage();
  const watcher = watchParticipants(m.message, "spaces/abc", {
    intervalMs: 5,
    inspect: async () => ({ kind: "empty", count: 0, participants: [], conferenceRecord: "conferenceRecords/abc" }),
  });
  await sleep(30);
  watcher.stop();

  check("it edited the message", m.edits.length > 0, true);
  check("it shows zero", m.edits[0].includes("0"), true);
}

say("\n=== a space the bot cannot read stops the watcher ===");
{
  const m = makeMessage();
  let calls = 0;
  const watcher = watchParticipants(m.message, "spaces/abc", {
    intervalMs: 5,
    inspect: async () => {
      calls++;
      throw new Error("Google Meet API error (403): nope");
    },
  });
  await sleep(30);
  watcher.stop();

  check("it did not keep polling forever", calls <= 3, true);
  check("it never edited the message", m.edits.length, 0);
}

say("\n=== stop() really stops it ===");
{
  const m = makeMessage();
  const watcher = watchParticipants(m.message, "spaces/abc", {
    intervalMs: 5,
    inspect: async () => liveResult([alice]),
  });
  await sleep(20);
  watcher.stop();
  const count = m.edits.length;
  await sleep(40);
  check("no more edits after stop", m.edits.length, count);
}

say("\n=== the watcher remembers the call ===");
{
  // The end-of-call report is posted by a sweep that reads the calls on
  // disk, so the watcher has to write the call down the first time it sees
  // it live - and only once, however many times it polls afterwards.
  const m = makeMessage();
  const recorded = [];
  const watcher = watchParticipants(m.message, "spaces/abc", {
    intervalMs: 5,
    inspect: async () => liveResult([alice]),
    code: "abc-defg-hij",
    uri: "https://meet.google.com/abc-defg-hij",
    scope: { guildId: "111111111111111111" },
    record: async (scope, call) => { recorded.push({ scope, call }); },
  });
  await sleep(40);
  watcher.stop();

  check("it recorded the call", recorded.length, 1);
  check("the conference id is there", recorded[0].call.conferenceId, "conferenceRecords/abc");
  check("the code is there", recorded[0].call.code, "abc-defg-hij");
  check("the link is there", recorded[0].call.uri, "https://meet.google.com/abc-defg-hij");
  check("the channel is there", recorded[0].call.channelId, "chan-A");
  check("the message is there", recorded[0].call.messageId, "msg-1");
  check("the scope is there", recorded[0].scope.guildId, "111111111111111111");
}

say("\n=== a call that never starts is not recorded ===");
{
  const m = makeMessage();
  const recorded = [];
  const watcher = watchParticipants(m.message, "spaces/abc", {
    intervalMs: 5,
    inspect: async () => ({ kind: "empty", count: 0, participants: [], conferenceRecord: null }),
    code: "abc-defg-hij",
    scope: { guildId: "111111111111111111" },
    record: async (scope, call) => { recorded.push({ scope, call }); },
  });
  await sleep(30);
  watcher.stop();
  check("it recorded nothing", recorded.length, 0);
}

say("\n=== one poller per space, however many posts watch it ===");
{
  const m1 = makeMessage();
  const m2 = makeMessage();
  m2.message.id = "msg-2";
  let calls = 0;
  const inspect = async () => { calls++; return liveResult([alice]); };
  const w1 = watchParticipants(m1.message, "spaces/dedupe", { intervalMs: 5, inspect });
  const w2 = watchParticipants(m2.message, "spaces/dedupe", { intervalMs: 5, inspect });
  await sleep(40);

  check("one active watcher for the space", activeWatchCount(), 1);
  check("both messages were edited", m1.edits.length > 0 && m2.edits.length > 0, true);
  check("polling stayed single-poller sized", calls <= 14, true);

  w1.stop();
  check("detaching one message keeps the watcher for the other", activeWatchCount(), 1);
  w2.stop();
  check("detaching the last message stops the watcher", activeWatchCount(), 0);
}

say("\n=== a transient failure does not kill the counter ===");
{
  const m = makeMessage();
  let calls = 0;
  const watcher = watchParticipants(m.message, "spaces/transient", {
    intervalMs: 5,
    inspect: async () => {
      calls++;
      if (calls <= 2) throw new Error("Google Meet API error (500): blip");
      return liveResult([alice]);
    },
  });
  await sleep(60);
  watcher.stop();

  check("it recovered and edited", m.edits.length > 0, true);
  check("the recovered edit names Alice", m.edits[m.edits.length - 1]?.includes("Alice"), true);
}

say("\n=== three failed polls in a row stop the watcher ===");
{
  const m = makeMessage();
  let calls = 0;
  const watcher = watchParticipants(m.message, "spaces/always500", {
    intervalMs: 5,
    inspect: async () => { calls++; throw new Error("Google Meet API error (500): down"); },
  });
  await sleep(60);
  const atStop = calls;
  await sleep(30);
  watcher.stop();

  check("polling stopped after the failures", calls, atStop);
  check("it stopped having failed, not run forever", atStop <= 5, true);
  check("it never edited", m.edits.length, 0);
}

say(`\n${fail === 0 ? "ALL PASSED" : fail + " FAILED"}`);
process.exitCode = fail ? 1 : 0;
