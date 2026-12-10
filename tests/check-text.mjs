import { parseTextCommand } from "../src/textCommands.js";

let pass = 0;
let fail = 0;

const is = (input, want, label) => {
  const got = parseTextCommand(input);
  const gotStr = got ? JSON.stringify(got) : "null";
  const wantStr = want === null ? "null" : JSON.stringify(want);
  const ok = gotStr === wantStr;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${JSON.stringify(input)}  ${label}`);
  if (!ok) console.log(`         want ${wantStr}\n         got  ${gotStr}`);
  ok ? pass++ : fail++;
};

  // The args key only appears when the command was given arguments.
  const cmd = (n, args) => (args ? { name: n, options: { name: n, args } } : { name: n, options: { name: n } });

console.log("--- text: must NOT fire ---");
is("lets meet tomorrow", null, "sentence containing meet");
is("i met him today", null, "met");
is("meeting at 3", null, "meeting");
is("last night's plans", null, "last in a sentence");
is("see you last", null, "last with trailing words");
is("what servers are you in", null, "servers in a sentence");
is("the end of it", null, "sentence starting end");
is("lock the door", null, "lock is not a text command");
is("roster", cmd("roster"), "roster -> the owner list");
is("globalroster", cmd("globalroster"), "globalroster -> the owner list across servers");
is("globallast", cmd("globallast"), "globallast -> live meetings across servers");

is("giverole", null, "giverole with no arguments does nothing");
is("giverole @someone Admin", cmd("giverole", "@someone Admin"), "giverole with arguments");
is("giverole in a sentence", cmd("giverole", "in a sentence"), "giverole takes the rest as arguments");
is("history", null, "history removed");
is("artifacts", null, "artifacts removed");
is("schedule 30", null, "schedule not text-triggered");
is("end", null, "end is slash-only");
is("/meet", null, "slash path");
is("/end", null, "slash path");
is("", null, "empty");
is("   ", null, "whitespace");
is(null, null, "null");
is(undefined, null, "undefined");
is(42, null, "number");

console.log("\n--- text: must fire ---");
is("meet", cmd("meet"), "bare meet -> preloaded link 1");
is("meet movie night", { name: "meet", options: { name: "meet", topic: "movie night" } }, "meet with a topic");
is("meet quiet", { name: "meet", options: { name: "meet", ping: false, ping_mode: "quiet" } }, "meet quiet posts without a ping");
is("meet2 quiet valorant", { name: "meet2", options: { name: "meet2", ping: false, ping_mode: "quiet", topic: "valorant" } }, "meet2 quiet with a topic");
is("rand movie night", { name: "rand", options: { name: "rand", topic: "movie night" } }, "rand with a topic");
is("cd", cmd("meet"), "cd is an alias for meet");
is("!cd", cmd("meet"), "!cd alias");
is("CD", cmd("meet"), "CD uppercase alias");
is("!meet", cmd("meet"), "bang prefixed");
is("!!meet", cmd("meet"), "double bang prefix");
is("~meet", cmd("meet"), "tilde prefix");
is("meet!", cmd("meet"), "trailing punctuation on the word");
is("rand.", cmd("rand"), "trailing period on the word");
is("MEET", cmd("meet"), "uppercase");
is("  meet  ", cmd("meet"), "padded");
is("rand", cmd("rand"), "rand -> pooled");
is("last", cmd("last"), "last -> newest meeting with people");
is("servers", cmd("servers"), "servers -> the server list");
is("meet2", cmd("meet2"), "meet2");
is("meet3", cmd("meet3"), "meet3");
is("meet4", cmd("meet4"), "meet4");
is("meet9", cmd("meet9"), "unknown slot still parses (handler ignores)");
is("meet12", cmd("meet12"), "multi-digit slot");

console.log("\n--- text: near-misses on cd must NOT fire ---");
is("cd ", cmd("meet"), "trailing space is still the command");
is(" cdd", null, "cdd is not cd");
is("cdd", null, "cdd");
is("c", null, "single letter");
is("cdx", null, "cd prefix");

console.log("\n--- text: meet1 is NOT a command (meet is slot 1) ---");
is("meet1", null, "typed meet1 does nothing");
is("meet1 is my favourite", null, "meet1 in a sentence");

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
