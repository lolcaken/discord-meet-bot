/**
 * The owner's per-server roster must actually answer.
 *
 * It used to reach for a bare `client` that only existed in the old
 * index.js, so the handler threw a ReferenceError and the user got "something
 * went wrong" instead of a roster. This calls the real handler and checks it
 * answers, rather than checking the source for a string.
 */
import { writeFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const tmp = mkdtempSync(path.join(tmpdir(), "meetbot-roster-"));
process.env.DATA_DIR = tmp;

// The import chain reaches googleMeet.js, which insists on credentials being
// present. The fake ones are never used - this test never calls the API.
process.env.GOOGLE_CLIENT_ID ??= "test-client";
process.env.GOOGLE_CLIENT_SECRET ??= "test-secret";
process.env.GOOGLE_REFRESH_TOKEN ??= "test-refresh";

const out = [];
const say = (s) => { out.push(s); writeFileSync(new URL("roster-test.txt", import.meta.url), out.join("\n") + "\n", "utf8"); };

let fail = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  say(`  ${ok ? "PASS" : "FAIL"}  ${label.padEnd(50)} got ${JSON.stringify(got)}${ok ? "" : ` want ${JSON.stringify(want)}`}`);
};

// The owner, so the handler gets past the ownership check.
const OWNER = "970921305899687967";
const GUILD = "111111111111111111";

const { handleOwnerOnly } = await import("../src/commands/owner.js");

const makeInteraction = () => {
  const replies = [];
  return {
    replies,
    interaction: {
      commandName: "roster",
      user: { id: OWNER, username: "owner" },
      guildId: GUILD,
      channelId: "222222222222222222",
      guild: { id: GUILD, name: "Test Guild" },
      channel: { name: "general" },
      // The client the handler should be using. Before the fix it reached for
      // a global `client` instead of this one.
      client: {
        guilds: {
          cache: new Map([
            [GUILD, { id: GUILD, name: "Test Guild", memberCount: 3 }],
          ]),
        },
      },
      isTextCommand: false,
      deferred: false,
      replied: false,
      async reply(payload) { replies.push(payload); return { content: String(payload) }; },
      async editReply(payload) { replies.push(payload); return { content: String(payload) }; },
    },
  };
};

say("=== the per-server roster answers instead of throwing ===");
{
  const m = makeInteraction();
  let threw = null;
  try {
    await handleOwnerOnly(m.interaction, "roster");
  } catch (err) {
    threw = err;
  }
  check("it did not throw", threw, null);
  if (threw) say(`      ${threw.name}: ${threw.message}`);
  check("it replied", m.replies.length, 1);
  check("the reply is the roster", String(m.replies[0] ?? "").includes("roster"), true);
}

say("\n=== the global roster answers too ===");
{
  const m = makeInteraction();
  let threw = null;
  try {
    await handleOwnerOnly(m.interaction, "globalroster");
  } catch (err) {
    threw = err;
  }
  check("it did not throw", threw, null);
  check("it replied", m.replies.length, 1);
}

say("\n=== a non-owner is still refused ===");
{
  const m = makeInteraction();
  m.interaction.user = { id: "123456789012345678", username: "someone" };
  await handleOwnerOnly(m.interaction, "roster");
  check("it replied with a refusal", m.replies.length, 1);
  check("the refusal names the owner", String(m.replies[0] ?? "").includes("970921305899687967"), true);
}

say(`\n${fail === 0 ? "ALL PASSED" : fail + " FAILED"}`);
rmSync(tmp, { recursive: true, force: true });
process.exitCode = fail ? 1 : 0;
