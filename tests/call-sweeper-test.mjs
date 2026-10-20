/**
 * The sweep that posts the end-of-call report.
 *
 * It reads the calls on disk, asks Google which ones have ended, and posts a
 * report for each - but only once the call has been over for a few minutes,
 * so someone stepping out for a coffee doesn't get a report about it.
 *
 * The report is posted from here rather than from the watcher, so that there
 * is exactly one thing posting it, and so it survives the bot restarting.
 *
 * Each block below uses its own server AND its own conference id, because the
 * sweep deliberately walks every server - one block's sweep would otherwise
 * report another block's call.
 */
import { writeFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const tmp = mkdtempSync(path.join(tmpdir(), "meetbot-sweep-"));
process.env.DATA_DIR = tmp;

process.env.GOOGLE_CLIENT_ID ??= "test-client";
process.env.GOOGLE_CLIENT_SECRET ??= "test-secret";
process.env.GOOGLE_REFRESH_TOKEN ??= "test-refresh";

const out = [];
const say = (s) => { out.push(s); writeFileSync(new URL("call-sweeper-test.txt", import.meta.url), out.join("\n") + "\n", "utf8"); };

let fail = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  say(`  ${ok ? "PASS" : "FAIL"}  ${label.padEnd(56)} got ${JSON.stringify(got)}${ok ? "" : ` want ${JSON.stringify(want)}`}`);
};

// A fixed "now", so the five-minute rule is exact.
const NOW = Date.parse("2026-10-20T15:00:00.000Z");
const minutesAgo = (n) => new Date(NOW - n * 60_000).toISOString();

const MESSAGE_ID = "1111111111111111111";

const { recordCall, loadCalls } = await import("../src/callStore.js");
const { sweepCalls } = await import("../src/callSweeper.js");

/** A Discord client that records what got posted where. */
const makeClient = () => {
  const posted = [];
  return {
    posted,
    channels: {
      fetch: async (channelId) => ({
        id: channelId,
        name: "general",
        send: async (payload) => { posted.push({ channelId, payload, replyTo: null }); return { id: "1" }; },
        messages: {
          fetch: async (messageId) => ({
            id: messageId,
            async reply(payload) {
              posted.push({ channelId: "chan-A", payload, replyTo: messageId });
              return { id: "2" };
            },
          }),
        },
      }),
    },
  };
};

const participant = {
  signedinUser: { user: "users/1", displayName: "Alice Smith" },
  earliestStartTime: "2026-10-20T13:26:29.224Z",
  latestEndTime: "2026-10-20T13:28:52.214Z",
};

let next = 1;
/** A server of its own, so blocks don't interfere with each other. */
const serverScope = () => ({ guildId: `9${String(next++).padStart(17, "0")}` });
/** A conference id of its own, for the same reason. */
const conferenceId = () => `conferenceRecords/c${next++}`;

const addCall = async (scope, id, over = {}) =>
  recordCall(scope, {
    conferenceId: id,
    code: "abc-defg-hij",
    uri: "https://meet.google.com/abc-defg-hij",
    channelId: "chan-A",
    messageId: MESSAGE_ID,
    startedAt: minutesAgo(30),
    ...over,
  });

/**
 * A stub that only answers about one conference, and treats every other one
 * as still running - so a block's sweep never reports another block's call.
 */
const recordFor = (id, { started = 30, ended = 20 } = {}) => async (asked) => {
  if (asked !== id) return { startTime: minutesAgo(started), endTime: null };
  return { startTime: minutesAgo(started), endTime: minutesAgo(ended) };
};

const sweep = (client, over = {}) =>
  sweepCalls({
    client,
    now: NOW,
    getConferenceRecord: async () => ({ startTime: minutesAgo(30), endTime: minutesAgo(20) }),
    // The real listParticipants returns the response object, not the array -
    // the participants are inside it. A stub that returned a bare array
    // would have hidden that.
    listParticipants: async () => ({ participants: [participant] }),
    ...over,
  });

say("=== a call that has been over for a while is reported ===");
{
  const scope = serverScope();
  const id = conferenceId();
  await addCall(scope, id);
  const client = makeClient();
  const done = await sweep(client, { getConferenceRecord: recordFor(id) });

  check("it reported one call", done.reported, 1);
  check("it posted something", client.posted.length, 1);
  check("it replied to the original message", client.posted[0].replyTo, MESSAGE_ID);
  check("the post says the call ended", client.posted[0].payload.content.includes("call ended"), true);
  check("the post names the code", client.posted[0].payload.content.includes("abc-defg-hij"), true);
  check("the post has an embed", client.posted[0].payload.embeds.length, 1);
  check("the embed names Alice", client.posted[0].payload.embeds[0].description.includes("Alice"), true);
  check("the call is marked reported", (await loadCalls(scope))[0].reportedAt !== null, true);
}

say("\n=== it does not report the same call twice ===");
{
  const scope = serverScope();
  const id = conferenceId();
  await addCall(scope, id);
  await sweep(makeClient(), { getConferenceRecord: recordFor(id) });
  const client = makeClient();
  const done = await sweep(client, { getConferenceRecord: recordFor(id) });
  check("it reported nothing", done.reported, 0);
  check("it posted nothing", client.posted.length, 0);
}

say("\n=== a call that is still going is left alone ===");
{
  const scope = serverScope();
  const id = conferenceId();
  await addCall(scope, id);
  const client = makeClient();
  const done = await sweep(client, {
    getConferenceRecord: async (asked) =>
      asked === id
        ? { startTime: minutesAgo(5), endTime: null }
        : { startTime: minutesAgo(5), endTime: null },
  });
  check("it reported nothing", done.reported, 0);
  check("it posted nothing", client.posted.length, 0);
}

say("\n=== the wait is five minutes ===");
{
  const scope = serverScope();
  const id = conferenceId();
  await addCall(scope, id);

  const fourMin = makeClient();
  const fourDone = await sweep(fourMin, {
    getConferenceRecord: recordFor(id, { started: 9, ended: 4 }),
  });
  check("four minutes is not enough", fourDone.reported, 0);
  check("nothing was posted", fourMin.posted.length, 0);

  const fiveMin = makeClient();
  const fiveDone = await sweep(fiveMin, {
    getConferenceRecord: recordFor(id, { started: 10, ended: 5 }),
  });
  check("five minutes is enough", fiveDone.reported, 1);
  check("it was posted", fiveMin.posted.length, 1);
}

say("\n=== a call the bot cannot read is skipped, not fatal ===");
{
  const scope = serverScope();
  const id = conferenceId();
  await addCall(scope, id);
  const client = makeClient();
  const done = await sweep(client, {
    getConferenceRecord: async (asked) => {
      if (asked === id) throw new Error("Google Meet API error (403): nope");
      return { startTime: minutesAgo(30), endTime: null };
    },
  });
  check("it did not fall over", done.failed, 1);
  check("it posted nothing", client.posted.length, 0);
  check("it is not marked reported", (await loadCalls(scope))[0].reportedAt, null);
}

say("\n=== a call that keeps failing is given up on ===");
{
  const scope = serverScope();
  const id = conferenceId();
  await addCall(scope, id);

  let tries = 0;
  const run = () =>
    sweep(makeClient(), {
      getConferenceRecord: async (asked) => {
        if (asked === id) {
          tries++;
          throw new Error("Google Meet API error (403): nope");
        }
        return { startTime: minutesAgo(30), endTime: null };
      },
    });

  for (let i = 0; i < 5; i++) await run();
  check("it stopped trying after three attempts", tries, 3);
}

say("\n=== the original message is gone ===");
{
  const scope = serverScope();
  const id = conferenceId();
  await addCall(scope, id);
  const posted = [];
  const client = {
    channels: {
      fetch: async (channelId) => ({
        id: channelId,
        send: async (payload) => { posted.push(payload); return { id: "1" }; },
        messages: { fetch: async () => { throw new Error("Unknown Message"); } },
      }),
    },
  };
  const done = await sweep(client, { getConferenceRecord: recordFor(id) });
  check("it still reported the call", done.reported, 1);
  check("it posted it in the channel instead", posted.length, 1);
  check("the post still says the call ended", posted[0].content.includes("call ended"), true);
}

say("\n=== the API can read a conference record ===");
{
  const { getConferenceRecord } = await import("../src/googleMeet.js");
  check("it is exported", typeof getConferenceRecord, "function");
}

say(`\n${fail === 0 ? "ALL PASSED" : fail + " FAILED"}`);
rmSync(tmp, { recursive: true, force: true });
process.exitCode = fail ? 1 : 0;
