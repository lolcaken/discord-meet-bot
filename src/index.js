import "dotenv/config";
import {
  Client,
  GatewayIntentBits,
  Partials,
  ActivityType,
} from "discord.js";
import { warmUpAuth } from "./googleMeet.js";
import { initPool, poolSize } from "./meetingPool.js";
import { commandEnabled, featureEnabled } from "./config.js";
import { isTransient } from "./retry.js";
import { countServicedGuilds, seedGuildRooms } from "./guildRooms.js";
import { migrateLegacyData } from "./dataPaths.js";
import { writeGuildInfo, refreshAllGuildInfo } from "./scopeInfo.js";
import { rebuild as rebuildInventory } from "./inventory.js";
import { refreshAllReports } from "./scopeReports.js";
import { PRELOADED_MEETS } from "./preloadedMeets.js";
import { parseTextCommand } from "./textCommands.js";
import { routeFor } from "./routes.js";
import { setClient } from "./runtime.js";
import { every } from "./timers.js";
import {
  MAIN_GUILD_ID,
  isMainGuild,
  describeScope,
  where,
  checkAllowed,
} from "./context.js";
import { safeReply } from "./reply.js";
import { MEET_COOLDOWN_S } from "./cooldowns.js";
import { scanAndArm } from "./scheduler.js";
import { sweepCalls } from "./callSweeper.js";
import { handleLast } from "./commands/last.js";
import { handleOwnerOnly } from "./commands/owner.js";
import { handleServers } from "./commands/servers.js";
import { handleTypedGiveRole, handleSlashGiveRole } from "./commands/giverole.js";
import { handleWho } from "./commands/who.js";
import { handleMeet, handleRand } from "./commands/meet.js";
import { handleTypedRoom } from "./commands/room.js";
import { handleSchedule } from "./commands/schedule.js";
import { handleEnd } from "./commands/end.js";
import { handleRoomName, handleRooms } from "./commands/roomname.js";
import { handlePingMe } from "./commands/squad.js";
import { handleLeaderboard, handleRecent } from "./commands/history.js";
import { handlePrivateMeet, handlePrivateMeetComponent } from "./commands/privatemeet.js";
import {
  logReady,
  logCommand,
  logDenied,
  logFailure,
  logEvent,
} from "./logger.js";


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

const RECHECK_INTERVAL_MS = 60_000; // re-scan schedules every minute
const CALL_SWEEP_MS = 60_000; // look for calls that have ended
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

// The scheduler and the owner commands need the live client, and index.js is
// where it is built, so it is handed over here rather than imported back.
setClient(client);

client.on("error", (err) => console.error("Discord client error:", err));
client.on("shardError", (err) => console.error("Discord shard error:", err));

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
  // The end-of-call report. The calls are on disk, so this also catches any
  // that ended while the bot was down - which is why it runs once at boot as
  // well as on a timer.
  if (featureEnabled("callRecap")) {
    await sweepCalls({ client }).catch((err) => {
      console.error("Call sweep failed:", err?.message ?? err);
    });
    every(CALL_SWEEP_MS, "Call sweep", () => sweepCalls({ client }), {
      onError: timerFailure,
    });
  }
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

/**
 * Every command, routed from one table.
 *
 * The handlers live in src/commands/, one per command, and the table that
 * decides which one runs lives in routes.js as a pure function - so the
 * order can be tested without a Discord client.
 */
async function handleCommand(interaction) {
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

    const route = routeFor(interaction.commandName, interaction.isTextCommand);
    if (route) {
      await runRoute(route, interaction);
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

/** Runs the handler the routing table picked. */
async function runRoute(route, interaction) {
  switch (route.handler) {
    case "meet":
      return handleMeet(interaction);
    case "rand":
      return handleRand(interaction);
    case "last":
      return handleLast(interaction);
    case "room":
      return handleTypedRoom(interaction, route.slot);
    case "owner":
      return handleOwnerOnly(interaction, interaction.commandName);
    case "servers":
      return handleServers(interaction);
    case "giveRole":
      return interaction.isTextCommand
        ? handleTypedGiveRole(interaction)
        : handleSlashGiveRole(interaction);
    case "who":
      return handleWho(interaction);
    case "schedule":
      return handleSchedule(interaction);
    case "end":
      return handleEnd(interaction);
    case "roomname":
      return handleRoomName(interaction);
    case "rooms":
      return handleRooms(interaction);
    case "pingme":
      return handlePingMe(interaction);
    case "leaderboard":
      return handleLeaderboard(interaction);
    case "recent":
      return handleRecent(interaction);
    case "privateMeet":
      return handlePrivateMeet(interaction);
    default:
      return null;
  }
}

client.on("interactionCreate", async (interaction) => {
  // Component interactions (the /privatemeet picker) are not chat-input
  // commands; route the private-meet picker before the slash gate below.
  if (
    (interaction.isStringSelectMenu?.() || interaction.isButton?.()) &&
    String(interaction.customId ?? "").startsWith("privatemeet:")
  ) {
    try {
      await handlePrivateMeetComponent(interaction);
    } catch (err) {
      console.error("Failed to handle privatemeet picker:", err);
      const note = { content: "? Something went wrong sending that private link.", components: [] };
      await (interaction.editReply?.(note) ?? interaction.update?.(note)).catch?.(() => {});
    }
    return;
  }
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

