/**
 * Friend-group features: named standing rooms, Call Squad opt-in and squad
 * ping mode, hangout leaderboard, recent calls, and the sweeper marking
 * the original post ended. Pure helpers are exercised directly; handlers
 * run against fake interactions with the Meet API injected or unused.
 */
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const tmp = mkdtempSync(path.join(tmpdir(), "meetbot-friends-"));
process.env.DATA_DIR = tmp;
process.env.GOOGLE_CLIENT_ID ??= "test-client";
process.env.GOOGLE_CLIENT_SECRET ??= "test-secret";
process.env.GOOGLE_REFRESH_TOKEN ??= "test-refresh";

const out = [];
const say = (s) => { out.push(s); writeFileSync(new URL("friends-test.txt", import.meta.url), out.join("\n") + "\n", "utf8"); };

let fail = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  say(`  ${ok ? "PASS" : "FAIL"}  ${label.padEnd(54)} got ${JSON.stringify(got)}${ok ? "" : ` want ${JSON.stringify(want)}`}`);
};

const { PermissionsBitField } = await import("discord.js");
const MANAGE_CHANNELS = PermissionsBitField.Flags.ManageChannels;
const MANAGE_ROLES = PermissionsBitField.Flags.ManageRoles;

const { loadRoomNames, setRoomName, roomSlotForAlias, normalizeRoomAlias } = await import("../src/roomNames.js");
const { writeJson, fileIn } = await import("../src/dataPaths.js");
const { handleRoomName, handleRooms } = await import("../src/commands/roomname.js");
const { handlePingMe, findSquadRoleId } = await import("../src/commands/squad.js");
const { meetPost } = await import("../src/meetPost.js");
const { aggregateLeaderboard, recentEndedCalls, renderLeaderboard, renderRecent } = await import("../src/commands/history.js");

const G = "1550540829112795187";
const URI = "https://meet.google.com/abc-defg-hij";
const signedIn = (name) => ({ signedinUser: { user: "users/x", displayName: name } });

say("=== room aliases: the store ===");
check("a fresh guild has no names", await loadRoomNames(G), {});
await setRoomName(G, "2", "Gaming");
check("the alias is stored lowercased", await loadRoomNames(G), { "2": "gaming" });
check("lookup is case-insensitive", await roomSlotForAlias(G, "GAMING"), "2");
check("an unknown word finds nothing", await roomSlotForAlias(G, "nope"), null);
await setRoomName(G, "3", "gaming");
check("an alias belongs to one slot at a time", await loadRoomNames(G), { "3": "gaming" });
await setRoomName(G, "3", null);
check("clearing removes it", await loadRoomNames(G), {});
check("reserved words are not aliases", normalizeRoomAlias("quiet"), null);
check("squad is not an alias", normalizeRoomAlias("squad"), null);
check("punctuation is not an alias", normalizeRoomAlias("my room!"), null);
let threw = false;
try { await setRoomName(G, "2", "quiet"); } catch { threw = true; }
check("setting a reserved alias throws", threw, true);
check("the failed set changed nothing", await loadRoomNames(G), {});

say("\n=== /roomname permissions ===");
const roomnameIx = (perms, { slot = 2, name = "gaming" } = {}) => ({
  guildId: G,
  guild: { id: G },
  channelId: "chan-1",
  user: { id: "1550540829112795301", username: "mod" },
  member: { permissions: { has: (f) => perms.includes(f) } },
  options: {
    getInteger: (k) => (k === "slot" ? slot : null),
    getString: (k) => (k === "name" ? name : null),
  },
  replies: [],
  deferred: false,
  replied: false,
  async reply(p) { this.replies.push(p); this.replied = true; },
  async editReply(p) { this.replies.push(p); },
});

{
  const ix = roomnameIx([]);
  await handleRoomName(ix);
  check("no permission, no rename", ix.replies[0]?.content?.includes("Manage Channels"), true);
  check("and nothing was stored", await loadRoomNames(G), {});
}
{
  const ix = roomnameIx([MANAGE_CHANNELS], { slot: 3, name: "Movie" });
  await handleRoomName(ix);
  check("Manage Channels may name a room", ix.replies[0]?.content?.includes("movie"), true);
  check("and it stuck (lowercased)", await loadRoomNames(G), { "3": "movie" });
}
{
  const ix = roomnameIx([MANAGE_CHANNELS], { slot: 1, name: "quiet" });
  await handleRoomName(ix);
  check("an unusable name is explained, not stored", ix.replies[0]?.content?.includes("doesn't work"), true);
  check("slot 1 stayed unnamed", (await loadRoomNames(G))["1"], undefined);
}

say("\n=== /rooms lists rooms with aliases and live counts ===");
await setRoomName(G, "2", "gaming");
await writeJson(fileIn({ guildId: G }, "rooms.json"), { "1": "aaa-bbbb-ccc", "2": "ddd-eeee-fff" });
{
  const replies = [];
  const ix = {
    guildId: G,
    channelId: "chan-rooms",
    user: { id: "1550540829112795301", username: "mod" },
    options: { getString: () => null, getBoolean: () => null },
    replies,
    deferred: false,
    replied: false,
    async reply(p) { replies.push(p); this.replied = true; },
    async editReply(p) { replies.push(p); },
  };
  const inspect = async (entry) =>
    entry.name === "spaces/aaa-bbbb-ccc"
      ? { kind: "live", count: 2, participants: [signedIn("Moath Ali"), signedIn("Sara Kim")], names: ["Moath", "Sara"], conferenceRecord: "cr/1", space: { name: entry.name } }
      : { kind: "empty", count: 0, participants: [], names: [], conferenceRecord: null, space: { name: entry.name } };
  await handleRooms(ix, { inspect });
  const body = String(replies[0]?.content ?? replies[0] ?? "");
  say("\n" + body.split("\n").map((l) => "  | " + l).join("\n") + "\n");
  check("slot 1 shows as plain meet with its code", body.includes("aaa-bbbb-ccc"), true);
  check("slot 2 shows its alias", body.includes("meet gaming"), true);
  check("the live named count shows", body.includes("👤 2 (Moath, Sara)"), true);
  check("the empty room shows zero", body.includes("👤 0"), true);
}

say("\n=== squad-mode posts ===");
check("squad ping names only the role",
  meetPost(URI, { topic: "movie night", pingMode: "squad", squadRoleId: "123456789012345678" }),
  {
    content: `<@&123456789012345678> join meet!! — movie night\n${URI}`,
    allowedMentions: { parse: [], roles: ["123456789012345678"] },
  });
check("squad mode without a role pings nobody",
  meetPost(URI, { topic: "movie night", pingMode: "squad" }),
  { content: `join meet!! — movie night\n${URI}`, allowedMentions: { parse: [] } });

say("\n=== /pingme toggles the Call Squad role ===");
const makeSquadGuild = (botCanManage) => {
  const created = [];
  const botMember = {
    permissions: { has: (f) => botCanManage && f === MANAGE_ROLES },
    roles: { highest: { position: 10, name: "Bot" } },
  };
  const guild = {
    id: G,
    roles: {
      cache: new Map(),
      create: async (opts) => {
        created.push(opts);
        const made = { id: "role-squad", name: opts.name, position: 1, managed: false };
        guild.roles.cache.set(made.id, made);
        return made;
      },
    },
    members: {
      me: botMember,
      cache: new Map(),
      fetch: async () => null,
    },
  };
  return { guild, botMember, created };
};
const squadIx = (guild, caller) => ({
  guild,
  guildId: G,
  channelId: "chan-1",
  user: { id: caller.id, username: caller.user.username },
  member: caller,
  client: { user: { id: "bot-user" } },
  options: {},
  replies: [],
  deferred: false,
  replied: false,
  async reply(p) { this.replies.push(p); this.replied = true; },
  async editReply(p) { this.replies.push(p); },
});
const makeCaller = () => {
  const added = [];
  const removed = [];
  const caller = {
    id: "1550540829112795401",
    user: { username: "moath" },
    roles: {
      cache: new Map(),
      highest: { position: 2, name: "Member" },
      add: async (id) => { added.push(id); caller.roles.cache.set(id, true); },
      remove: async (id) => { removed.push(id); caller.roles.cache.delete(id); },
    },
  };
  return { caller, added, removed };
};

{
  const { guild, created } = makeSquadGuild(true);
  const { caller, added, removed } = makeCaller();
  const ix1 = squadIx(guild, caller);
  await handlePingMe(ix1);
  check("first toggle creates the role", created.map((c) => c.name), ["Call Squad"]);
  check("and joins the caller to it", added, ["role-squad"]);
  check("with a clear confirmation", ix1.replies[0]?.content?.includes("You're in"), true);
  check("the role is findable by squad posts", findSquadRoleId(guild), "role-squad");

  const ix2 = squadIx(guild, caller);
  await handlePingMe(ix2);
  check("second toggle leaves without recreating", [created.length, removed], [1, ["role-squad"]]);
  check("with a clear goodbye", ix2.replies[0]?.content?.includes("You've left"), true);
}
{
  const { guild, created } = makeSquadGuild(false);
  const { caller } = makeCaller();
  const ix = squadIx(guild, caller);
  await handlePingMe(ix);
  check("without bot Manage Roles it says so", ix.replies[0]?.content?.includes("Manage Roles"), true);
  check("and creates nothing", created.length, 0);
}

say("\n=== leaderboard and recent calls (pure aggregation) ===");
const at = (iso) => ({ earliestStartTime: iso.from, latestEndTime: iso.to });
const NOW = Date.parse("2026-10-20T12:00:00.000Z");
const histCalls = [
  {
    code: "aaa-bbbb-ccc", reportedAt: "2026-10-20T11:00:00.000Z", startedAt: "2026-10-20T10:00:00.000Z",
    attendees: [
      { signedinUser: { displayName: "Alice Smith" }, ...at({ from: "2026-10-20T10:00:00.000Z", to: "2026-10-20T11:00:00.000Z" }) },
      { signedinUser: { displayName: "Bob Jones" }, ...at({ from: "2026-10-20T10:30:00.000Z", to: "2026-10-20T11:00:00.000Z" }) },
    ],
  },
  {
    code: "ddd-eeee-fff", reportedAt: "2026-10-10T11:00:00.000Z", startedAt: "2026-10-10T10:00:00.000Z",
    attendees: [
      { signedinUser: { displayName: "Alice Smith" }, ...at({ from: "2026-10-10T10:00:00.000Z", to: "2026-10-10T10:30:00.000Z" }) },
      { anonymousUser: { displayName: "" }, ...at({ from: "2026-10-10T10:00:00.000Z", to: "2026-10-10T10:30:00.000Z" }) },
    ],
  },
  { code: "ggg-hhhh-iii", reportedAt: "2026-10-19T09:00:00.000Z", startedAt: "2026-10-19T09:00:00.000Z", attendees: [] },
];

const allRows = aggregateLeaderboard(histCalls, { range: "all", now: NOW });
check("all-time ranks Alice first (90m over 2 calls)",
  [allRows[0]?.name, allRows[0]?.totalMs, allRows[0]?.calls], ["Alice", 5_400_000, 2]);
check("then the 30m pair, name order on the tie",
  allRows.slice(1).map((r) => r.name), ["Bob", "Guest"]);
const weekRows = aggregateLeaderboard(histCalls, { range: "week", now: NOW });
check("this week drops the 8-days-ago call", weekRows.map((r) => [r.name, r.calls]),
  [["Alice", 1], ["Bob", 1]]);
check("the rendered board names the leader", renderLeaderboard(allRows).includes("1. Alice — 1h 30m in 2 call(s)"), true);
check("an empty board says so", renderLeaderboard([], "week"), "No hangouts recorded in the last week yet.");

const recent = recentEndedCalls(histCalls);
check("recent is newest first", recent[0]?.code, "aaa-bbbb-ccc");
check("recent carries deduped names", recent.find((c) => c.code === "aaa-bbbb-ccc")?.names, ["Alice", "Bob"]);
check("recent carries the call span", recent.find((c) => c.code === "aaa-bbbb-ccc")?.durationMs, 3_600_000);
check("the rendered recent uses relative timestamps",
  renderRecent(recent).includes(`<t:${Math.floor(Date.parse("2026-10-20T11:00:00.000Z") / 1000)}:R>`), true);
check("an empty recent says so", renderRecent([]), "No ended calls recorded yet.");

say("\n=== the sweeper marks the original post ended (and keeps private quiet) ===");
{
  const { recordCall } = await import("../src/callStore.js");
  const { sweepCalls } = await import("../src/callSweeper.js");
  const scope = { guildId: G };
  await recordCall(scope, {
    conferenceId: "conf-pub", code: "pub-pub-pub", uri: "https://meet.google.com/pub-pub-pub",
    channelId: "chan-1", messageId: "msg-pub", startedAt: "2026-10-20T10:00:00.000Z",
  });
  await recordCall(scope, {
    conferenceId: "conf-priv", code: "priv-priv-pr", uri: "https://meet.google.com/priv-priv-pr",
    channelId: "chan-1", messageId: "msg-priv", startedAt: "2026-10-20T10:00:00.000Z", private: true,
  });

  const originalPub = {
    id: "msg-pub",
    content: "@everyone join meet!!\nhttps://meet.google.com/pub-pub-pub\n👤 2 (Alice, Bob)",
    replies: [],
    edits: [],
    async reply(p) { this.replies.push(p); },
    async edit(p) { this.edits.push(p); this.content = p.content; },
  };
  const originalPriv = {
    id: "msg-priv",
    content: "join meet!!\nhttps://meet.google.com/priv-priv-pr\n👤 1 (Alice)",
    replies: [],
    edits: [],
    async reply(p) { this.replies.push(p); },
    async edit(p) { this.edits.push(p); this.content = p.content; },
  };
  const sent = [];
  const channel = {
    messages: { fetch: async (id) => (id === "msg-pub" ? originalPub : originalPriv) },
    send: async (p) => { sent.push(p); },
  };
  const client = { channels: { fetch: async () => channel } };
  const endedAt = "2026-10-20T10:30:00.000Z";

  const outcome = await sweepCalls({
    client,
    now: Date.parse("2026-10-20T10:36:00.000Z"),
    getConferenceRecord: async () => ({ startTime: "2026-10-20T10:00:00.000Z", endTime: endedAt }),
    listParticipants: async () => ({
      participants: [{
        signedinUser: { displayName: "Alice Smith" },
        earliestStartTime: "2026-10-20T10:00:00.000Z",
        latestEndTime: endedAt,
      }],
    }),
  });

  check("both calls were handled", outcome.reported, 2);
  check("only the public call got a recap reply", [originalPub.replies.length, originalPriv.replies.length], [1, 0]);
  check("nothing was sent unthreaded", sent.length, 0);
  check("the public original was edited once", originalPub.edits.length, 1);
  check("its presence line now reads ended",
    originalPub.edits[0]?.content?.endsWith("Call ended (30m)"), true);
  check("its header lines survived the edit",
    originalPub.edits[0]?.content?.startsWith("@everyone join meet!!\nhttps://meet.google.com/pub-pub-pub\n"), true);
  check("the private original was left completely alone",
    [originalPriv.replies.length, originalPriv.edits.length], [0, 0]);
}

say(`\n${fail === 0 ? "ALL PASSED" : fail + " FAILED"}`);
rmSync(tmp, { recursive: true, force: true });
process.exitCode = fail ? 1 : 0;
