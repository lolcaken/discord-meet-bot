/**
 * The `last` command's two outcomes, built from the real source so the exact
 * strings the bot will post are checked.
 */
import { readFileSync, writeFileSync } from "node:fs";

const out = [];
const say = (s) => { out.push(s); writeFileSync(new URL("last-msg.txt", import.meta.url), out.join("\n") + "\n", "utf8"); };

let fail = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  say(`  ${ok ? "PASS" : "FAIL"}  ${label.padEnd(46)} got ${JSON.stringify(got)}${ok ? "" : ` want ${JSON.stringify(want)}`}`);
};

const src = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
const liveSrc = readFileSync(new URL("../src/liveMeetings.js", import.meta.url), "utf8");
// The post shape and the `last` handler each have their own module now.
const postSrc = readFileSync(new URL("../src/meetPost.js", import.meta.url), "utf8");
const presenceSrc = readFileSync(new URL("../src/presence.js", import.meta.url), "utf8");
const liveCallsSrc = readFileSync(new URL("../src/liveCalls.js", import.meta.url), "utf8");
const lastSrc = readFileSync(new URL("../src/commands/last.js", import.meta.url), "utf8");
const watchSrc = readFileSync(new URL("../src/watchParticipants.js", import.meta.url), "utf8");

say("--- `last` is a meet post plus one quiet label line ---");
const meetPostSrc = /export const meetPost = \(uri, label\) => \(\{[\s\S]*?\n\}\);/.exec(postSrc)[0];
// Build the payload by running the real meetPost source. The `export` keyword
// is dropped, because a Function body is not a module.
const evalMeetPost = (uri, label) =>
  new Function("uri", "label", `${meetPostSrc.replace("export ", "")}\nreturn meetPost(uri, label);`)(uri, label);

const label = /export const LATEST_LABEL = "([^"]+)"/.exec(postSrc)[1];
const plain = evalMeetPost("https://meet.google.com/abc-defg-hij");
const tagged = evalMeetPost("https://meet.google.com/abc-defg-hij", label);

say("\n  meet (unchanged):\n" + plain.content.split("\n").map((l) => "  | " + l).join("\n"));
say("\n  last:\n" + tagged.content.split("\n").map((l) => "  | " + l).join("\n") + "\n");

check("the label is the latest word", label, "- latest -");
check("plain meet is byte-identical to before",
  plain.content, "@everyone join meet!!\nhttps://meet.google.com/abc-defg-hij");
check("last keeps the classic first line",
  tagged.content.split("\n")[0], "@everyone join meet!!");
check("last keeps the bare link",
  tagged.content.endsWith("https://meet.google.com/abc-defg-hij"), true);
check("the label sits directly above the link",
  tagged.content.split("\n").slice(-2, -1)[0], label);
check("last is exactly three lines before the counter",
  tagged.content.split("\n").length, 3);
check("pings everyone", JSON.stringify(tagged.allowedMentions), '{"parse":["everyone"]}');

say("\n--- no emoji in the label ---");
const glyph = /\p{Extended_Pictographic}/u;
check("the label is plain text", glyph.test(label), false);
check("no emoji anywhere in the last post", glyph.test(tagged.content), false);
check("the counter emoji still exists for the watcher",
  /export const COUNTER_EMOJI = "\\u\{1F464\}"/.test(presenceSrc), true);

say("\n--- the counter is live, added by the shared watcher ---");
const handler = /export async function handleLast\([\s\S]*?\n\}/.exec(lastSrc)[0];
check("hands the message to watchParticipants", /watchParticipants\(message, call\.space/.test(handler), true);
check("posts via meetPost with the label",
  /meetPost\([\s\S]*?LATEST_LABEL\)/.test(handler), true);
check("the label is passed as a constant", handler.includes("LATEST_LABEL"), true);
check("asks the Meet API, not the bot's memory", handler.includes("findLiveCalls("), true);
check("takes the call from the scan", handler.includes("const call = scan.call"), true);

say("\n--- scan behaviour ---");
check("servers only", handler.includes("if (!interaction.guildId) return"), true);
check("never mints a space", handler.includes("createOpenMeetSpace") === false, true);
check("skips spaces with no conference",
  liveSrc.includes('if (!conferenceRecord) {') && liveSrc.includes("conferenceRecord: null"), true);
check("skips unreadable spaces", handler.includes("unreadable"), true);
check("stops at the first one with people", liveSrc.includes('if (result.kind === "live")'), true);
check("it asks the API for the account's calls", lastSrc.includes("findLiveCalls"), true);
check("the scan is bounded", /DEFAULT_SCAN_LIMIT = 8/.test(liveCallsSrc), true);
check("no channel preference remains", /recentSpaces/.test(lastSrc), false);
check("has its own cooldown gate", handler.includes("cooldowns.last.remaining"), true);
check("logs when it finds one", handler.includes("last.posted"), true);
check("logs when it doesn't", handler.includes("last.empty"), true);
check("it says so when it could not read them", handler.includes("couldn't read the meetings"), true);

say("\n--- empty case ---");
check('says exactly "No people active rn lol"', lastSrc.includes('"No people active rn lol"'), true);

say("\n--- the other four paths are untouched ---");
// The call sites live in the command modules now; only `last` passes a label.
const allCmd = ["meet.js", "room.js"]
  .map((f) => readFileSync(new URL(`../src/commands/${f}`, import.meta.url), "utf8"))
  .join("\n");
const others = allCmd.match(/meetPost\((?!entry\.uri)[^)]*\)/g) || [];
check("four call sites pass no label", others.length, 4);
check("no emoji crept into any meet post", glyph.test(plain.content), false);

say("\n--- wired into the typed path ---");
const routesSrc = readFileSync(new URL("../src/routes.js", import.meta.url), "utf8");
check("parser knows the word", /"last"/.test(readFileSync(new URL("../src/textCommands.js", import.meta.url), "utf8")), true);
check("dispatched before the meet regex",
  routesSrc.indexOf('if (name === "last")') < routesSrc.indexOf("const room = ROOM.exec(name)"), true);
check("returns after handling", /if \(name === "last"\) return \{ handler: "last" \};/.test(routesSrc), true);

say(`\n${fail === 0 ? "ALL PASSED" : fail + " FAILED"}`);
process.exitCode = fail ? 1 : 0;
