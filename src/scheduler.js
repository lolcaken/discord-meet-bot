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
  // The scope rides along on the entry, because a bare timer has no idea which
  // server it belongs to.
  const scope = schedule.__scope ?? (schedule.guildId ? { guildId: schedule.guildId } : { userId: schedule.requestedById });
  await removeSchedule(scope, schedule.id); // remove first so a crash can't loop-fire it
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

export function scheduleTimer(schedule) {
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
