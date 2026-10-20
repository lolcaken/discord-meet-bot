/**
 * The end-of-call report.
 *
 * When everyone has left, the bot says who was actually there - when they
 * joined, when they left, and how long they stayed.
 *
 * The times are Discord's own timestamp format, so each person sees them in
 * their own timezone rather than the bot's.
 *
 * There are two numbers, and they are not the same: the call's own length,
 * and how long each person was in it. Someone who joins twenty minutes late
 * was not there for the whole call.
 */
import { writeFileSync } from "node:fs";
import { renderReport, humanDuration, discordTime } from "../src/callReport.js";

const out = [];
const say = (s) => { out.push(s); writeFileSync(new URL("call-report-test.txt", import.meta.url), out.join("\n") + "\n", "utf8"); };

let fail = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  say(`  ${ok ? "PASS" : "FAIL"}  ${label.padEnd(54)} got ${JSON.stringify(got)}${ok ? "" : ` want ${JSON.stringify(want)}`}`);
};

const alice = {
  signedinUser: { user: "users/1", displayName: "Alice Smith" },
  earliestStartTime: "2026-10-20T13:26:29.224Z",
  latestEndTime: "2026-10-20T13:28:52.214Z",
};
const bob = {
  signedinUser: { user: "users/2", displayName: "Bob Jones" },
  earliestStartTime: "2026-10-20T13:28:00.000Z",
  latestEndTime: "2026-10-20T13:30:00.000Z",
};
const anon = {
  anonymousUser: { displayName: "" },
  earliestStartTime: "2026-10-20T13:27:00.000Z",
  latestEndTime: "2026-10-20T13:29:00.000Z",
};

say("=== how long is a duration ===");
check("under a minute", humanDuration(43_000), "43s");
check("a minute and a bit", humanDuration(143_000), "2m 23s");
check("exactly a minute", humanDuration(60_000), "1m");
check("an hour and a bit", humanDuration(3_720_000), "1h 2m");
check("a whole hour", humanDuration(3_600_000), "1h");
check("no time at all", humanDuration(0), "0s");

say("\n=== the discord timestamp ===");
check("it is a unix timestamp", discordTime("2026-10-20T13:26:29.224Z"), "<t:1792502789:t>");
check("a missing time is nothing", discordTime(null), "");

say("\n=== the report ===");
const report = renderReport({
  code: "abc-defg-hij",
  participants: [alice, bob, anon],
  startedAt: "2026-10-20T13:23:57.433Z",
  endedAt: "2026-10-20T13:30:00.000Z",
});
say("\n" + report.content + "\n");
say("  embed title: " + report.embeds[0].title);
say("  embed desc:\n" + report.embeds[0].description.split("\n").map((l) => "  | " + l).join("\n"));
say("  embed footer: " + report.embeds[0].footer.text + "\n");

check("it says the call ended", report.content.includes("call ended"), true);
check("it names the meeting code", report.content.includes("abc-defg-hij"), true);
check("it has an embed", report.embeds.length, 1);
check("the embed has a title", typeof report.embeds[0].title, "string");
check("the embed names Alice", report.embeds[0].description.includes("Alice"), true);
check("the embed names Bob", report.embeds[0].description.includes("Bob"), true);
check("the embed calls the other one Anon", report.embeds[0].description.includes("Anon"), true);
check("the embed shows when Alice joined", report.embeds[0].description.includes("<t:1792502789:t>"), true);
check("the embed shows a duration", report.embeds[0].description.includes("2m 23s"), true);
check("the embed shows how many people", report.embeds[0].footer.text.includes("3"), true);
check("the embed shows how long the call ran", report.embeds[0].footer.text.includes("6m 3s"), true);

say("\n=== someone still in the call when it is reported ===");
{
  const still = { signedinUser: { user: "users/3", displayName: "Carol White" }, earliestStartTime: "2026-10-20T13:24:00.000Z", latestEndTime: null };
  const r = renderReport({ code: "abc-defg-hij", participants: [still], startedAt: "2026-10-20T13:24:00.000Z", endedAt: null });
  check("it still names them", r.embeds[0].description.includes("Carol"), true);
  check("it does not claim they left", r.embeds[0].description.includes("still in"), true);
}

say("\n=== a call nobody joined ===");
{
  const r = renderReport({ code: "abc-defg-hij", participants: [], startedAt: "2026-10-20T13:24:00.000Z", endedAt: "2026-10-20T13:25:00.000Z" });
  check("it still says the call ended", r.content.includes("call ended"), true);
  check("it says nobody was there", /nobody/i.test(r.embeds[0].description), true);
}

say("\n=== a very long call is trimmed ===");
{
  const many = Array.from({ length: 40 }, (_, i) => ({
    signedinUser: { user: `users/${i}`, displayName: `Person Number ${i}` },
    earliestStartTime: "2026-10-20T13:00:00.000Z",
    latestEndTime: "2026-10-20T13:30:00.000Z",
  }));
  const r = renderReport({ code: "abc-defg-hij", participants: many, startedAt: "2026-10-20T13:00:00.000Z", endedAt: "2026-10-20T13:30:00.000Z" });
  check("the embed is not enormous", r.embeds[0].description.length < 4000, true);
  check("it says how many there really were", r.embeds[0].footer.text.includes("40"), true);
  check("it says some were left out", /more/i.test(r.embeds[0].description), true);
}

say(`\n${fail === 0 ? "ALL PASSED" : fail + " FAILED"}`);
process.exitCode = fail ? 1 : 0;
