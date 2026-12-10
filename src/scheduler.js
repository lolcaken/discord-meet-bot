import {
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
} from "discord.js";
import { loadAllSchedules, removeSchedule } from "./scheduleStore.js";
import { rememberSpace } from "./spaceRegistry.js";
import { takeMeeting } from "./meetingPool.js";
import { featureEnabled, limit } from "./config.js";
import { logMeetCreated, logFailure } from "./logger.js";
import { getClient } from "./runtime.js";

const GOOGLE_MEET_LOGO_URL =
  "https://fonts.gstatic.com/s/i/productlogos/meet_2020q4/v6/web-96dp/logo_meet_2020q4_color_2x_web_96dp.png";

// setTimeout can't reliably wait longer than ~24.8 days; we cap well under
// that and re-check schedules periodically instead of relying on one giant
// timer, so this survives being wrong by a few minutes at worst.
const MAX_SCHEDULE_MINUTES = limit("maxScheduleMinutes");

const pendingTimers = new Set();

export function buildMeetEmbed({ space, title, requestedByTag }) {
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

export async function fireSchedule(schedule) {
  // Scheduling switched off: never fire, and leave the entry on disk so
  // turning it back on can still post it (overdue entries fire on re-arm).
  if (!featureEnabled("schedules")) return;

  // The scope rides along on the entry, because a bare timer has no idea which
  // server it belongs to.
  const scope = schedule.__scope ?? (schedule.guildId ? { guildId: schedule.guildId } : { userId: schedule.requestedById });
  try {
    await removeSchedule(scope, schedule.id); // remove first so a crash can't loop-fire it
  } catch (err) {
    console.error(`Scheduled meeting ${schedule.id} could not be removed before firing:`, err);
    return;
  }
  try {
    const channel = await getClient().channels.fetch(schedule.channelId);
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

/** Largest delay setTimeout accepts before it wraps around and fires at once. */
export const MAX_TIMEOUT_MS = 2_147_483_647;

export function scheduleTimer(schedule) {
  // Scheduling switched off: arm nothing. (Previously only the recheck
  // sweep consulted the switch, so a schedule created while it was off
  // still fired from the timer armed at creation.)
  if (!featureEnabled("schedules")) return;

  const target = new Date(schedule.runAt).getTime();
  if (Number.isNaN(target)) return;
  const delay = target - Date.now();
  if (delay > MAX_SCHEDULE_MINUTES * 60_000) return; // will be picked up by recheck loop later
  if (pendingTimers.has(schedule.id)) return;

  pendingTimers.add(schedule.id);
  // Clamp to setTimeout's ceiling and re-arm: an over-long delay handed to
  // setTimeout unclamped wraps to ~1ms and would post the meeting now.
  const clamped = Math.min(Math.max(delay, 0), MAX_TIMEOUT_MS);
  setTimeout(() => {
    pendingTimers.delete(schedule.id);
    // Not actually due yet (we woke early at the clamp): re-arm and wait on.
    if (new Date(schedule.runAt).getTime() - Date.now() > 0) {
      scheduleTimer(schedule);
      return;
    }
    fireSchedule(schedule).catch((err) => {
      console.error(`Scheduled meeting ${schedule.id} failed:`, err);
    });
  }, clamped);
}

export async function scanAndArm() {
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
    // One malformed entry (bad date, dead scope) must never block the rest
    // of the sweep — each entry gets its own try/catch and the scan moves on.
    try {
      if (!schedule.runAt) continue;
      const at = new Date(schedule.runAt).getTime();
      if (Number.isNaN(at)) {
        console.error(`Skipping schedule ${schedule.id}: unparseable runAt ${schedule.runAt}`);
        continue;
      }
      if (at <= now) {
        await fireSchedule(schedule); // overdue (e.g. bot was offline) — fire immediately
      } else {
        scheduleTimer(schedule);
        armed++;
      }
    } catch (err) {
      console.error(`Schedule ${schedule.id} failed during scan (continuing):`, err);
      await logFailure({
        scheduleId: schedule.id,
        channelId: schedule.channelId ?? null,
        reason: err.message,
        summary: "A scheduled meeting entry failed during the scan and was skipped.",
      }).catch(() => {});
    }
  }
  return armed;
}
