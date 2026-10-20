/**
 * Writing a value into a .env file.
 *
 * `npm run auth` used to print the refresh token and rely on someone copying
 * it into .env by hand. That step is easy to get wrong - paste it into the
 * wrong file, add a second line instead of replacing the first, forget to save
 * - and when it goes wrong the only symptom is `invalid_grant`, which looks
 * like a server problem rather than a copy-paste one.
 *
 * So the tool writes the file itself.
 */
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readEnvValue, setEnvValue, setEnvValues, envFilePath } from "../src/envFile.js";

const out = [];
const say = (s) => { out.push(s); writeFileSync(new URL("env-file-test.txt", import.meta.url), out.join("\n") + "\n", "utf8"); };

let fail = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  const detail = ok ? "" : ` want ${JSON.stringify(want)}`;
  say(`  ${ok ? "PASS" : "FAIL"}  ${label.padEnd(52)} got ${JSON.stringify(got)}${detail}`);
};

const tmp = mkdtempSync(path.join(tmpdir(), "meetbot-env-"));
const file = path.join(tmp, ".env");

say("=== reading ===");
check("a missing file reads as null", readEnvValue(file, "GOOGLE_REFRESH_TOKEN"), null);

writeFileSync(file, "DISCORD_TOKEN=abc\nGOOGLE_REFRESH_TOKEN=old-token\nMAIN_GUILD_ID=123\n", "utf8");
check("a value reads back", readEnvValue(file, "GOOGLE_REFRESH_TOKEN"), "old-token");
check("another value reads back", readEnvValue(file, "MAIN_GUILD_ID"), "123");
check("a missing key reads as null", readEnvValue(file, "NOT_SET"), null);

say("\n=== writing replaces the line in place ===");
setEnvValue(file, "GOOGLE_REFRESH_TOKEN", "new-token");
check("the value is the new one", readEnvValue(file, "GOOGLE_REFRESH_TOKEN"), "new-token");
check("the line count is unchanged",
  readFileSync(file, "utf8").trim().split("\n").length, 3);
check("the neighbours are untouched", readEnvValue(file, "DISCORD_TOKEN"), "abc");
check("and the other one too", readEnvValue(file, "MAIN_GUILD_ID"), "123");

say("\n=== writing a key that isn't there yet appends it ===");
setEnvValue(file, "NEW_KEY", "hello");
check("the new key reads back", readEnvValue(file, "NEW_KEY"), "hello");
check("the file ends with a newline", readFileSync(file, "utf8").endsWith("\n"), true);
check("and still has the old value", readEnvValue(file, "GOOGLE_REFRESH_TOKEN"), "new-token");

say("\n=== a file with no trailing newline still works ===");
writeFileSync(file, "A=1\nB=2", "utf8");
setEnvValue(file, "C", "3");
check("the appended line is there", readEnvValue(file, "C"), "3");
check("the last original line is intact", readEnvValue(file, "B"), "2");
check("and it ends with a newline", readFileSync(file, "utf8").endsWith("\n"), true);

say("\n=== a value with spaces and symbols survives ===");
setEnvValue(file, "TRICKY", "a b/c+d=e");
check("it reads back exactly", readEnvValue(file, "TRICKY"), "a b/c+d=e");

say("\n=== several values at once ===");
setEnvValues(file, { X: "1", Y: "2" });
check("the first is there", readEnvValue(file, "X"), "1");
check("the second is there", readEnvValue(file, "Y"), "2");

say("\n=== the path helper ===");
check("it points at the project root's .env",
  envFilePath("C:/some/where/src/getToken.js").replace(/\\/g, "/"),
  "C:/some/where/.env");

say(`\n${fail === 0 ? "ALL PASSED" : fail + " FAILED"}`);
rmSync(tmp, { recursive: true, force: true });
process.exitCode = fail ? 1 : 0;
