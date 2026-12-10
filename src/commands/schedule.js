import { addSchedule } from "../scheduleStore.js";
import { safeReply } from "../reply.js";
import { where, scopeOf } from "../context.js";
import { featureEnabled, limit } from "../config.js";
import { logScheduled } from "../logger.js";
import { scheduleTimer } from "../scheduler.js";

const MAX_SCHEDULE_MINUTES = limit("maxScheduleMinutes");

/**
 * /schedule: post a fresh link here later.
 */
export async function handleSchedule(interaction) {
  if (!featureEnabled("schedules")) {
    await safeReply(interaction, {
      content: "`/schedule` is switched off in the bot's config.json.",
      ephemeral: true,
    });
    return;
  }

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
