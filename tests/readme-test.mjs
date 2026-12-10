/**
 * The README and the registered commands must agree.
 *
 * The command table in the README was written by hand, and the descriptions
 * live in deploy-commands.js. Nothing kept them in step, so a renamed command
 * or a new one would quietly leave the README lying.
 *
 * This checks the two against each other rather than generating the README,
 * which keeps the prose in it - the explanations of what a command is for -
 * while making sure the command names and slash forms cannot drift.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { allCommands } from "../src/deploy-commands.js";

const out = [];
const say = (s) => { out.push(s); writeFileSync(new URL("readme-test.txt", import.meta.url), out.join("\n") + "\n", "utf8"); };

let fail = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  say(`  ${ok ? "PASS" : "FAIL"}  ${label.padEnd(56)} got ${JSON.stringify(got)}${ok ? "" : ` want ${JSON.stringify(want)}`}`);
};

const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");

// The command table: the rows between the header and the first line that
// isn't a table row. Read the file as one string and work on \r\n too, since
// git may check the README out with Windows line endings.
const tableStart = readme.indexOf("| Type this | Or use | What happens |");
const tableLines = readme.slice(tableStart).split(/\r?\n/);
const rows = [];
for (const line of tableLines.slice(1)) {
  if (!line.startsWith("|")) break;
  if (line.includes("---")) continue;
  rows.push(line);
}
const table = rows.join("\n");
say("=== every registered command is in the README table ===");
const commands = allCommands();
say(`  registered: ${commands.join(", ")}\n`);

for (const name of commands) {
  // The table writes `/schedule minutes:30 ...`, so the name is followed by
  // more text in some rows - match the name, not the whole cell.
  check(`/${name} is in the table`, new RegExp(`\`/${name}(\`|[\\s])`).test(table), true);
}

say("\n=== every slash form in the table is a real command ===");
const slashForms = [...table.matchAll(/`\/([a-z]+)/g)].map((m) => m[1]);
for (const name of [...new Set(slashForms)]) {
  check(`/${name} is registered`, commands.includes(name), true);
}

say("\n=== the typed commands are in the table too ===");
// These have no slash form, so they are only in the "Type this" column.
for (const name of ["cd", "meet", "meet2", "last"]) {
  check(`${name} is typed in the table`, table.includes(`\`${name}\``), true);
}

say("\n=== the command names are not invented ===");
// A name in the table that the bot doesn't register is a leftover.
const typed = [...table.matchAll(/`([a-z0-9]+)`/g)].map((m) => m[1]);
const KNOWN_TYPED = new Set([
  "cd", "meet", "meet2", "meet3", "meet4", "rand", "last", "servers",
  "roster", "globalroster", "globallast", "giverole",
  "rooms", "pingme", "leaderboard", "lb", "recent", "privatemeet",
]);
const unknown = [...new Set(typed)].filter((n) => !KNOWN_TYPED.has(n) && !commands.includes(n));
check("no invented commands in the table", unknown, []);

say("\n=== the README says the same thing the code does ===");
check("there are 16 registered commands", commands.length, 16);
check("the table has 19 rows", rows.length, 19);
check("`last` is typed-only, with no slash form",
  table.includes("| `last` | — |"), true);

say(`\n${fail === 0 ? "ALL PASSED" : fail + " FAILED"}`);
process.exitCode = fail ? 1 : 0;
