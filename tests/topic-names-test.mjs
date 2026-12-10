/**
 * Hangout topics, quiet mode, and live attendee names.
 *
 * Typed `meet movie night` / `meet quiet valorant` and the slash `topic` /
 * `ping` options all feed the one post formatter, and the watcher that
 * edits the message every few seconds has to keep that header byte-identical
 * while it swaps the headcount line underneath. The names on that line come
 * from `countInside`, deduplicated, with the count staying the real number.
 */
import { writeFileSync, readFileSync } from "node:fs";

// The watcher import chain reaches googleMeet.js, which insists on
// credentials. The fake ones are never used — inspect is injected below.
process.env.GOOGLE_CLIENT_ID ??= "test-client";
process.env.GOOGLE_CLIENT_SECRET ??= "test-secret";
process.env.GOOGLE_REFRESH_TOKEN ??= "test-refresh";

const out = [];
const say = (s) => { out.push(s); writeFileSync(new URL("topic-names-test.txt", import.meta.url), out.join("\n") + "\n", "utf8"); };

let fail = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  say(`  ${ok ? "PASS" : "FAIL"}  ${label.padEnd(54)} got ${JSON.stringify(got)}${ok ? "" : ` want ${JSON.stringify(want)}`}`);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const URI = "https://meet.google.com/abc-defg-hij";

const { meetPost, sanitizeTopic, topicOptionsFor, MAX_TOPIC_LENGTH } = await import("../src/meetPost.js");
const { parseTextCommand } = await import("../src/textCommands.js");
const { countInside, participantNames } = await import("../src/liveMeetings.js");
const { renderNamedPresence } = await import("../src/presence.js");
const { loadConfig, featureEnabled, configPath } = await import("../src/config.js");
const { watchParticipants } = await import("../src/watchParticipants.js");

say("=== the post formatter: topic and ping ===");
check("ping with a topic",
  meetPost(URI, { topic: "movie night" }).content,
  `@everyone join meet!! — movie night\n${URI}`);
check("quiet with a topic",
  meetPost(URI, { topic: "movie night", ping: false }).content,
  `join meet!! — movie night\n${URI}`);
check("quiet with no topic", meetPost(URI, { ping: false }).content, `join meet!!\n${URI}`);
check("ping and no topic is the classic post", meetPost(URI).content, `@everyone join meet!!\n${URI}`);
check("quiet empties allowedMentions", meetPost(URI, { ping: false }).allowedMentions, { parse: [] });
check("ping allows everyone", meetPost(URI, { topic: "x" }).allowedMentions, { parse: ["everyone"] });
check("a plain string is still the label",
  meetPost(URI, "- latest -").content, `@everyone join meet!!\n- latest -\n${URI}`);
check("label and topic together",
  meetPost(URI, { label: "- latest -", topic: "movie night", ping: false }).content,
  `join meet!! — movie night\n- latest -\n${URI}`);

say("\n=== topic sanitizing ===");
check("whitespace collapses", sanitizeTopic("  movie   night\nfinals  "), "movie night finals");
check("@everyone is stripped", sanitizeTopic("@everyone movie night"), "movie night");
check("@here and role mentions are stripped", sanitizeTopic("movie @here <@&123456789012345678> night"), "movie night");
check("user mentions are stripped", sanitizeTopic("movie <@123456789012345678> night"), "movie night");
check("a topic of only mentions is nothing", sanitizeTopic("@everyone <@&123>"), null);
check("empty is nothing", sanitizeTopic("   "), null);
check("missing is nothing", sanitizeTopic(undefined), null);
check("the cap is 80", MAX_TOPIC_LENGTH, 80);
check("a long topic is cut to 80", sanitizeTopic("x".repeat(120))?.length, 80);
check("the formatter sanitizes too",
  meetPost(URI, { topic: "@everyone <@&123> movie" }).content,
  `@everyone join meet!! — movie\n${URI}`);

say("\n=== reading topic/ping off an interaction ===");
const fakeInteraction = (strings, booleans = {}) => ({
  options: {
    getString: (k) => (k in strings ? strings[k] : null),
    getBoolean: (k) => (k in booleans ? booleans[k] : null),
  },
});
check("topic and ping false",
  topicOptionsFor(fakeInteraction({ topic: "movie night" }, { ping: false })),
  { topic: "movie night", ping: false, pingMode: "quiet" });
check("ping defaults to true", topicOptionsFor(fakeInteraction({})),
  { topic: null, ping: true, pingMode: "everyone" });
check("the legacy title still works as a topic",
  topicOptionsFor(fakeInteraction({ title: "standup" })),
  { topic: "standup", ping: true, pingMode: "everyone" });
check("topic wins over title",
  topicOptionsFor(fakeInteraction({ topic: "movie", title: "standup" })).topic, "movie");

say("\n=== typed parsing: topic and quiet ===");
const parsed = (input) => parseTextCommand(input);
check("both new switches ship on",
  [featureEnabled("participantNames"), featureEnabled("quietMode")], [true, true]);
check("bare meet is unchanged", parsed("meet"), { name: "meet", options: { name: "meet" } });
check("meet with a topic", parsed("meet movie night")?.options,
  { name: "meet", topic: "movie night" });
check("meet quiet", parsed("meet quiet")?.options, { name: "meet", ping: false, ping_mode: "quiet" });
check("meet2 quiet valorant", parsed("meet2 quiet valorant")?.options,
  { name: "meet2", ping: false, ping_mode: "quiet", topic: "valorant" });
check("cd quiet is the meet alias, quiet", parsed("cd quiet sync")?.options,
  { name: "meet", ping: false, ping_mode: "quiet", topic: "sync" });
check("rand with a topic", parsed("rand movie night")?.options,
  { name: "rand", topic: "movie night" });
check("keywords are case-insensitive, topic keeps its case",
  parsed("MEET QUIET Movie  Night")?.options, { name: "meet", ping: false, ping_mode: "quiet", topic: "Movie Night" });
check("meet squad sets squad mode and consumes the word",
  parsed("meet squad movie night")?.options, { name: "meet", ping_mode: "squad", topic: "movie night" });
check("mentions cannot ride in on a topic",
  parsed("meet @everyone <@&123456789012345678> movie @here")?.options.topic, "movie");
check("a long typed topic is capped",
  parsed(`meet ${"x".repeat(120)}`)?.options.topic?.length, 80);
check("a sentence starting with a longer word does not fire", parsed("meeting at 3"), null);
check("meetings does not fire", parsed("meetings"), null);
check("meet1 with a tail does not fire", parsed("meet1 party"), null);
check("the exact-match commands still refuse tails", parsed("last abc-defg-hij"), null);
check("who still refuses tails", parsed("who now"), null);
check("ordinary chat is still safe", parsed("lets meet tomorrow"), null);

say("\n=== quiet is only quiet while quietMode is on ===");
{
  const original = readFileSync(configPath, "utf8");
  try {
    const off = JSON.parse(original);
    off.features.quietMode = false;
    writeFileSync(configPath, JSON.stringify(off, null, 2));
    loadConfig({ reload: true });
    check("quiet becomes plain topic text", parsed("meet quiet night")?.options,
      { name: "meet", topic: "quiet night" });
  } finally {
    writeFileSync(configPath, original);
    loadConfig({ reload: true });
  }
  check("and quiet works again after", parsed("meet quiet")?.options,
    { name: "meet", ping: false, ping_mode: "quiet" });
}

say("\n=== countInside names the active participants ===");
const signedIn = (name) => ({ signedinUser: { user: "users/1", displayName: name } });
const anonymous = () => ({ anonymousUser: { displayName: "" } });
const phone = (name) => ({ phoneUser: { displayName: name } });
const SPACE = { name: "spaces/aaa", meetingCode: "abc-defg-hij", meetingUri: URI, activeConference: { conferenceRecord: "conferenceRecords/a" } };
const fakeApi = (participants) => ({
  getSpace: async () => SPACE,
  listParticipants: async () => ({ participants }),
});

const two = await countInside({ name: "spaces/aaa" }, fakeApi([signedIn("Moath Ali"), signedIn("Sara Kim"), anonymous()]));
check("signed-in names are first words", two.names, ["Moath", "Sara", "Guest"]);
check("the count is still everyone", two.count, 3);
check("phone users are named too",
  (await countInside({ name: "spaces/aaa" }, fakeApi([phone("Ali Reza")]))).names, ["Ali"]);
check("duplicate names appear once",
  (await countInside({ name: "spaces/aaa" }, fakeApi([signedIn("Alice A"), signedIn("Alice B"), signedIn("Bob")]))).names,
  ["Alice", "Bob"]);
check("duplicates do not shrink the count",
  (await countInside({ name: "spaces/aaa" }, fakeApi([signedIn("Alice A"), signedIn("Alice B")]))).count, 2);
check("an empty call has no names",
  (await countInside({ name: "spaces/aaa" }, fakeApi([]))).names, []);
check("participantNames tolerates junk", participantNames(undefined), []);

say("\n=== the named line: parentheses and the five-name cap ===");
check("three named", renderNamedPresence(3, ["Moath", "Sara", "Ali"]), "👤 3 (Moath, Sara, Ali)");
check("zero is a plain zero", renderNamedPresence(0, []), "👤 0");
check("no names is a plain count", renderNamedPresence(3, []), "👤 3");
check("exactly five shows all", renderNamedPresence(5, ["A", "B", "C", "D", "E"]), "👤 5 (A, B, C, D, E)");
check("seven shows five and two more", renderNamedPresence(7, ["A", "B", "C", "D", "E", "F", "G"]),
  "👤 7 (A, B, C, D, E) +2 more");
check("the suffix counts people, not deduped names",
  renderNamedPresence(8, ["A", "B", "C", "D", "E"]), "👤 8 (A, B, C, D, E) +3 more");

say("\n=== the watcher keeps the header and swaps only the count line ===");
{
  const base = meetPost(URI, { topic: "movie night", ping: false }).content;
  const edits = [];
  const message = {
    id: "msg-1",
    channelId: "chan-A",
    content: base,
    async edit({ content }) { edits.push(content); this.content = content; },
  };
  let participants = [signedIn("Moath Ali"), signedIn("Sara Kim")];
  const watcher = watchParticipants(message, "spaces/abc", {
    intervalMs: 5,
    inspect: async () => ({
      kind: participants.length ? "live" : "empty",
      count: participants.length,
      participants,
      names: participantNames(participants),
      conferenceRecord: "conferenceRecords/abc",
    }),
  });
  await sleep(30);
  participants = [signedIn("Moath Ali"), signedIn("Sara Kim"), anonymous()];
  await sleep(30);
  participants = [];
  await sleep(30);
  watcher.stop();

  check("it edited", edits.length > 0, true);
  check("every edit keeps the quiet topic header byte-identical",
    edits.every((e) => e.startsWith(base)), true);
  check("the named line uses parentheses",
    edits.some((e) => e.endsWith("👤 2 (Moath, Sara)")), true);
  check("an anonymous joiner is a Guest in the names",
    edits.some((e) => e.endsWith("👤 3 (Moath, Sara, Guest)")), true);
  check("an emptied call falls back to a plain zero",
    edits[edits.length - 1].endsWith("👤 0"), true);
}

say("\n=== the watcher still copes when inspect has no names field ===");
{
  const base = meetPost(URI, { topic: "movie night" }).content;
  const edits = [];
  const message = {
    id: "msg-2",
    channelId: "chan-A",
    content: base,
    async edit({ content }) { edits.push(content); this.content = content; },
  };
  const watcher = watchParticipants(message, "spaces/abc", {
    intervalMs: 5,
    inspect: async () => ({
      kind: "live",
      count: 2,
      participants: [signedIn("Moath Ali"), anonymous()],
      conferenceRecord: "conferenceRecords/abc",
    }),
  });
  await sleep(30);
  watcher.stop();

  check("the header survives", edits[0]?.startsWith(base), true);
  check("names are derived from the participants", edits[0]?.endsWith("👤 2 (Moath, Guest)"), true);
}

say(`\n${fail === 0 ? "ALL PASSED" : fail + " FAILED"}`);
process.exitCode = fail ? 1 : 0;
