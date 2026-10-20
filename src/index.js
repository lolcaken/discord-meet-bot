import "dotenv/config";
import {
  Client,
  GatewayIntentBits,
  Partials,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ActivityType,
} from "discord.js";
import { warmUpAuth, getSpace, endActiveConference } from "./googleMeet.js";
import { countInside, findLiveMeeting } from "./liveMeetings.js";
import { createCooldown } from "./cooldown.js";
import { shouldStopWatching, PARTICIPANT_WATCH_MS } from "./participantWatch.js";
import { every } from "./timers.js";
import { initPool, takeMeeting, poolSize } from "./meetingPool.js";
import { addSchedule, loadAllSchedules, removeSchedule } from "./scheduleStore.js";
import { rememberSpace, latestSpace, allSpaces } from "./spaceRegistry.js";
import { liveMeetingsEverywhere, rosterEverywhere, renderRoster, renderLiveMeetings } from "./globalMeetings.js";
import { isOwner, OWNER_ONLY_MESSAGE } from "./owner.js";
import { handleGiveRole } from "./roles.js";
import { commandEnabled, featureEnabled, limit } from "./config.js";
import { withRetry, isTransient } from "./retry.js";
import { countServicedGuilds, resolveGuildRoom, seedGuildRooms } from "./guildRooms.js";
import { migrateLegacyData } from "./dataPaths.js";
import { writeGuildInfo, writeUserInfo, refreshAllGuildInfo } from "./scopeInfo.js";
import { rebuild as rebuildInventory, render as renderInventory } from "./inventory.js";
import { refreshAllReports } from "./scopeReports.js";
import { PRELOADED_MEETS } from "./preloadedMeets.js";
import { parseTextCommand } from "./textCommands.js";
import {
  logReady,
  logCommand,
  logMeetCreated,
  logRoomPosted,
  logScheduled,
  logEnded,
  logBlocked,
  logDenied,
  logFailure,
  logEvent,
} from "./logger.js";

if (!process.env.DISCORD_TOKEN) {
  console.error("Missing DISCORD_TOKEN in your .env file. Can't start the bot.");
  process.exit(1);
}

/**
 * The guild that owns the fixed standing rooms and the commands reserved for
 * it. Every other server gets its own generated rooms and the shared command
 * set.
 */
const MAIN_GUILD_ID = process.env.MAIN_GUILD_ID || "";
const isMainGuild = (guildId) => guildId === MAIN_GUILD_ID;

/** Reserved for the main guild only. */
const MAIN_ONLY = new Set(["end"]);
/** Fine in any server, but meaningless in a DM where there's no channel list. */
const GUILD_ONLY = new Set(["schedule"]);


// Without these, a single bad promise or a websocket hiccup would otherwise
// silently kill the whole process (modern Node exits on unhandled
// rejections by default, and EventEmitter 'error' events with no listener
// throw). Logging and continuing keeps the bot alive through transient
// issues instead of needing a manual restart every time.
process.on("unhandledRejection", reportCrash);
process.on("uncaughtException", reportCrash);

/**
 * A host-level outage produces the same connection error once per gateway
 * reconnect, which is dozens of identical stack traces an hour. During an
 * outage the useful message is "this box cannot reach Discord", said once
 * and then throttled — not the same 40-line AggregateError every 30 seconds.
 */
let lastOutageNotice = 0;
const OUTAGE_NOTICE_MS = 10 * 60 * 1000;

function reportCrash(err) {
  const isConnection = isTransient(err);

  if (isConnection) {
    const now = Date.now();
    if (now - lastOutageNotice > OUTAGE_NOTICE_MS) {
      lastOutageNotice = now;
      const code = err?.code ?? err?.errors?.[0]?.code ?? "network";
      console.error(
        `[network] Cannot reach Discord (${code}). The bot stays up and will ` +
          `reconnect. Everything else keeps working; only Discord commands ` +
          `are unavailable. Further identical errors will be quiet for 10 min.`
      );
    }
    return;
  }

  lastOutageNotice = 0; // a real fault deserves to be seen
  console.error("Unhandled error (bot is still running):", err);
}

/**
 * A background sweep failed. Network trouble keeps reportCrash's outage
 * rules (quiet for ten minutes), but anything else names the sweep, so a
 * stopped schedule scan isn't mistaken for a quiet log.
 */
function timerFailure(label, err) {
  if (isTransient(err)) return reportCrash(err);
  console.error(`${label} failed (the sweep keeps running):`, err);
}

const GOOGLE_MEET_LOGO_URL =
  "https://fonts.gstatic.com/s/i/productlogos/meet_2020q4/v6/web-96dp/logo_meet_2020q4_color_2x_web_96dp.png";

// setTimeout can't reliably wait longer than ~24.8 days; we cap well under
// that and re-check schedules periodically instead of relying on one giant
// timer, so this survives being wrong by a few minutes at worst.
const MAX_SCHEDULE_MINUTES = limit("maxScheduleMinutes"); // 7 days by default
const RECHECK_INTERVAL_MS = 60_000; // re-scan schedules every minute
const PROFILE_REFRESH_MS = 6 * 60 * 60 * 1000; // keep data-folder profiles current

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.DirectMessages,
    // Required for plain-text commands ("meet", "rand") to be readable in
    // servers. Without it Discord silently sends no message content and the
    // text path never fires, while the slash commands keep working.
    GatewayIntentBits.MessageContent,
  ],
  partials: [Partials.Channel, Partials.Message],
});
const pendingTimers = new Set();

client.on("error", (err) => console.error("Discord client error:", err));
client.on("shardError", (err) => console.error("Discord shard error:", err));

/**
 * Best-effort reply helper: never throws, so a failed error-reply can't crash
 * anything, and retries when the failure is a network blip rather than a
 * rejected request. A refused connection to Discord's edge dropped replies
 * outright; two short retries ride that out without the user seeing anything.
 */
async function safeReply(interaction, payload) {
  try {
    return await withRetry("reply to Discord", async () => {
      if (interaction.deferred || interaction.replied) {
        return await interaction.editReply(payload);
      }
      return await interaction.reply(payload);
    });
  } catch (err) {
    console.error("Failed to send a reply to Discord:", err?.code ?? err?.message ?? err);
    await logFailure({
      area: "discord.reply",
      command: interaction?.commandName ?? null,
      guildId: interaction?.guildId ?? null,
      channelId: interaction?.channelId ?? null,
      reason: String(err?.message ?? err).slice(0, 300),
      summary: "Could not deliver a reply to Discord.",
    });
    return undefined;
  }
}

// Live participant count under the link. Meet only fills in a space's
// `activeConference` once someone joins, and each participant's
// `latest_end_time` flips from null to a timestamp as they come and go, so the
// honest number has to be re-read on a timer. A one-shot tick latches on first
// sight and stays stuck at "yes" long after everyone has left.
const COUNTER_EMOJI = "\u{1F464}"; // ??
const PARTICIPANT_POLL_MS = 15_000;

async function watchParticipants(message, spaceRef) {
  if (!message || !spaceRef) return;

  // The live headcount is a feature that can be switched off in config.json.
  // The link still posts; it just doesn't get a count under it.
  if (!featureEnabled("participantCounter")) return;

  // The body stays byte-identical to what was posted; the count lives on its
  // own line underneath, so an edit can only ever replace that one line.
  const base = message.content;
  let current = base;

  const update = async () => {
    const result = await countInside({ name: spaceRef });
    // An unreadable space is the one case worth stopping for: the account
    // can't read it, so it will 403 on every poll for the next two hours.
    if (result.kind === "unreadable") throw result.error;

    const count = result.kind === "live" ? result.count : 0;
    const next = `${base}\n${COUNTER_EMOJI} ${count}`;
    if (next !== current) {
      current = next;
      // parse: [] stops the edit re-pinging @everyone on every poll.
      await message.edit({ content: next, allowedMentions: { parse: [] } });
    }
    return count;
  };

  const startedAt = Date.now();
  let consecutiveZero = 0;

  const timer = setInterval(async () => {
    if (Date.now() - startedAt > PARTICIPANT_WATCH_MS) {
      clearInterval(timer);
      return;
    }
    try {
      const count = await update();
      consecutiveZero = count === 0 ? consecutiveZero + 1 : 0;
      if (shouldStopWatching({ elapsedMs: Date.now() - startedAt, consecutiveZero })) {
        clearInterval(timer);
      }
    } catch (err) {
      // A space this account can't read (wrong Google account) 403s forever,
      // so stop rather than poll for two hours. One line, not a JSON dump.
      clearInterval(timer);
      const status = /\((\d+)\)/.exec(err.message)?.[1] ?? "?";
      console.error(`Participant count stopped for ${spaceRef} (HTTP ${status})`);
    }
  }, PARTICIPANT_POLL_MS);

  // Show the line straight away instead of leaving it absent for 15s.
  update().catch(() => {});
}

const NO_MEETING =
  "?? No meeting here yet. Run `/meet` first, or paste a link created by this bot's meet maker.";

/**
 * The one and only shape a posted meeting takes: an @everyone ping, a nudge,
 * and the bare link. Every path — /meet, /rand and the preloaded links — goes
 * through here so they can't drift apart.
 *
 * `label` adds one quiet line above the link. It exists so `last` can mark
 * itself as a repost without inventing a second message shape; everything
 * else omits it and gets the plain two-liner.
 */
const meetPost = (uri, label) => ({
  content: `@everyone join meet!!${label ? `\n${label}` : ""}\n${uri}`,
  allowedMentions: { parse: ["everyone"] },
});

/**
 * The marker `last` puts above the link. Just a word between dashes, sitting
 * where a title would sit — quiet enough that the ping and the link still lead,
 * and plain text, so it needs no glyph to read as deliberate.
 */
const LATEST_LABEL = "- latest -";

/**
 * `last`: the most recent meeting that actually has people in it.
 *
 * Scans every meeting the bot has handed out in this server, newest first,
 * rather than just the newest few: a second /meet that nobody joined would
 * otherwise hide the call several people are still sitting in, which is the
 * exact situation `last` exists for. A meeting posted in another channel of
 * the same server counts just as much as one in the channel you typed in.
 */
async function handleLast(interaction) {
  // Typed-only and server-only: a DM has no server to search, so nothing to do.
  if (!interaction.guildId) return;

  // Its own gate. `meet` and `last` guard different things - one mints a
  // space, the other reads the ones already out there - so a recent `meet`
  // must not stop someone finding the link they lost.
  const wait = cooldowns.last.remaining(interaction.channelId);
  if (wait > 0) {
    await logBlocked({
      command: "last",
      guildId: interaction.guildId,
      channelId: interaction.channelId,
      user: interaction.user?.username,
      gate: "last",
      retryInSeconds: Number(wait.toFixed(1)),
    });
    await safeReply(interaction, `${secondsLeft(wait)} left`);
    return;
  }
  cooldowns.last.mark(interaction.channelId);

  const scope = scopeOf(interaction);
  const candidates = await allSpaces(scope);
  const { entry, count, checked, unreadable } = await findLiveMeeting(candidates);

  if (entry) {
    // The same post every other path uses, plus the one quiet line that marks
    // this as a repost, then the shared live counter so the headcount ticks
    // instead of freezing at whatever it was when found.
    const message = await safeReply(
      interaction,
      meetPost(entry.uri ?? `https://meet.google.com/${entry.code}`, LATEST_LABEL)
    );
    watchParticipants(message, entry.name);

    await logEvent("info", "last.posted", {
      ...where(interaction),
      meetingCode: entry.code ?? null,
      peopleCount: count,
      checked,
      unreadable,
    });
    return;
  }

  await safeReply(interaction, "No people active rn lol");
  await logEvent("info", "last.empty", {
    ...where(interaction),
    checked,
    unreadable,
    summary: `Checked ${checked} recorded space(s), nobody is in one.`,
  });
}

/**
 * The owner's-only commands.
 *
 * `roster`      - everyone who has used the bot, in this server
 * `globalroster`- the same, across every server the bot is in
 * `globallast`  - every live meeting, across every server the bot is in
 *
 * These see everything the bot can see, so they belong to the owner. Anyone
 * else asking gets one line naming who to ask, and the owner is pinged once
 * so the refusal isn't a dead end.
 */
async function handleOwnerOnly(interaction, kind) {
  if (!isOwner(interaction.user?.id)) {
    await safeReply(interaction, OWNER_ONLY_MESSAGE);
    await logEvent("warn", "command.denied", {
      ...where(interaction),
      command: kind,
      reason: "owner-only command",
      summary: `Someone other than the owner tried to run ${kind}.`,
    });
    return;
  }

  if (kind === "globalroster") {
    const rows = await rosterEverywhere(client);
    await safeReply(interaction, renderRoster(rows));
    await logEvent("info", "roster.listed", {
      ...where(interaction),
      servers: rows.length,
      summary: `Listed the roster for ${rows.length} server(s).`,
    });
    return;
  }

  if (kind === "globallast") {
    const found = await liveMeetingsEverywhere(client);
    await safeReply(interaction, renderLiveMeetings(found));
    await logEvent("info", "global.last.listed", {
      ...where(interaction),
      servers: found.length,
      summary: `Listed ${found.length} live meeting(s) across all servers.`,
    });
    return;
  }

  // roster
  const rows = await rosterEverywhere(client, { scope: interaction.guildId });
  await safeReply(interaction, renderRoster(rows));
  await logEvent("info", "roster.listed", {
    ...where(interaction),
    servers: rows.length,
    summary: `Listed the roster for this server.`,
  });
}

/** Google API errors are JSON blobs; show the part a human can act on. */
function apiHint(err) {
  if (/no active conference/i.test(err.message)) return "Nobody is in that call right now — nothing to end.";
  if (/\(403\)/.test(err.message)) return "Google refused the request — the OAuth token may lack this scope.";
  if (/\(404\)/.test(err.message)) return "Google couldn't find that meeting space.";
  if (/\(429\)/.test(err.message)) return "Rate limited by Google (meetings created per minute). Try again in a moment.";
  if (/\(401\)|unauthorized|invalid_grant/i.test(err.message)) return "The Google OAuth token expired — re-run `npm run auth`.";
  return "Check the bot's logs for details.";
}

/**
 * The space /end acts on: an explicit `code` option if given, otherwise the
 * most recent meeting handed out in this channel.
 */
async function resolveSpace(interaction) {
  const code = interaction.options.getString("code");
  if (code) {
    const match = code.toLowerCase().match(/[a-z]{3}-[a-z]{4}-[a-z]{3}/)?.[0];
    if (!match) return null;
    // The Meet API is inconsistent about identifiers: spaces.get accepts a
    // meeting-code alias, but endActiveConference rejects it with
    // PERMISSION_DENIED. So ask for the space by code, then use the canonical
    // name it hands back. Without this, /end code:abc-defg-hij always failed.
    try {
      const space = await getSpace(`spaces/${match}`);
      return { name: space.name, code: match, uri: space.meetingUri };
    } catch (err) {
      // A code we can't even read: unknown, or owned by another account.
      console.error(`Couldn't resolve space for code ${match}:`, err.message);
      return null;
    }
  }
  return latestSpace(scopeOf(interaction), interaction.channelId);
}

function buildMeetEmbed({ space, title, requestedByTag }) {
  const embed = new EmbedBuilder()
    .setAuthor({ name: "Google Meet", iconURL: GOOGLE_MEET_LOGO_URL })
    .setTitle(title ?? null)
    .setURL(space.meetingUri)
    .setThumbnail(GOOGLE_MEET_LOGO_URL)
    .setDescription(
      `**${space.meetingUri}**\n\nMeeting code: \`${space.meetingCode}\``
    )
    .setColor(0x00897b)
    .setFooter({ text: `Requested by ${requestedByTag}` })
    .setTimestamp();

  const joinButton = new ButtonBuilder()
    .setLabel("Join Meeting")
    .setStyle(ButtonStyle.Link)
    .setURL(space.meetingUri)
    .setEmoji("??");

  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(joinButton)] };
}

async function fireSchedule(schedule) {
  // The scope rides along on the entry, because a bare timer has no idea which
  // server it belongs to.
  const scope = schedule.__scope ?? (schedule.guildId ? { guildId: schedule.guildId } : { userId: schedule.requestedById });
  await removeSchedule(scope, schedule.id); // remove first so a crash can't loop-fire it
  try {
    const channel = await client.channels.fetch(schedule.channelId);
    const space = await takeMeeting();
    const { embeds, components } = buildMeetEmbed({
      space,
      title: schedule.title,
      requestedByTag: schedule.requestedByTag,
    });

    const content = schedule.notifyRoleId ? `<@&${schedule.notifyRoleId}>` : undefined;
    await channel.send({ content, embeds, components });

    await rememberSpace(scope, {
      name: space.name,
      code: space.meetingCode,
      uri: space.meetingUri,
      channelId: schedule.channelId,
      requestedBy: schedule.requestedByTag,
    });

    await logMeetCreated({
      guildId: channel.guild?.id ?? null,
      guildName: channel.guild?.name ?? null,
      channelId: schedule.channelId,
      channelName: channel.name ?? null,
      user: schedule.requestedByTag ?? null,
      userId: schedule.requestedById ?? null,
      command: "/schedule",
      via: "scheduled",
      meetingCode: space.meetingCode,
      meetingUri: space.meetingUri,
      scheduledFor: schedule.runAt,
    });
  } catch (err) {
    console.error(`Failed to fire scheduled meeting ${schedule.id}:`, err);
    await logFailure({
      scheduleId: schedule.id,
      channelId: schedule.channelId,
      reason: err.message,
      summary: `A scheduled meeting failed to post in channel ${schedule.channelId}.`,
    });
  }
}

function scheduleTimer(schedule) {
  const delay = new Date(schedule.runAt).getTime() - Date.now();
  if (delay > MAX_SCHEDULE_MINUTES * 60_000) return; // will be picked up by recheck loop later
  if (pendingTimers.has(schedule.id)) return;

  pendingTimers.add(schedule.id);
  setTimeout(() => {
    pendingTimers.delete(schedule.id);
    // fireSchedule guards its own body, but removeSchedule runs before that
    // try, so a storage failure would otherwise escape as an unhandled
    // rejection and the meeting would never post.
    fireSchedule(schedule).catch((err) => {
      console.error(`Scheduled meeting ${schedule.id} failed:`, err);
    });
  }, Math.max(delay, 0));
}

async function scanAndArm() {
  // Scheduling is a feature that can be switched off. With it off, no timers
  // are armed and nothing fires - the /schedule command is off too, so there
  // is nothing new to fire in the first place.
  if (!featureEnabled("schedules")) return 0;

  // Sweeps every scope, so a schedule in one server still fires even when
  // another server is the one with new activity.
  const schedules = await loadAllSchedules();
  const now = Date.now();
  let armed = 0;
  for (const schedule of schedules) {
    if (!schedule.runAt) continue;
    if (new Date(schedule.runAt).getTime() <= now) {
      await fireSchedule(schedule); // overdue (e.g. bot was offline) — fire immediately
    } else {
      scheduleTimer(schedule);
      armed++;
    }
  }
  return armed;
}

/**
 * Keeps the process alive while Discord is unreachable, and says so.
 *
 * Every long-lived timer below is registered inside `ready`, so if the gateway
 * never connects - Cloudflare refusing, DNS failing, an outage - nothing holds
 * the event loop open, discord.js's socket eventually gives up, and Node exits
 * cleanly with code 0. That reads to a host like a normal shutdown and gets no
 * automatic restart.
 *
 * This timer is created at module load, before any connection is attempted, so
 * that case cannot happen. It is cleared the moment `ready` fires, since the
 * schedule recheck then keeps the loop open on its own.
 */
let connected = false;
const STARTUP_WATCHDOG_MS = 60_000;
let watchdogNotices = 0;
const watchdog = setInterval(() => {
  if (connected) return;
  watchdogNotices++;
  // Once a minute at first, then every ten. A host-wide outage lasts hours,
  // and sixty identical lines an hour helps nobody.
  if (watchdogNotices === 1 || watchdogNotices % 10 === 0) {
    console.warn(
      "Still not connected to Discord. Staying up and retrying - check that this " +
        "host can reach discord.com on port 443."
    );
  }
}, STARTUP_WATCHDOG_MS);

client.once("ready", async () => {
  connected = true;
  clearInterval(watchdog);


  console.log(`? Logged in as ${client.user.tag}`);

  client.user.setPresence({
    status: "online",
    activities: [{ name: "Custom Status", type: ActivityType.Custom, state: "💢" }],
  });

  // Printed on every boot so the log proves which build is live: if this line
  // is missing, the running process predates the cooldown and needs a restart.
  console.log(
    `⏱️ Cooldown: ${MEET_COOLDOWN_S}s per channel (applies to /meet and rand)`
  );
  console.log(
    `🏠 Main guild: ${MAIN_GUILD_ID || "NOT SET - no guild gets the reserved commands"}`
  );

  await warmUpAuth();
  await initPool();

  // One-time, idempotent: files that predate the per-server layout.
  const migrated = await migrateLegacyData({ mainGuildId: MAIN_GUILD_ID });
  if (migrated.length) {
    console.log(`📦 Migrated to per-server data folders: ${migrated.join("; ")}`);
  }

  // Put the main guild's four links in its rooms.json so they're editable
  // there. Existing entries are left alone, so a link you changed by hand is
  // never reverted by a restart.
  let seeded = 0;
  if (MAIN_GUILD_ID) {
    seeded = await seedGuildRooms(MAIN_GUILD_ID, PRELOADED_MEETS);
    if (seeded) {
      console.log(`🚪 Wrote ${seeded} standing room(s) into data/guilds/${MAIN_GUILD_ID}/rooms.json`);
    }
  }

  const pending = await scanAndArm();
  const serviced = await countServicedGuilds();

  // Name the data folders, so reading one off disk says which server it is.
  const described = await refreshAllGuildInfo(client, { isMainGuild });

  // Reconstruct the whole picture from the live gateway: make sure every
  // server the bot is in has its folder back (re-seeding the main guild's
  // standing rooms from source), and write data/guilds.json as the single
  // answer to "which servers is this bot is in". Rebuilding from Discord
  // rather than a stored list is the point - a lost disk can't take the
  // inventory with it, because the gateway is the source of truth for this.
  const inventory = featureEnabled("inventory")
    ? await rebuildInventory(client, {
        isMainGuild,
        seeds: PRELOADED_MEETS,
        mainGuildId: MAIN_GUILD_ID,
      })
    : { rows: [], ensured: [] };
  const restored = inventory.ensured.filter((e) => e.seeded).length;
  if (inventory.ensured.length) {
    console.log(
      `📁 Data rebuilt for ${inventory.ensured.length} server(s), ${restored} standing room(s) restored.`
    );
  }

  const reports = await refreshAllReports();

  await logReady({
    user: client.user.tag,
    mainGuildId: MAIN_GUILD_ID || null,
    mainGuildConfigured: Boolean(MAIN_GUILD_ID),
    cooldownSeconds: MEET_COOLDOWN_S,
    poolSize: poolSize(),
    pendingSchedules: pending,
    serversWithRooms: serviced,
    serversDescribed: described,
    serversInBot: inventory.rows.length,
    reportScopes: reports.scopes,
    reportFiles: reports.files,
    migrated: migrated.length ? migrated.join("; ") : null,
    node: process.version,
    summary: `Ready. Main guild ${MAIN_GUILD_ID || "(unset)"}; pool ${poolSize()}; in ${inventory.rows.length} server(s); ${described} server(s) described; ${pending} schedule(s) pending.`,
  });

  every(RECHECK_INTERVAL_MS, "Schedule sweep", scanAndArm, { onError: timerFailure });
  // Member counts and names drift, so the folder profiles are refreshed
  // periodically rather than only at boot.
  every(
    PROFILE_REFRESH_MS,
    "Guild profile refresh",
    () => refreshAllGuildInfo(client, { isMainGuild }),
    { onError: timerFailure }
  );
  every(PROFILE_REFRESH_MS, "Scope report refresh", refreshAllReports, {
    onError: timerFailure,
  });
});

// A server added while we're running gets its profile immediately, so an
// empty folder is never sitting around unidentified.
client.on("guildCreate", async (guild) => {
  try {
    await writeGuildInfo(guild, { isMainGuild: isMainGuild(guild.id) });
    // And the inventory, so a server joining is reflected in the on-disk list
    // immediately rather than at the next boot.
    await rebuildInventory(client, { isMainGuild, mainGuildId: MAIN_GUILD_ID });
    await logEvent("info", "guild.joined", {
      guildId: guild.id,
      guildName: guild.name ?? null,
      memberCount: guild.memberCount ?? null,
      isMainGuild: isMainGuild(guild.id),
      totalServers: client.guilds.cache.size,
      summary: `Joined ${guild.name ?? guild.id} (now in ${client.guilds.cache.size} server(s)).`,
    });
  } catch (err) {
    console.error(`Couldn't record info for joined server ${guild.id}:`, err.message);
  }
});

// Being removed from a server is worth recording: the folder on disk is kept
// (its history is still readable), but the inventory stops claiming we're there.
client.on("guildDelete", async (guild) => {
  try {
    await rebuildInventory(client, { isMainGuild, mainGuildId: MAIN_GUILD_ID });
    await logEvent("warn", "guild.left", {
      guildId: guild.id,
      guildName: guild.name ?? null,
      totalServers: client.guilds.cache.size,
      summary: `Removed from ${guild.name ?? guild.id}; now in ${client.guilds.cache.size} server(s).`,
    });
  } catch (err) {
    console.error(`Couldn't update inventory after leaving ${guild.id}:`, err.message);
  }
});

/**
 * Minimum seconds between two meeting posts, per channel.
 *
 * Two separate gates, because they guard different things:
 *
 *   "new"       - /meet and rand mint a space, and every creation counts
 *                 against Google's CreateSpacePerMinutePerUser quota. A burst
 *                 can exhaust it and fail the command outright with a 429.
 *   "preloaded" - cd and meet2-4 just repost a fixed URL, so there's no quota
 *                 to protect. This gate exists to stop channel spam.
 *
 * Scoped per channel on purpose: two busy channels shouldn't block each other,
 * and one chatty channel is where the spam actually comes from.
 */
const MEET_COOLDOWN_S = limit("cooldownSeconds");
const cooldowns = {
  new: createCooldown(MEET_COOLDOWN_S),
  preloaded: createCooldown(MEET_COOLDOWN_S),
  // `last` reads the spaces already out there instead of minting one, so it
  // gets a gate of its own rather than sharing `meet`'s.
  last: createCooldown(MEET_COOLDOWN_S),
};

/** Mints a new space, gated by the quota-protecting "new" cooldown. */
async function takeMeetingWithCooldown(interaction) {
  const wait = cooldowns.new.remaining(interaction.channelId);
  if (wait > 0) {
    await logBlocked({
      command: interaction.commandName,
      guildId: interaction.guildId ?? null,
      channelId: interaction.channelId,
      user: interaction.user?.username,
      gate: "new",
      retryInSeconds: Number(wait.toFixed(1)),
    });
    await safeReply(interaction, `${secondsLeft(wait)} left`);
    return null;
  }
  cooldowns.new.mark(interaction.channelId);
  return takeMeeting();
}

/** Whole seconds, rounded up so it never says "0" while still blocking. */
function secondsLeft(wait) {
  return `${Math.ceil(wait)} second${Math.ceil(wait) === 1 ? "" : "s"}`;
}

/**
 * The standing-room code for a slot, per server.
 *
 * `data/guilds/<guildId>/rooms.json` decides, so you can change a link by
 * editing that file - the next `meet` picks it up with no restart. The main
 * guild's file is seeded from PRELOADED_MEETS on boot, so it starts out with
 * those four codes and keeps anything you change afterwards. Other servers
 * have no seed, so their slots are minted on first use. A DM has no server
 * and therefore no rooms; it gets a pooled link instead.
 */
async function roomCodeFor(guildId, slot) {
  if (!guildId) return null; // DMs have no rooms; they use /meet and /rand
  // Standing rooms are a feature that can be switched off. With them off, a
  // typed `meet` in a server has no room to post, so the caller falls back to
  // a pooled link.
  if (!featureEnabled("standingRooms")) return null;
  const seed = isMainGuild(guildId) ? PRELOADED_MEETS[slot] : undefined;
  return resolveGuildRoom(guildId, slot, { seed });
}

/**
 * Where a command's data belongs: a server folder, or a per-user folder for a
 * DM. Every store is keyed on this, so nothing written in one place can be
 * read back in another.
 */
function scopeOf(interaction) {
  return interaction.guildId ? { guildId: interaction.guildId } : { userId: interaction.user?.id };
}

/**
 * Makes sure a DM folder says whose it is. Only DMs need this - server folders
 * are described wholesale at boot and on join, from the gateway cache.
 */
async function describeScope(interaction) {
  if (interaction.guildId) return;
  const user = interaction.user;
  if (!user?.id) return;
  try {
    await writeUserInfo(user);
  } catch (err) {
    // Never let bookkeeping break a command.
    console.error("Couldn't record DM profile:", err.message);
  }
}

/** Where a command came from. Spread into every log call so the file and the
 * webhook carry the same shape whatever triggered it. */
function where(interaction) {
  return {
    guildId: interaction.guildId ?? null,
    guildName: interaction.guild?.name ?? null,
    channelId: interaction.channelId ?? null,
    channelName: interaction.channel?.name ?? null,
    user: interaction.user?.username ?? null,
    userId: interaction.user?.id ?? null,
    via: interaction.isTextCommand ? "typed" : "slash",
  };
}

/** One place that answers "may this command run here?", so the rules can't drift. */
function checkAllowed(interaction) {
  const name = interaction.commandName;
  const guildId = interaction.guildId ?? null;

  if (MAIN_ONLY.has(name) && !isMainGuild(guildId)) {
    return `\`/${name}\` is only available in the main server.`;
  }
  if (GUILD_ONLY.has(name) && !guildId) {
    return `\`/${name}\` needs a server, so it can't be used in a DM.`;
  }
  return null;
}

/**
 * Every command body, driven by one small interface so the slash-command
 * path and the plain-text path run identical code. Only these members are
 * touched, which is what lets a Message be adapted into an interaction.
 */
/**
 * Typed `giverole @person Role Name`.
 *
 * The person comes from a mention, and the role name is whatever is left of
 * the message. A role can also be mentioned by name, in which case that wins
 * over the text - mentioning a role is more specific than typing its name.
 */
async function handleTypedGiveRole(interaction) {
  const mentioned = interaction.mentions?.users?.first?.() ?? null;
  const mentionedRole = interaction.mentions?.roles?.first?.() ?? null;

  // The role name: a mentioned role, or the text after the mention.
  const args = interaction.options?.args ?? "";
  const roleName = mentionedRole?.name ?? args.replace(/<@!?\d+>/g, "").trim();

  if (!mentioned) {
    await safeReply(interaction, "Mention the person who gets the role, like `giverole @person Admin`.");
    return;
  }
  if (!roleName) {
    await safeReply(interaction, "Say which role to give, like `giverole @person Admin`.");
    return;
  }

  // "admin" as a word asks for the new role to have Administrator.
  const admin = /\badmin(istrator)?\b/i.test(roleName) && !mentionedRole;

  await handleGiveRole(interaction, {
    userId: mentioned.id,
    roleName,
    admin,
  });
}

/**
 * `/servers`: every server the bot is in, rebuilt fresh.
 *
 * Main guild only. The answer includes every server the bot sits in, which may
 * include servers its owner would rather keep quiet, so it isn't something a
 * member of any random server gets to ask.
 */
async function handleServers(interaction) {
  if (!isMainGuild(interaction.guildId)) {
    await safeReply(interaction, "Servers can only be listed from the main server.");
    return;
  }

  const { rows } = await rebuildInventory(client, {
    isMainGuild,
    seeds: PRELOADED_MEETS,
    mainGuildId: MAIN_GUILD_ID,
  });

  await safeReply(interaction, renderInventory(rows));
  await logEvent("info", "inventory.listed", {
    ...where(interaction),
    servers: rows.length,
    summary: `Listed ${rows.length} server(s) the bot is in.`,
  });
}

async function handleCommand(interaction) {
  {
    try {
    await describeScope(interaction);
    await logCommand({
      command: interaction.commandName,
      user: interaction.user?.username,
      userId: interaction.user?.id,
      channelId: interaction.channelId,
      guildId: interaction.guildId ?? null,
      via: interaction.isTextCommand ? "typed" : "slash",
    });

    const refusal = checkAllowed(interaction);
    if (refusal) {
      await logDenied({
        command: interaction.commandName,
        guildId: interaction.guildId ?? null,
        user: interaction.user?.username,
        reason: refusal,
      });
      return void (await safeReply(interaction, { content: refusal, ephemeral: true }));
    }

    // A command switched off in config.json. The typed ones never get this
    // far - they don't parse at all - so this catches the slash versions,
    // which Discord may still have cached from before the switch was flipped.
    // Saying so beats doing nothing and looking broken.
    if (!interaction.isTextCommand && !commandEnabled(interaction.commandName)) {
      await logDenied({
        command: interaction.commandName,
        guildId: interaction.guildId ?? null,
        user: interaction.user?.username,
        reason: "disabled in config.json",
      });
      return void (await safeReply(interaction, {
        content: `\`/${interaction.commandName}\` is switched off in the bot's config.json.`,
        ephemeral: true,
      }));
    }

    // Typed commands are matched FIRST, and deliberately so. A typed `meet`
    // carries the same commandName as the slash /meet, so if the /meet branch
    // were checked first it would swallow it and hand out a random pooled
    // link — exactly the behaviour typed `meet` must never have. Handling the
    // text path up front also keeps `meet2`-`meet4` from falling through.
    //
    // Only falls through when the typed word isn't a meet, because typed
    // `rand` continues on to its own branch.
    if (interaction.isTextCommand) {
      const name = interaction.commandName ?? "";

      // `last` re-posts whichever meeting currently has people in it, for the
      // "I missed the link" case. Handled before the meet regex and before
      // anything that could create a room, so it never mints or spends quota.
      if (name === "last") {
        await handleLast(interaction);
        return;
      }

      // The owner's own commands. The gate lives in the handler, so a
      // non-owner gets a clear refusal rather than silence.
      if (name === "roster" || name === "globalroster" || name === "globallast") {
        await handleOwnerOnly(interaction, name);
        return;
      }

      // `servers` lists every server the bot is in; main guild only.
      if (name === "servers") {
        await handleServers(interaction);
        return;
      }

      // Typed `giverole @person Role Name`. The mention and the role name
      // both come from the message itself, so this is the one command whose
      // arguments don't fit the slash-command option shape.
      if (name === "giverole") {
        await handleTypedGiveRole(interaction);
        return;
      }

      // Matched on the word, not merely "is it text": a typed `rand` is also
      // a text command, and it must fall through to its own random branch.
      const slot = /^meet(?:([2-9]|[1-9][0-9]+))?$/.exec(name);
      if (slot) {
        const slotKey = slot[1] ?? "1";

        // Anti-spam gate runs BEFORE any room is minted, so a burst of spam
        // can never burn Google's create quota. Separate from the "new" gate on
        // purpose: reposting a room burns no quota, so it shouldn't lock you
        // out of /meet.
        const wait = cooldowns.preloaded.remaining(interaction.channelId);
        if (wait > 0) {
          await logBlocked({
            command: name,
            slot: slotKey,
            guildId: interaction.guildId ?? null,
            channelId: interaction.channelId,
            user: interaction.user?.username,
            gate: "preloaded",
            retryInSeconds: Number(wait.toFixed(1)),
          });
          await safeReply(interaction, `${secondsLeft(wait)} left`);
          return;
        }
        cooldowns.preloaded.mark(interaction.channelId);

        let code = null;
        try {
          code = await roomCodeFor(interaction.guildId ?? null, slotKey);
        } catch (err) {
          // Google refused or rate limited the mint. Rather than leaving
          // everyone in the channel without a link, fall back to a pooled one.
          const fallback = await takeMeeting();
          code = fallback.meetingCode;
          await logFailure({
            command: name,
            slot: slotKey,
            guildId: interaction.guildId ?? null,
            user: interaction.user?.username,
            reason: err.message,
            fellBackTo: code,
            summary: `Couldn't mint room ${slotKey} for server ${interaction.guildId}, posted a pooled link instead.`,
          });
        }

        if (!code) {
          // A DM has no server, so there are no standing rooms to hand out.
          // Give a fresh pooled link instead of quietly doing nothing, which
          // matches what /meet would have done in the same place.
          const fresh = await takeMeeting();
          const message = await safeReply(interaction, meetPost(fresh.meetingUri));
          watchParticipants(message, fresh.name);

          await rememberSpace(scopeOf(interaction), {
            name: fresh.name,
            code: fresh.meetingCode,
            uri: fresh.meetingUri,
            channelId: interaction.channelId,
            requestedBy: interaction.user?.username,
          });
          await logMeetCreated({
            ...where(interaction),
            command: `/${name}`,
            meetingCode: fresh.meetingCode,
            meetingUri: fresh.meetingUri,
            note: "typed room requested in a DM; no rooms exist there, posted a pooled link",
          });
          return;
        }

        const message = await safeReply(interaction, meetPost(`https://meet.google.com/${code}`));

        // Live count. Every room is minted through this project's own token, so
        // the Meet API lets us read the space and count who's in it. The watch
        // logs one line and stops if a read ever fails.
        watchParticipants(message, `spaces/${code}`);

        // Registered too, so a bare /end in this channel ends the room people
        // are actually sitting in rather than the last /meet link. The
        // canonical name is needed here for the same reason resolveSpace
        // resolves it: endActiveConference rejects a meeting-code alias.
        let canonicalName = `spaces/${code}`;
        try {
          canonicalName = (await getSpace(`spaces/${code}`)).name;
        } catch {
          // Unreadable space: the link still posts, the count just won't work.
        }
        await rememberSpace(scopeOf(interaction), {
          name: canonicalName,
          code,
          uri: `https://meet.google.com/${code}`,
          channelId: interaction.channelId,
          requestedBy: interaction.user?.username,
        });

        await logRoomPosted({
          command: name,
          slot: slotKey,
          guildId: interaction.guildId ?? null,
          channelId: interaction.channelId,
          user: interaction.user?.username,
          userId: interaction.user?.id,
          meetingCode: code,
          isMainGuild: isMainGuild(interaction.guildId ?? null),
        });
        return;
      }
    }

    if (interaction.commandName === "meet") {
      await interaction.deferReply(); // Meet API call can take a second or two

      try {
        const space = await takeMeetingWithCooldown(interaction);
        if (!space) return; // cooling down; already replied

        const message = await interaction.editReply(meetPost(space.meetingUri));

        watchParticipants(message, space.name);

        await rememberSpace(scopeOf(interaction), {
          name: space.name,
          code: space.meetingCode,
          uri: space.meetingUri,
          channelId: interaction.channelId,
          requestedBy: interaction.user.username,
        });

        await logMeetCreated({
          ...where(interaction),
          command: "/meet",
          meetingCode: space.meetingCode,
          meetingUri: space.meetingUri,
          isMainGuild: isMainGuild(interaction.guildId ?? null),
        });
      } catch (err) {
        console.error("Failed to create Meet space:", err);
        await logFailure({
          ...where(interaction),
          command: "/meet",
          reason: err.message,
        });
        await safeReply(interaction,
          "? Couldn't create a Meet link. Check the bot's logs — this usually " +
            "means the Google OAuth token expired or the Meet API isn't enabled " +
            "on the Google Cloud project."
        );
      }
      return;
    }

    if (interaction.commandName === "servers") {
      await handleServers(interaction);
      return;
    }

    // The owner's own commands. Discord hides these from everyone else, but
    // the handler checks anyway - typed text reaches here too.
    if (
      interaction.commandName === "roster" ||
      interaction.commandName === "globalroster" ||
      interaction.commandName === "globallast"
    ) {
      await handleOwnerOnly(interaction, interaction.commandName);
      return;
    }

    if (interaction.commandName === "giverole") {
      const user = interaction.options.getUser("user");
      const roleName = interaction.options.getString("role");
      const admin = interaction.options.getBoolean("admin") ?? false;

      if (!user || !roleName) {
        await safeReply(interaction, {
          content: "I need both a person and a role name.",
          ephemeral: true,
        });
        return;
      }

      // Creating a role and checking the hierarchy can take longer than
      // Discord's 3-second deadline, so take the pressure off first.
      await interaction.deferReply();
      await handleGiveRole(interaction, { userId: user.id, roleName, admin });
      return;
    }

    if (interaction.commandName === "rand") {
      await interaction.deferReply();

      try {
        const space = await takeMeetingWithCooldown(interaction);
        if (!space) return; // cooling down; already replied
        const message = await interaction.editReply(meetPost(space.meetingUri));
        watchParticipants(message, space.name);

        await rememberSpace(scopeOf(interaction), {
          name: space.name,
          code: space.meetingCode,
          uri: space.meetingUri,
          channelId: interaction.channelId,
          requestedBy: interaction.user.username,
        });

        await logMeetCreated({
          ...where(interaction),
          command: "/rand",
          meetingCode: space.meetingCode,
          meetingUri: space.meetingUri,
          isMainGuild: isMainGuild(interaction.guildId ?? null),
        });
      } catch (err) {
        console.error("Failed to create Meet space for /rand:", err);
        await logFailure({
          ...where(interaction),
          command: "/rand",
          reason: err.message,
        });
        await safeReply(interaction, "? Couldn't create a meeting. " + apiHint(err));
      }
      return;
    }

    if (interaction.commandName === "schedule") {
      const minutes = interaction.options.getInteger("minutes");
      const title = interaction.options.getString("title");
      const notifyRole = interaction.options.getRole("notify");

      if (minutes < 1 || minutes > MAX_SCHEDULE_MINUTES) {
        await safeReply(interaction, {
          content: `?? Please pick a time between 1 and ${MAX_SCHEDULE_MINUTES} minutes (${Math.floor(
            MAX_SCHEDULE_MINUTES / 1440
          )} days) from now.`,
          ephemeral: true,
        });
        return;
      }

      const runAt = new Date(Date.now() + minutes * 60_000);

      const schedule = await addSchedule(scopeOf(interaction), {
        runAt: runAt.toISOString(),
        channelId: interaction.channelId,
        guildId: interaction.guildId,
        title,
        notifyRoleId: notifyRole?.id ?? null,
        requestedByTag: interaction.user.username,
        requestedById: interaction.user.id,
      });

      scheduleTimer(schedule);

      const unixSeconds = Math.floor(runAt.getTime() / 1000);
      await safeReply(interaction,
        `? Meeting${title ? ` "${title}"` : ""} scheduled for <t:${unixSeconds}:F> ` +
          `(<t:${unixSeconds}:R>). I'll post a fresh link here when it's time` +
          `${notifyRole ? `, and ping ${notifyRole}` : ""}.`
      );

      await logScheduled({
        ...where(interaction),
        scheduleId: schedule.id,
        title: title ?? null,
        minutes,
        runsAt: schedule.runAt,
        notifyRoleId: notifyRole?.id ?? null,
      });
      return;
    }

    if (interaction.commandName === "end") {
      await interaction.deferReply();

      const space = await resolveSpace(interaction);
      if (!space) {
        await logDenied({
          ...where(interaction),
          command: "/end",
          reason: "no meeting on record for this channel",
        });
        return void (await safeReply(interaction, NO_MEETING));
      }

      try {
        // No active conference means nobody ever joined — not a failure.
        const current = await getSpace(space.name);
        if (!current.activeConference) {
          await logDenied({
            ...where(interaction),
            command: "/end",
            meetingCode: space.code,
            reason: "no live call to end",
          });
          return void (await safeReply(interaction, `? Nobody has joined \`${space.code}\` yet, so there's no call to end.`));
        }

        await endActiveConference(space.name);
        await logEnded({
          ...where(interaction),
          meetingCode: space.code,
          meetingUri: current.meetingUri,
        });
        await safeReply(interaction, `?? Ended the call in \`${space.code}\`. Everyone still in it was dropped.`);
      } catch (err) {
        console.error("Failed to end active conference:", err);
        // Everyone can leave between the check above and the call landing,
        // in which case Google answers FAILED_PRECONDITION, not an error
        // worth shouting about.
        if (/no active conference/i.test(err.message)) {
          return void (await safeReply(interaction, `? Everyone had already left \`${space.code}\`.`));
        }
        if (/\(403\)|PERMISSION_DENIED/i.test(err.message)) {
          return void (await safeReply(interaction,
            `? Google refused to end \`${space.code}\` - this host doesn't own that meeting, so it can't be ended from here.`
          ));
        }
        await logFailure({
          ...where(interaction),
          command: "/end",
          meetingCode: space.code,
          reason: err.message,
        });
        await safeReply(interaction, "? Couldn't end the meeting. " + apiHint(err));
      }
      return;
    }

    // Reached only when no branch above claimed the command. Falling off the
    // end without replying is what makes Discord show "This interaction
    // failed": it waits 3s for an answer, gets nothing, and reports a bad
    // request to the user. So an unrecognised command is answered explicitly
    // instead - which is also the honest signal that the bot's registered
    // commands and its handlers have drifted apart.
    await logEvent("warn", "command.unknown", {
      ...where(interaction),
      command: interaction.commandName ?? null,
      typed: Boolean(interaction.isTextCommand),
      summary: `No handler for "${interaction.commandName ?? "(none)"}".`,
    });
    await safeReply(interaction, `I don't know that command: \`${interaction.commandName ?? "?"}\`.`);
  } catch (err) {
    // Belt-and-braces: whatever went wrong, don't let it escape and take
    // the bot down — log it and let the user know something failed.
    console.error("Unexpected error handling command:", err);
    await logFailure({
      ...where(interaction),
      command: interaction.commandName,
      reason: err.message,
      summary: "Unhandled error while running a command.",
    });
    await safeReply(interaction, "? Something went wrong running that command.");
  }
  }
}

client.on("interactionCreate", async (interaction) => {
  if (!interaction.isChatInputCommand()) return;
  await handleCommand(interaction);
});

/**
 * Adapts a plain-text command into the shape handleCommand expects, so `/meet`
 * and a typed "meet" run the exact same code path.
 *
 * Works in DMs as well as servers, which matters for a user install: if you
 * can DM the bot, you can type `rand` or `meet` there too. A DM has no
 * server and so no standing rooms, which the text branch handles by posting
 * a pooled link instead.
 */
function textCommandFrom(message, parsed) {
  const options = parsed.options;
  let sent = null;

  return {
    commandName: parsed.name,
    user: message.author,
    // The member who ran it, for the permission checks. A Message's member
    // is the same shape as a GuildMember, so it carries permissions and roles.
    member: message.member ?? null,
    // The client, for the commands that make API calls of their own.
    client,
    channelId: message.channelId,
    guildId: message.guild?.id ?? null,
    guild: message.guild,
    channel: message.channel,
    isTextCommand: true,
    deferred: false,
    replied: false,
    // Messages have no 3-second interaction deadline, so a plain reply is
    // already fast enough; the API call happens after it goes out.
    async deferReply() {
      this.deferred = true;
    },
    async reply(payload) {
      this.replied = true;
      sent = await message.reply(payload);
      return sent;
    },
    async editReply(payload) {
      if (sent) return sent.edit(payload);
      return this.reply(payload);
    },
    options: {
      getString: (key) => (options[key] === undefined ? null : String(options[key])),
      getInteger: (key) => (options[key] === undefined ? null : Number(options[key])),
      // Nothing sensible to hand back for a role from typed text; the only
      // command using it is /schedule, which treats null as "don't ping".
      getRole: () => null,
      // Typed `giverole @person Role Name` needs the mention and the rest of
      // the message, neither of which fits the slash-command option shape.
      getUser: () => options.user ?? null,
      getBoolean: (key) => (options[key] === undefined ? null : Boolean(options[key])),
    },
    // The raw message, for the typed giverole handler.
    mentions: message.mentions,
    content: message.content ?? "",
  };
}

client.on("messageCreate", async (message) => {
  try {
    // Works in DMs too, not just servers: as a user app you can DM the bot and
    // type the same words. Standing rooms are per server, so a typed `meet` in
    // a DM falls back to a fresh pooled link rather than doing nothing.
    if (message.author.bot) return;
    const parsed = parseTextCommand(message.content);
    if (!parsed) return;
    await handleCommand(textCommandFrom(message, parsed));
  } catch (err) {
    console.error("Failed to handle text command:", err);
  }
});

client.login(process.env.DISCORD_TOKEN);
