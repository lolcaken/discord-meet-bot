/**
 * `/privatemeet`: links go only to chosen people by DM — never the server
 * channel — while staying recorded, logged, and visible to the owner's
 * globallast. `last`/`who` must never match a private code.
 */
import { writeFileSync, mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const tmp = mkdtempSync(path.join(tmpdir(), "meetbot-private-"));
process.env.DATA_DIR = tmp;
process.env.GOOGLE_CLIENT_ID ??= "test-client";
process.env.GOOGLE_CLIENT_SECRET ??= "test-secret";
process.env.GOOGLE_REFRESH_TOKEN ??= "test-refresh";

const out = [];
const say = (s) => { out.push(s); writeFileSync(new URL("private-meet-test.txt", import.meta.url), out.join("\n") + "\n", "utf8"); };

let fail = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  say(`  ${ok ? "PASS" : "FAIL"}  ${label.padEnd(56)} got ${JSON.stringify(got)}${ok ? "" : ` want ${JSON.stringify(want)}`}`);
};

const { writeJson, readJson, fileIn } = await import("../src/dataPaths.js");
const { serverCodesFor, allPrivateCodes } = await import("../src/serverCodes.js");
const { parseTextCommand } = await import("../src/textCommands.js");
const { handlePrivateMeet, handlePrivateMeetComponent, SELECT_CUSTOM_ID, JUST_ME_CUSTOM_ID } =
  await import("../src/commands/privatemeet.js");

const G = "1550540829112795187";
const AUTHOR = { id: "1550540829112795301", username: "author" };
const ALICE = { id: "1550540829112795302", username: "alice" };
const BOB = { id: "1550540829112795303", username: "bob" };
const CLOSED = { id: "1550540829112795304", username: "closeddm" };
const SPACE = { name: "spaces/CANON1", meetingCode: "abc-defg-hij", meetingUri: "https://meet.google.com/abc-defg-hij" };

const dmMessage = (user) => ({
  id: `dm-${user.id}`,
  channelId: `dmchan-${user.id}`,
  content: "",
  edits: [],
  async edit(p) { this.edits.push(p); this.content = p.content; },
});

const makeDeps = () => {
  const dms = [];
  const watches = [];
  let mints = 0;
  return {
    dms,
    watches,
    get mints() { return mints; },
    deps: {
      mintSpace: async () => { mints++; return SPACE; },
      sendDM: async (user, payload) => {
        if (user.id === CLOSED.id) {
          throw Object.assign(new Error("Cannot send messages to this user"), { code: 50007 });
        }
        dms.push({ user, payload });
        return dmMessage(user);
      },
      watch: (message, spaceRef, opts) => { watches.push({ message, spaceRef, opts }); return { stop() {} }; },
    },
  };
};

const fakeIx = (over = {}) => {
  const replies = [];
  const edits = [];
  const ix = {
    guildId: G,
    guild: { id: G },
    channelId: "chan-1",
    commandName: "privatemeet",
    isTextCommand: false,
    user: AUTHOR,
    member: null,
    mentions: { users: new Map() },
    options: {
      getString: () => null,
      getUser: () => null,
      getBoolean: () => null,
    },
    replies,
    edits,
    deferred: false,
    replied: false,
    deferOpts: null,
    async deferReply(opts) { this.deferred = true; this.deferOpts = opts ?? {}; },
    async reply(p) { replies.push(p); this.replied = true; return dmMessage(AUTHOR); },
    async editReply(p) { edits.push(p); this.replied = true; return { id: "pick-1", content: "", edit: async () => {} }; },
    ...over,
  };
  return ix;
};

const publicText = (ix) =>
  [...ix.replies, ...ix.edits].map((p) => (typeof p === "string" ? p : p?.content ?? "")).join("\n");

say("=== serverCodesFor keeps private codes out of last/who ===");
await writeJson(fileIn({ guildId: G }, "spaces.json"), [
  { name: "spaces/pub", code: "pub-pub-pub", private: false },
  { name: "spaces/priv", code: "priv-priv-pr", private: true },
]);
await writeJson(fileIn({ guildId: G }, "rooms.json"), { "1": "room-room-roo" });
check("default excludes private, keeps public + rooms",
  (await serverCodesFor({ guildId: G })).sort(), ["pub-pub-pub", "room-room-roo"]);
check("includePrivate brings it back",
  (await serverCodesFor({ guildId: G }, { includePrivate: true })).includes("priv-priv-pr"), true);
check("the account-wide private set has it", (await allPrivateCodes()).has("priv-priv-pr"), true);

say("\n=== typed parsing ===");
check("bare privatemeet", parseTextCommand("privatemeet"),
  { name: "privatemeet", options: { name: "privatemeet" } });
check("mentions only, no topic",
  parseTextCommand(`privatemeet <@${ALICE.id}> <@${BOB.id}>`)?.options,
  { name: "privatemeet" });
check("mention plus topic",
  parseTextCommand(`privatemeet <@${ALICE.id}> movie night`)?.options,
  { name: "privatemeet", topic: "movie night" });
check("a sentence merely containing the word does not fire",
  parseTextCommand("say privatemeet hi"), null);
check("privatemeet inside a longer word does not fire",
  parseTextCommand("privatemeets are fun"), null);
check("the ! prefix and trailing punctuation parse the same",
  parseTextCommand(`!!privatemeet <@${ALICE.id}> movie`)?.options,
  { name: "privatemeet", topic: "movie" });
check("a ~ prefix works too", parseTextCommand("~privatemeet")?.name, "privatemeet");
check("trailing punctuation on the word is trimmed", parseTextCommand("privatemeet!")?.name, "privatemeet");

say("\n=== typed in a server: DM only, never the channel ===");
{
  const h = makeDeps();
  const ix = fakeIx({
    isTextCommand: true,
    mentions: { users: new Map([[ALICE.id, ALICE], [CLOSED.id, CLOSED]]) },
    options: { getString: () => null, topic: "movie night" },
  });
  await handlePrivateMeet(ix, h.deps);

  check("minted once", h.mints, 1);
  check("DMs went to author + alice", h.dms.map((d) => d.user.username), ["author", "alice"]);
  check("the DM payloads carry the link", h.dms.every((d) => d.payload.content.includes(SPACE.meetingUri)), true);
  check("the DM payloads carry the topic", h.dms[0].payload.content.includes("movie night"), true);
  check("each DM message is watched privately",
    h.watches.map((w) => [w.spaceRef, w.opts.privateMeet]), [
      ["spaces/CANON1", true],
      ["spaces/CANON1", true],
    ]);
  check("the DM text is exactly the yo-bro line plus the link",
    h.dms[0].payload.content,
    `yo bro <@${AUTHOR.id}> send la priv meet join — movie night\n${SPACE.meetingUri}`);
  check("the mention is scoped to that recipient only",
    h.dms[0].payload.allowedMentions, { parse: [], users: [AUTHOR.id] });
  const pub = publicText(ix);
  check("the channel never saw the link", pub.includes("meet.google.com"), false);
  check("the channel never saw the code", pub.includes("abc-defg-hij"), false);
  check("the ack names the closed-DM failure", pub.includes("closeddm"), true);
  check("the ack is a short no-link note", pub.includes("Sent the private link by DM"), true);

  const saved = await readJson(fileIn({ guildId: G }, "spaces.json"), []);
  const entry = saved.find((e) => e.code === "abc-defg-hij");
  check("the space was recorded private", entry?.private, true);
}

say("\n=== slash in a server with user options: ephemeral summary ===");
{
  const h = makeDeps();
  const ix = fakeIx({
    options: {
      getString: (k) => (k === "title" ? "movie" : null),
      getUser: (k) => ({ user1: ALICE, user2: BOB }[k] ?? null),
      getBoolean: () => null,
    },
  });
  await handlePrivateMeet(ix, h.deps);
  check("deferred ephemerally", ix.deferOpts, { ephemeral: true });
  check("the caller and both chosen users got DMs", h.dms.map((d) => d.user.username), ["author", "alice", "bob"]);
  check("the topic rode along", h.dms[0].payload.content.includes("movie"), true);
  const pub = publicText(ix);
  check("the summary names recipients", pub.includes("alice") && pub.includes("bob"), true);
  check("the summary has no link", pub.includes("meet.google.com"), false);
}

say("\n=== slash with no users: picker first, mint only on pick ===");
let pickerMessageId = null;
{
  const h = makeDeps();
  const ix = fakeIx();
  await handlePrivateMeet(ix, h.deps);
  const payload = ix.edits[0];
  const customIds = (payload?.components ?? []).flatMap((row) => (row.components ?? []).map((c) => c.data?.custom_id ?? c.customId));
  // discord.js builders serialize on access via toJSON in edits captured by
  // fakes as builder objects; read either shape.
  const ids = customIds.length ? customIds : (payload?.components ?? []).flatMap((row) =>
    (row.components ?? []).map((c) => (typeof c.toJSON === "function" ? c.toJSON().custom_id : c.customId)));
  check("the picker offers the select menu", ids.includes(SELECT_CUSTOM_ID), true);
  check("and the Just-me button", ids.includes(JUST_ME_CUSTOM_ID), true);
  check("nothing minted before a pick", h.mints, 0);

  // recover the picker message id the fake editReply handed back
  pickerMessageId = "pick-1";

  const updates = [];
  const wrongUser = {
    customId: SELECT_CUSTOM_ID,
    message: { id: pickerMessageId },
    user: ALICE,
    values: [BOB.id],
    guildId: G,
    channelId: "chan-1",
    client: { users: { cache: new Map([[BOB.id, BOB]]), fetch: async () => BOB } },
    options: { getString: () => null },
    async deferUpdate() {},
    async update(p) { updates.push(p); },
    async editReply(p) { updates.push(p); },
    async reply(p) { updates.push(p); },
  };
  await handlePrivateMeetComponent(wrongUser, h.deps);
  check("someone else cannot answer your picker", updates[0]?.content?.includes("isn't yours"), true);
  check("and still nothing minted", h.mints, 0);

  const ownerPick = { ...wrongUser, user: AUTHOR, values: [ALICE.id, CLOSED.id] };
  ownerPick.client = { users: { cache: new Map([[ALICE.id, ALICE], [CLOSED.id, CLOSED]]), fetch: async () => null } };
  ownerPick.update = async (p) => { updates.push(p); };
  ownerPick.deferUpdate = async () => {};
  ownerPick.editReply = async (p) => { updates.push(p); };
  await handlePrivateMeetComponent(ownerPick, h.deps);
  check("the owner's pick mints once", h.mints, 1);
  check("the caller's own copy plus alice got DMs", h.dms.map((d) => d.user.username), ["author", "alice"]);
  const summary = updates.map((u) => u.content).join("\n");
  check("the summary lists delivered and closed-DM failures",
    summary.includes("alice") && summary.includes("closeddm"), true);
  check("the summary has no link", summary.includes("meet.google.com"), false);
}

say("\n=== Just me button ===");
{
  const h = makeDeps();
  const ix = fakeIx();
  await handlePrivateMeet(ix, h.deps); // fresh picker, gets pick-1 again
  const updates = [];
  const press = {
    customId: JUST_ME_CUSTOM_ID,
    message: { id: "pick-1" },
    user: AUTHOR,
    guildId: G,
    channelId: "chan-1",
    client: { users: { cache: new Map(), fetch: async () => null } },
    options: { getString: () => null },
    async deferUpdate() {},
    async update(p) { updates.push(p); },
    async editReply(p) { updates.push(p); },
    async reply(p) { updates.push(p); },
  };
  await handlePrivateMeetComponent(press, h.deps);
  check("Just me DMs only the caller", h.dms.map((d) => d.user.username), ["author"]);
  check("and minted exactly once", h.mints, 1);
}

say("\n=== a picker full of bots still sends the caller their copy ===");
{
  const h = makeDeps();
  const ix = fakeIx();
  await handlePrivateMeet(ix, h.deps); // fresh picker for AUTHOR in chan-1
  const updates = [];
  const robot = { id: "1550540829112795399", username: "robot", bot: true };
  const pick = {
    customId: SELECT_CUSTOM_ID,
    message: { id: "pick-1" },
    user: AUTHOR,
    values: [robot.id],
    guildId: G,
    channelId: "chan-1",
    client: { users: { cache: new Map([[robot.id, robot]]), fetch: async () => robot } },
    options: { getString: () => null },
    async deferUpdate() {},
    async update(p) { updates.push(p); },
    async editReply(p) { updates.push(p); },
    async reply(p) { updates.push(p); },
  };
  await handlePrivateMeetComponent(pick, h.deps);
  check("the caller's own copy was minted", h.mints, 1);
  check("the caller is told it was delivered", updates.some((u) => String(u.content).includes("author")), true);
  check("only the caller was DM'd (the bot was skipped)", h.dms.map((d) => d.user.username), ["author"]);
}

say("\n=== a timed-out mint keeps the picker alive for a retry click ===");
{
  const { apiHint } = await import("../src/apiHint.js");
  check("a timeout gets a timeout answer",
    apiHint(new Error("The operation was aborted due to timeout")).includes("didn't respond in time"), true);
  check("other errors still fall back plainly",
    apiHint(new Error("fetch failed")), "Check the bot's logs for details.");

  const h = makeDeps();
  const ix = fakeIx();
  await handlePrivateMeet(ix, h.deps); // registers the picker for AUTHOR in chan-1

  let attempts = 0;
  const flaky = {
    mintSpace: async () => {
      attempts++;
      if (attempts === 1) throw new Error("The operation was aborted due to timeout");
      return SPACE;
    },
    sendDM: h.deps.sendDM,
    watch: h.deps.watch,
  };
  const mkClick = () => ({
    customId: JUST_ME_CUSTOM_ID,
    message: { id: "pick-1" },
    user: AUTHOR,
    guildId: G,
    channelId: "chan-1",
    client: { users: { cache: new Map(), fetch: async () => null } },
    options: { getString: () => null },
    edits: [],
    deferred: false,
    replied: false,
    async deferUpdate() { this.deferred = true; },
    async editReply(p) { this.edits.push(p); return p; },
    async update(p) { this.edits.push(p); },
    async reply(p) { this.edits.push(p); },
  });

  const first = mkClick();
  await handlePrivateMeetComponent(first, flaky);
  check("the first click reached the mint", attempts, 1);
  check("the timeout was reported on the picker",
    first.edits.some((e) => String(e?.content ?? e).includes("didn't respond in time")), true);
  check("nothing was DM'd on the failed attempt", h.dms.length, 0);

  const second = mkClick();
  await handlePrivateMeetComponent(second, flaky);
  check("the retry click minted again", attempts, 2);
  check("and delivered to the caller", h.dms.map((d) => d.user.username), ["author"]);
  check("with the summary replacing the error",
    second.edits.some((e) => String(e.content).includes("Sent privately to: author")), true);
}

say("\n=== in a DM: the link posts in the DM itself ===");
{
  const h = makeDeps();
  const ix = fakeIx({
    guildId: null,
    guild: null,
    options: { getString: (k) => (k === "title" ? "night" : null), getUser: () => null, getBoolean: () => null },
  });
  ix.editReply = async (p) => { ix.edits.push(p); ix.replied = true; return dmMessage(AUTHOR); };
  await handlePrivateMeet(ix, h.deps);
  check("the DM reply carries the link", ix.edits[0]?.content?.includes(SPACE.meetingUri), true);
  check("quiet: no @everyone", ix.edits[0]?.content?.startsWith("join meet!!"), true);
  check("the DM message is watched privately", h.watches.map((w) => w.opts.privateMeet), [true]);
  const dmSpaces = path.join(tmp, "dms", AUTHOR.id, "spaces.json");
  check("recorded under the DM scope", existsSync(dmSpaces), true);
  const saved = JSON.parse(readFileSync(dmSpaces, "utf8"));
  check("as private", saved.find((e) => e.code === "abc-defg-hij")?.private, true);
}

say("\n=== globallast still sees private spaces, tagged ===");
{
  const { liveMeetingsEverywhere, renderLiveMeetings } = await import("../src/globalMeetings.js");
  await writeJson(fileIn({ guildId: G }, "spaces.json"), [
    { name: "spaces/priv-new", code: "priv-priv-pr", uri: "https://meet.google.com/priv-priv-pr", private: true },
    { name: "spaces/pub-old", code: "pub-pub-pub", uri: "https://meet.google.com/pub-pub-pub" },
  ]);
  const client = { guilds: { cache: new Map([[G, { id: G, name: "Srv" }]]) } };
  const inspect = async (entry) => ({
    kind: "live",
    count: 2,
    participants: [],
    names: [],
    space: { name: entry.name, meetingCode: entry.code, meetingUri: entry.uri },
  });
  const found = await liveMeetingsEverywhere(client, { inspect });
  check("the guild's newest (private) call is its live one",
    found.find((f) => f.guildId === G)?.entry.code, "priv-priv-pr");
  check("flagged private for the owner", found.find((f) => f.guildId === G)?.private, true);
  check("rendered with the (private) tag", renderLiveMeetings(found).includes("(private)"), true);
}

say(`\n${fail === 0 ? "ALL PASSED" : fail + " FAILED"}`);
rmSync(tmp, { recursive: true, force: true });
process.exitCode = fail ? 1 : 0;
