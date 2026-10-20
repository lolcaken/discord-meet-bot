/**
 * Which spaces belong to a server.
 *
 * Two places hold them: `rooms.json` (the standing rooms - the slots, one
 * code each) and `spaces.json` (the links the bot handed out). The standing
 * rooms are the ones people actually meet in, and they used to be missing
 * from the lookup entirely.
 *
 * The codes are what identify a space across the API, because the canonical
 * space name is not something the bot can derive from a meeting code.
 */
import { writeFileSync } from "node:fs";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync as wf } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const tmp = mkdtempSync(path.join(tmpdir(), "meetbot-codes-"));
process.env.DATA_DIR = tmp;

const out = [];
const say = (s) => { out.push(s); writeFileSync(new URL("server-codes-test.txt", import.meta.url), out.join("\n") + "\n", "utf8"); };

let fail = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  const detail = ok ? "" : ` want ${JSON.stringify(want)}`;
  say(`  ${ok ? "PASS" : "FAIL"}  ${label.padEnd(52)} got ${JSON.stringify(got)}${detail}`);
};

const GUILD = "111111111111111111";
const scope = { guildId: GUILD };

const { serverCodesFor } = await import("../src/serverCodes.js");

say("=== a server with nothing in it ===");
{
  check("it has no codes", await serverCodesFor(scope), []);
}

say("\n=== the standing rooms are its codes ===");
{
  mkdirSync(path.join(tmp, "guilds", GUILD), { recursive: true });
  wf(
    path.join(tmp, "guilds", GUILD, "rooms.json"),
    JSON.stringify({ 1: "ggv-nove-xkr", 2: "dbp-ttaz-vuc" }),
    "utf8"
  );
  const codes = await serverCodesFor(scope);
  check("both rooms are there", codes.includes("ggv-nove-xkr"), true);
  check("and the other", codes.includes("dbp-ttaz-vuc"), true);
  check("there are two", codes.length, 2);
}

say("\n=== the links it handed out are its codes too ===");
{
  wf(
    path.join(tmp, "guilds", GUILD, "spaces.json"),
    JSON.stringify([
      { name: "spaces/abc", code: "aaa-bbb-ccc", uri: "https://meet.google.com/aaa-bbb-ccc" },
      { name: "spaces/def", code: "ddd-eee-fff", uri: "https://meet.google.com/ddd-eee-fff" },
    ]),
    "utf8"
  );
  const codes = await serverCodesFor(scope);
  check("the handed-out link is there", codes.includes("aaa-bbb-ccc"), true);
  check("and the other", codes.includes("ddd-eee-fff"), true);
  check("the standing rooms are still there", codes.includes("ggv-nove-xkr"), true);
  check("there are four in all", codes.length, 4);
}

say("\n=== a broken file is not a reason to fail ===");
{
  wf(path.join(tmp, "guilds", GUILD, "spaces.json"), "{ not json", "utf8");
  const codes = await serverCodesFor(scope);
  check("the standing rooms still come back", codes.includes("ggv-nove-xkr"), true);
  check("and nothing exploded", Array.isArray(codes), true);
}

say(`\n${fail === 0 ? "ALL PASSED" : fail + " FAILED"}`);
rmSync(tmp, { recursive: true, force: true });
process.exitCode = fail ? 1 : 0;
