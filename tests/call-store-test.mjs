/**
 * The record of calls the bot has seen.
 *
 * The report is posted by a sweep that looks at what is on disk, not by the
 * watcher that was watching the call. That is what makes the report survive
 * the bot restarting halfway through a call - and it is why the store keeps
 * entries after they have been reported, so the history is still there.
 */
import { writeFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const tmp = mkdtempSync(path.join(tmpdir(), "meetbot-calls-"));
process.env.DATA_DIR = tmp;

const out = [];
const say = (s) => { out.push(s); writeFileSync(new URL("call-store-test.txt", import.meta.url), out.join("\n") + "\n", "utf8"); };

let fail = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  say(`  ${ok ? "PASS" : "FAIL"}  ${label.padEnd(54)} got ${JSON.stringify(got)}${ok ? "" : ` want ${JSON.stringify(want)}`}`);
};

const GUILD = "111111111111111111";
const OTHER = "222222222222222222";
const scope = { guildId: GUILD };

const { recordCall, loadCalls, loadAllCalls, markReported, findCall } =
  await import("../src/callStore.js");

const aCall = (over = {}) => ({
  conferenceId: "conferenceRecords/aaa",
  code: "abc-defg-hij",
  uri: "https://meet.google.com/abc-defg-hij",
  channelId: "chan-A",
  messageId: "1111111111111111111",
  startedAt: "2026-10-20T13:23:57.433Z",
  ...over,
});

say("=== recording a call ===");
{
  const saved = await recordCall(scope, aCall());
  check("it returns the entry", saved.conferenceId, "conferenceRecords/aaa");
  check("it is on disk", (await loadCalls(scope)).length, 1);
  check("the code is kept", (await loadCalls(scope))[0].code, "abc-defg-hij");
  check("the channel is kept", (await loadCalls(scope))[0].channelId, "chan-A");
  check("the message is kept", (await loadCalls(scope))[0].messageId, "1111111111111111111");
  check("it is not reported yet", (await loadCalls(scope))[0].reportedAt, null);
}

say("\n=== the same call is not recorded twice ===");
{
  // A `last` repost starts a second watcher on the same call. The report
  // must land on the FIRST message, so the second must not overwrite it.
  await recordCall(scope, aCall({ messageId: "2222222222222222222", channelId: "chan-B" }));
  const calls = await loadCalls(scope);
  check("there is still only one", calls.length, 1);
  check("the first message is kept", calls[0].messageId, "1111111111111111111");
  check("the first channel is kept", calls[0].channelId, "chan-A");
}

say("\n=== a different call is a different entry ===");
{
  await recordCall(scope, aCall({ conferenceId: "conferenceRecords/bbb", code: "zzz-yyy-xxx" }));
  check("there are two now", (await loadCalls(scope)).length, 2);
}

say("\n=== finding one ===");
{
  const found = await findCall(scope, "conferenceRecords/aaa");
  check("it finds it", found?.code, "abc-defg-hij");
  check("a missing one is null", await findCall(scope, "conferenceRecords/nope"), null);
}

say("\n=== marking it reported ===");
{
  const attendees = [{ signedinUser: { displayName: "Alice" } }];
  await markReported(scope, "conferenceRecords/aaa", { reportedAt: "2026-10-20T14:00:00.000Z", attendees });
  const saved = await findCall(scope, "conferenceRecords/aaa");
  check("it has a report time", saved.reportedAt, "2026-10-20T14:00:00.000Z");
  check("it kept the attendees", saved.attendees, attendees);
  check("it is still in the list", (await loadCalls(scope)).length, 2);
}

say("\n=== every scope at once ===");
{
  await recordCall({ guildId: OTHER }, aCall({ conferenceId: "conferenceRecords/ccc" }));
  const all = await loadAllCalls();
  check("both servers are in there", all.length, 3);
  check("each knows its scope", all.every((c) => c.__scope?.guildId), true);
  const other = all.find((c) => c.conferenceId === "conferenceRecords/ccc");
  check("the other server's scope is right", other.__scope.guildId, OTHER);
}

say("\n=== the list is capped ===");
{
  const many = { guildId: "333333333333333333" };
  for (let i = 0; i < 130; i++) {
    await recordCall(many, aCall({ conferenceId: `conferenceRecords/x${i}` }));
  }
  const calls = await loadCalls(many);
  check("it is capped at 100", calls.length, 100);
  check("the newest are kept", calls[0].conferenceId, "conferenceRecords/x129");
  check("the oldest are gone", calls.some((c) => c.conferenceId === "conferenceRecords/x0"), false);
}

say("\n=== a scope with nothing in it ===");
{
  check("it is empty, not missing", await loadCalls({ guildId: "999999999999999999" }), []);
}

say(`\n${fail === 0 ? "ALL PASSED" : fail + " FAILED"}`);
rmSync(tmp, { recursive: true, force: true });
process.exitCode = fail ? 1 : 0;
