/**
 * The scan `last` does, and the cooldown gates it shares with `meet`.
 *
 * Two things are being pinned down here:
 *
 *   1. `last` checks a bounded number of spaces. It used to walk all 50
 *      recorded ones, two Google calls each, for anyone who typed it.
 *   2. `last` has its own cooldown map. It used to share `meet`'s, so typing
 *      `meet` and then `last` told you to wait - exactly backwards, since
 *      `last` is what you type when you've lost the link.
 */
import { writeFileSync } from "node:fs";

process.env.GOOGLE_CLIENT_ID ??= "test-client";
process.env.GOOGLE_CLIENT_SECRET ??= "test-secret";
process.env.GOOGLE_REFRESH_TOKEN ??= "test-refresh";

const out = [];
const say = (s) => { out.push(s); writeFileSync(new URL("live-test.txt", import.meta.url), out.join("\n") + "\n", "utf8"); };

let fail = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  say(`  ${ok ? "PASS" : "FAIL"}  ${label.padEnd(52)} got ${JSON.stringify(got)}${ok ? "" : ` want ${JSON.stringify(want)}`}`);
};

const { countInside, findLiveMeeting, CHECK_PER_GUILD } = await import("../src/liveMeetings.js");
const { createCooldown } = await import("../src/cooldown.js");

say("=== counting the people in a space ===");


const fakeApi = ({ space, participants, spaceThrows = false, listThrows = false }) => ({
  getSpace: async () => {
    if (spaceThrows) throw new Error("Google Meet API error (403): nope");
    return space;
  },
  listParticipants: async () => {
    if (listThrows) throw new Error("Google Meet API error (500): nope");
    return { participants };
  },
});

const alice = { signedinUser: { user: "users/1", displayName: "Alice Smith" } };
const anon = { anonymousUser: { displayName: "" } };

// What a space looks like coming back from the API: its own details, plus the
// conference that is running in it.
const SPACE_DETAILS = { name: "spaces/aaa", meetingCode: "abc-defg-hij", meetingUri: "https://meet.google.com/abc-defg-hij" };
const spaceWith = (record, space = SPACE_DETAILS) => ({
  ...space,
  activeConference: record ? { conferenceRecord: record } : undefined,
});

check("two people in the call",
  await countInside({ name: "spaces/aaa" }, fakeApi({ space: spaceWith("conferenceRecords/a"), participants: [alice, anon] })),
  { kind: "live", count: 2, participants: [alice, anon], names: ["Alice", "Guest"], conferenceRecord: "conferenceRecords/a", space: spaceWith("conferenceRecords/a") });

check("call is live but empty",
  await countInside({ name: "spaces/aaa" }, fakeApi({ space: spaceWith("conferenceRecords/a"), participants: [] })),
  { kind: "empty", count: 0, participants: [], names: [], conferenceRecord: "conferenceRecords/a", space: spaceWith("conferenceRecords/a") });

check("nobody ever joined",
  await countInside({ name: "spaces/aaa" }, fakeApi({ space: spaceWith(null), participants: [] })),
  { kind: "empty", count: 0, participants: [], names: [], conferenceRecord: null, space: spaceWith(null) });

const unreadableSpace = await countInside({ name: "spaces/aaa" }, fakeApi({ spaceThrows: true }));
check("a space we can't read is unreadable", unreadableSpace.kind, "unreadable");
check("and it keeps the reason", /403/.test(unreadableSpace.error.message), true);

const unreadablePeople = await countInside({ name: "spaces/aaa" }, fakeApi({ space: spaceWith("conferenceRecords/a"), listThrows: true }));
check("a list that fails is unreadable", unreadablePeople.kind, "unreadable");

say("\n=== finding the live one, newest first ===");

const entry = (code) => ({ name: `spaces/${code}`, code, uri: `https://meet.google.com/${code}` });
const scripted = (results) => {
  const seen = [];
  const inspect = async (e) => {
    seen.push(e.code);
    return results[e.code] ?? { kind: "empty" };
  };
  return { inspect, seen };
};

const entries = [entry("one"), entry("two"), entry("three"), entry("four")];
const { inspect, seen } = scripted({
  one: { kind: "unreadable" },
  two: { kind: "empty" },
  three: { kind: "live", count: 7, participants: [alice, anon], conferenceRecord: "conferenceRecords/three" },
  four: { kind: "live", count: 9, participants: [], conferenceRecord: "conferenceRecords/four" },
});

const found = await findLiveMeeting(entries, { inspect });
check("the first live meeting wins", found.entry?.code, "three");
check("its count comes back", found.count, 7);
check("its participants come back", found.participants, [alice, anon]);
check("its conference id comes back", found.conferenceRecord, "conferenceRecords/three");
check("it stops as soon as it finds one", seen, ["one", "two", "three"]);
check("unreadable spaces are counted", found.unreadable, 1);
check("checked spaces are counted", found.checked, 3);

const none = await findLiveMeeting(entries, { inspect: async () => ({ kind: "empty" }) });
check("nothing live returns no entry", none.entry, null);
check("nothing live returns no participants", none.participants, []);

say("\n=== the scan is bounded ===");

check("the shared bound is 8", CHECK_PER_GUILD, 8);

const many = Array.from({ length: 20 }, (_, i) => entry(`e${i}`));
const late = await findLiveMeeting(many, {
  inspect: async (e) => (e.code === "e15" ? { kind: "live", count: 2 } : { kind: "empty" }),
});
check("a live meeting past the bound is not found", late.entry, null);
check("it stops at the bound", late.checked, 8);

const early = await findLiveMeeting(many, {
  inspect: async (e) => (e.code === "e5" ? { kind: "live", count: 2 } : { kind: "empty" }),
});
check("a live meeting inside the bound is found", early.entry?.code, "e5");

let inspected = 0;
await findLiveMeeting(many, {
  limit: 3,
  inspect: async () => { inspected++; return { kind: "empty" }; },
});
check("a smaller limit is honoured", inspected, 3);

say("\n=== each gate is its own map ===");

let clock = 1_000_000;
const now = () => clock;
const gate = createCooldown(5, { now });

check("a fresh gate doesn't block", gate.remaining("chan-A"), 0);
gate.mark("chan-A");
check("after posting it blocks", gate.remaining("chan-A") > 0, true);
check("another channel is unaffected", gate.remaining("chan-B"), 0);

const clockAt = clock;
clock = clockAt + 2_000;
check("it counts down", Math.round(gate.remaining("chan-A")), 3);
clock = clockAt + 5_000;
check("and clears when the window passes", gate.remaining("chan-A"), 0);

const meetGate = createCooldown(5, { now });
const lastGate = createCooldown(5, { now });
meetGate.mark("chan-A");
check("marking meet does not block last", lastGate.remaining("chan-A"), 0);
lastGate.mark("chan-A");
check("meet's own mark still stands", meetGate.remaining("chan-A") > 0, true);

say(`\n${fail === 0 ? "ALL PASSED" : fail + " FAILED"}`);
process.exitCode = fail ? 1 : 0;
