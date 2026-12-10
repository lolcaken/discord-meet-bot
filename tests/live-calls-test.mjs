/**
 * Finding the call that has people in it, from the Meet API's own record.
 *
 * The bot used to answer this from its own memory - the list of links it had
 * handed out. That is a cache of the bot's own behaviour, not a fact about
 * the world: it is per-server, it lives on disk, and it is gone after a
 * redeploy that wipes the data folder. Meanwhile the call is still live.
 *
 * The Meet API keeps a record of every call on the account, and that record
 * does not depend on the bot remembering anything. So this asks the API.
 */
import { writeFileSync } from "node:fs";

// The import chain reaches googleMeet.js, which insists on credentials being
// present. The fake ones are never used - this test injects its own list and
// inspect.
process.env.GOOGLE_CLIENT_ID ??= "test-client";
process.env.GOOGLE_CLIENT_SECRET ??= "test-secret";
process.env.GOOGLE_REFRESH_TOKEN ??= "test-refresh";

const { findLiveCalls } = await import("../src/liveCalls.js");

const out = [];
const say = (s) => { out.push(s); writeFileSync(new URL("live-calls-test.txt", import.meta.url), out.join("\n") + "\n", "utf8"); };

let fail = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  const detail = ok ? "" : ` want ${JSON.stringify(want)}`;
  say(`  ${ok ? "PASS" : "FAIL"}  ${label.padEnd(56)} got ${JSON.stringify(got)}${detail}`);
};

const alice = { signedinUser: { user: "users/1", displayName: "Alice Smith" } };
const bob = { signedinUser: { user: "users/2", displayName: "Bob Jones" } };

const spaceFor = (name) => ({
  name,
  meetingCode: "code-1",
  meetingUri: "https://meet.google.com/code-1",
});

/** A conference record, as the API returns it. */
const record = (id, space, over = {}) => ({
  name: id,
  space,
  startTime: "2026-10-20T14:27:07.722Z",
  endTime: null,
  ...over,
});

const liveResult = (participants) => ({
  kind: "live",
  count: participants.length,
  participants,
  conferenceRecord: "conferenceRecords/abc",
  space: spaceFor("spaces/one"),
});

const emptyResult = () => ({
  kind: "empty",
  count: 0,
  participants: [],
  conferenceRecord: null,
  space: spaceFor("spaces/one"),
});

say("=== the newest call with people in it wins ===");
{
  const records = [
    record("conferenceRecords/newest", "spaces/newest"),
    record("conferenceRecords/older", "spaces/older"),
  ];
  const seen = [];
  const result = await findLiveCalls({
    listRecords: async () => { seen.push("listed"); return records; },
    inspect: async (entry) => {
      seen.push(entry.name);
      return entry.name === "spaces/newest" ? liveResult([alice, bob]) : emptyResult();
    },
  });

  check("it found a call", result.call !== null, true);
  check("the space is the newest one", result.call?.space, "spaces/newest");
  check("the count is right", result.call?.count, 2);
  check("the people come back", result.call?.participants, [alice, bob]);
  check("the conference id comes back", result.call?.conferenceId, "conferenceRecords/newest");
  // Concurrent inspection looks at both, but the newest live call still wins
  // even when an older one answers first.
  check("both were inspected concurrently", seen, ["listed", "spaces/newest", "spaces/older"]);
}

say("\n=== a caller can reject a live call and the scan continues ===");
{
  const result = await findLiveCalls({
    listRecords: async () => [
      record("conferenceRecords/other", "spaces/other"),
      record("conferenceRecords/mine", "spaces/mine"),
    ],
    inspect: async (entry) => ({
      ...liveResult([alice]),
      space: spaceFor(entry.name),
    }),
    accept: (call) => call.space === "spaces/mine",
  });
  check("it skipped the rejected call", result.call?.space, "spaces/mine");
  check("it checked both", result.checked, 2);
}

say("\n=== when every live call is rejected ===");
{
  const result = await findLiveCalls({
    listRecords: async () => [record("conferenceRecords/other", "spaces/other")],
    inspect: async (entry) => ({
      ...liveResult([alice]),
      space: spaceFor(entry.name),
    }),
    accept: () => false,
  });
  check("there is no call", result.call, null);
  check("it still says what it checked", result.checked, 1);
}

say("\n=== the meeting code and link come back ===");
{
  const result = await findLiveCalls({
    listRecords: async () => [record("conferenceRecords/abc", "spaces/abc")],
    inspect: async () => ({ ...liveResult([alice]), space: spaceFor("spaces/abc") }),
  });
  check("the space name is there", result.call?.space, "spaces/abc");
  check("the meeting code is there", result.call?.code, "code-1");
  check("the link is there", result.call?.uri, "https://meet.google.com/code-1");
  check("the call's start is there", result.call?.startedAt, "2026-10-20T14:27:07.722Z");
}

say("\n=== when no call has anyone in it ===");
{
  const result = await findLiveCalls({
    listRecords: async () => [record("conferenceRecords/abc", "spaces/abc")],
    inspect: async () => emptyResult(),
  });
  check("it found nothing", result.call, null);
  check("it checked one", result.checked, 1);
  check("nothing was unreadable", result.unreadable, 0);
}

say("\n=== a record it cannot read is skipped, not fatal ===");
{
  const result = await findLiveCalls({
    listRecords: async () => [
      record("conferenceRecords/broken", "spaces/broken"),
      record("conferenceRecords/good", "spaces/good"),
    ],
    inspect: async (entry) => {
      if (entry.name === "spaces/broken") throw new Error("403");
      return liveResult([alice]);
    },
  });
  check("it carried on and found the good one", result.call?.space, "spaces/good");
}

say("\n=== when it could not read any of them ===");
{
  // This is the case that used to say "nobody's in a call" when the truth was
  // that the bot could not check.
  const result = await findLiveCalls({
    listRecords: async () => [
      record("conferenceRecords/a", "spaces/a"),
      record("conferenceRecords/b", "spaces/b"),
    ],
    inspect: async () => { throw new Error("Google Meet API error (429): slow down"); },
  });
  check("it found nothing", result.call, null);
  check("it checked both", result.checked, 2);
  check("both were unreadable", result.unreadable, 2);
}

say("\n=== the scan is bounded ===");
{
  let inspected = 0;
  const many = Array.from({ length: 30 }, (_, i) => record(`conferenceRecords/c${i}`, `spaces/c${i}`));
  await findLiveCalls({
    limit: 5,
    listRecords: async () => many,
    inspect: async () => { inspected++; return emptyResult(); },
  });
  check("it looked at five", inspected, 5);
}

say("\n=== the record's space can be a string or an object ===");
{
  const result = await findLiveCalls({
    listRecords: async () => [{ name: "conferenceRecords/abc", space: { name: "spaces/obj" } }],
    inspect: async () => liveResult([alice]),
  });
  check("an object space works", result.call?.space, "spaces/obj");
}

say("\n=== a record with no space is skipped ===");
{
  const result = await findLiveCalls({
    listRecords: async () => [{ name: "conferenceRecords/abc" }],
    inspect: async () => liveResult([alice]),
  });
  check("it found nothing", result.call, null);
}

say("\n=== ended records are skipped without costing an inspect ===");
{
  const inspected = [];
  const result = await findLiveCalls({
    listRecords: async () => [
      record("conferenceRecords/ended", "spaces/ended", { endTime: "2026-10-20T15:00:00.000Z" }),
      record("conferenceRecords/active", "spaces/active"),
    ],
    inspect: async (entry) => {
      inspected.push(entry.name);
      return { ...liveResult([alice]), space: spaceFor(entry.name) };
    },
  });
  check("the ended record was never inspected", inspected, ["spaces/active"]);
  check("the active call was found", result.call?.space, "spaces/active");
  check("checked counts only inspected candidates", result.checked, 1);
}

say("\n=== an unreadable *result* (not a throw) still counts as unreadable ===");
{
  // countInside signals unreadable by returning {kind:"unreadable"}, never
  // by throwing — the counter must hear that shape or `last`/`who` lie and
  // say the room is empty during a Google outage.
  const result = await findLiveCalls({
    listRecords: async () => [
      record("conferenceRecords/a", "spaces/a"),
      record("conferenceRecords/b", "spaces/b"),
    ],
    inspect: async () => ({ kind: "unreadable", error: new Error("Google Meet API error (403): nope") }),
  });
  check("it found nothing", result.call, null);
  check("both were checked", result.checked, 2);
  check("both were unreadable", result.unreadable, 2);
}

say("\n=== concurrent inspection still returns the newest live call ===");
{
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  let inFlight = 0;
  let maxInFlight = 0;
  const result = await findLiveCalls({
    listRecords: async () => [
      record("conferenceRecords/newest", "spaces/newest"),
      record("conferenceRecords/mid", "spaces/mid"),
      record("conferenceRecords/oldest", "spaces/oldest"),
    ],
    inspect: async (entry) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      // Newest answers slowest; order must still win over speed.
      await delay(entry.name === "spaces/newest" ? 40 : 5);
      inFlight--;
      return { ...liveResult([alice]), space: spaceFor(entry.name) };
    },
  });
  check("the newest live call won despite answering last", result.call?.space, "spaces/newest");
  check("inspections overlapped", maxInFlight > 1, true);
  check("inspections stayed bounded", maxInFlight <= 4, true);
}

say(`\n${fail === 0 ? "ALL PASSED" : fail + " FAILED"}`);
process.exitCode = fail ? 1 : 0;
