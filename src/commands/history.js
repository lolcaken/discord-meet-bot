import { safeReply } from "../reply.js";
import { where, scopeOf } from "../context.js";
import { loadCalls } from "../callStore.js";
import { displayNameOf } from "../presence.js";
import { participantNames } from "../liveMeetings.js";
import { humanDuration } from "../callReport.js";
import { logEvent } from "../logger.js";

/**
 * Server history from calls.json: who hung out most (`/leaderboard`), and
 * the calls that just ended (`/recent`). Both read only what the watcher
 * recorded and the sweeper marked reported — attendees included — so they
 * work for calls the bot watched live, and say so plainly when there is
 * nothing recorded yet.
 */

export const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_LEADERBOARD_ROWS = 10;
export const RECENT_LIMIT = 10;

/** A recorded call's span: first join to last leave across its attendees. */
export function callSpan(call) {
  const attendees = Array.isArray(call?.attendees) ? call.attendees : [];
  let startMs = NaN;
  let endMs = NaN;
  for (const person of attendees) {
    const joined = Date.parse(person?.earliestStartTime ?? "");
    const left = Date.parse(person?.latestEndTime ?? "");
    if (!Number.isNaN(joined)) startMs = Number.isNaN(startMs) ? joined : Math.min(startMs, joined);
    if (!Number.isNaN(left)) endMs = Number.isNaN(endMs) ? left : Math.max(endMs, left);
  }
  if (Number.isNaN(startMs)) startMs = Date.parse(call?.startedAt ?? "");
  if (Number.isNaN(endMs)) endMs = Date.parse(call?.reportedAt ?? "");
  return { startMs, endMs, durationMs: Number.isNaN(startMs) || Number.isNaN(endMs) ? 0 : Math.max(0, endMs - startMs) };
}

/** One person's time inside one call, summed over their entries in it. */
function personMsInCall(attendees, name) {
  let total = 0;
  for (const person of attendees) {
    if (displayNameOf(person, "Guest") !== name) continue;
    const joined = Date.parse(person?.earliestStartTime ?? "");
    const left = Date.parse(person?.latestEndTime ?? "");
    if (!Number.isNaN(joined) && !Number.isNaN(left) && left > joined) total += left - joined;
  }
  return total;
}

/**
 * Rank hangout participants by total time in calls, then calls joined.
 * `range: "week"` keeps only calls that ended (or were reported) inside
 * the last seven days.
 */
export function aggregateLeaderboard(calls, { range = "all", now = Date.now() } = {}) {
  const list = Array.isArray(calls) ? calls : [];
  const since = range === "week" ? now - WEEK_MS : -Infinity;
  const people = new Map();

  for (const call of list) {
    const attendees = Array.isArray(call?.attendees) ? call.attendees : [];
    if (!attendees.length) continue;
    const { endMs } = callSpan(call);
    const reference = Number.isNaN(endMs) ? Date.parse(call?.reportedAt ?? "") : endMs;
    if (!Number.isNaN(reference) && reference < since) continue;

    const namesInCall = new Set(attendees.map((p) => displayNameOf(p, "Guest")));
    for (const name of namesInCall) {
      const row = people.get(name) ?? { name, totalMs: 0, calls: 0, lastAt: null };
      row.totalMs += personMsInCall(attendees, name);
      row.calls++;
      const last = Number.isNaN(reference) ? null : new Date(reference).toISOString();
      if (last && (!row.lastAt || last > row.lastAt)) row.lastAt = last;
      people.set(name, row);
    }
  }

  return [...people.values()]
    .sort((a, b) => b.totalMs - a.totalMs || b.calls - a.calls || a.name.localeCompare(b.name))
    .slice(0, MAX_LEADERBOARD_ROWS);
}

/** The most recently ended calls, newest first, with span and names. */
export function recentEndedCalls(calls, { limit = RECENT_LIMIT } = {}) {
  const list = Array.isArray(calls) ? calls : [];
  return list
    .filter((c) => c && (c.reportedAt || Array.isArray(c.attendees)))
    .map((call) => {
      const span = callSpan(call);
      const endedMs = !Number.isNaN(span.endMs)
        ? span.endMs
        : Date.parse(call.reportedAt ?? call.startedAt ?? "");
      return {
        code: call.code ?? null,
        durationMs: span.durationMs,
        names: participantNames(call.attendees ?? []),
        endedMs,
      };
    })
    .sort((a, b) => (Number.isNaN(b.endedMs) ? -Infinity : b.endedMs) - (Number.isNaN(a.endedMs) ? -Infinity : a.endedMs))
    .slice(0, limit);
}

const discordRelative = (ms) =>
  Number.isFinite(ms) && !Number.isNaN(ms) ? `<t:${Math.floor(ms / 1000)}:R>` : "unknown time";

export function renderLeaderboard(rows, range = "all") {
  if (!rows?.length) {
    return range === "week"
      ? "No hangouts recorded in the last week yet."
      : "No hangouts recorded yet — calls the bot watched will show up here.";
  }
  const lines = [`leaderboard — ${range === "week" ? "this week" : "all time"}`];
  rows.forEach((row, i) => {
    lines.push(
      `${i + 1}. ${row.name} — ${humanDuration(row.totalMs)} in ${row.calls} call(s)` +
        (row.lastAt ? ` — last ${discordRelative(Date.parse(row.lastAt))}` : "")
    );
  });
  return lines.join("\n").slice(0, 1950);
}

export function renderRecent(list) {
  if (!list?.length) return "No ended calls recorded yet.";
  const ended = list;
  const lines = ["recent calls"];
  for (const call of ended) {
    const who = call.names?.length ? call.names.join(", ") : "nobody recorded";
    lines.push(
      `${call.code ?? "call"} — ${humanDuration(call.durationMs)} — ${discordRelative(call.endedMs)} — ${who}`
    );
  }
  return lines.join("\n").slice(0, 1950);
}

export async function handleLeaderboard(interaction) {
  if (!interaction.guildId) {
    await safeReply(interaction, "`/leaderboard` needs a server, so it can't be used in a DM.");
    return;
  }
  const requested = interaction.options?.getString?.("range") ?? "all";
  const range = requested === "week" ? "week" : "all";
  const rows = aggregateLeaderboard(await loadCalls(scopeOf(interaction)), { range });
  await safeReply(interaction, renderLeaderboard(rows, range));
  await logEvent("info", "leaderboard.listed", {
    ...where(interaction),
    command: "leaderboard",
    range,
    summary: `Listed the ${range} leaderboard (${rows.length} rows).`,
  });
}

export async function handleRecent(interaction) {
  if (!interaction.guildId) {
    await safeReply(interaction, "`/recent` needs a server, so it can't be used in a DM.");
    return;
  }
  const list = recentEndedCalls(await loadCalls(scopeOf(interaction)));
  await safeReply(interaction, renderRecent(list));
  await logEvent("info", "recent.listed", {
    ...where(interaction),
    command: "recent",
    summary: `Listed ${list.length} recent call(s).`,
  });
}
