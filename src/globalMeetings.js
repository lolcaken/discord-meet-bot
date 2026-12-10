import { countInside, CHECK_PER_GUILD } from "./liveMeetings.js";
import { renderPresence } from "./presence.js";
import { spacesForEveryGuild, allSpaces } from "./spaceRegistry.js";
import { readScopeInfo } from "./scopeInfo.js";
import { listScopes } from "./dataPaths.js";

/**
 * The view across every server the bot is in.
 *
 * `last` answers "where are people right now" for one server. The global
 * commands answer the same question for all of them, and also want a roster:
 * who has been using the bot, and who is in the call right now.
 *
 * Everything here is read-only apart from the Meet API calls, which are the
 * same ones the participant counter already makes.
 */

/** Guild scans run this many at a time in `liveMeetingsEverywhere`. */
export const GLOBAL_SCAN_CONCURRENCY = 6;

/**
 * Every live meeting across every server the bot is in, newest first within
 * each server.
 *
 * Guilds are scanned concurrently (bounded), while each guild's own spaces
 * are still walked newest-first and stop at its first live call — so the
 * per-server answer is unchanged, just reached without waiting on every
 * other server in turn.
 *
 * @param client the Discord client, used for server names
 * @param options.scope restrict to one guild (used by the per-server command)
 * @param options.inspect how to read a space (the Meet API, in production)
 */
export async function liveMeetingsEverywhere(
  client,
  { scope = null, perGuild = CHECK_PER_GUILD, inspect = countInside, concurrency = GLOBAL_SCAN_CONCURRENCY } = {}
) {
  const guilds = scope
    ? [{ guildId: scope, entries: await allSpaces({ guildId: scope }) }]
    : await spacesForEveryGuild();

  // DM scopes ride along in the global view: a private call started in a
  // DM leaves its spaces.json under data/dms/<userId>/, and the owner
  // asking "what is live everywhere" should still see it, labelled DM.
  if (!scope) {
    for (const found of await listScopes()) {
      if (!found.userId) continue;
      const entries = await allSpaces({ userId: found.userId });
      if (entries.length) guilds.push({ guildId: null, userId: found.userId, entries });
    }
  }

  const foundByGuild = new Array(guilds.length).fill(null);
  let nextGuild = 0;
  const workers = Array.from(
    { length: Math.max(1, Math.min(concurrency, guilds.length || 1)) },
    async () => {
      while (nextGuild < guilds.length) {
        const gi = nextGuild++;
        const { guildId, userId, entries } = guilds[gi];
        const guild = guildId ? client.guilds.cache.get(guildId) : null;
        const info = await readScopeInfo(guildId ? { guildId } : { userId });

        for (const entry of entries.slice(0, perGuild)) {
          const result = await inspect(entry);
          if (result.kind !== "live") continue; // unreadable, or nobody in it

          foundByGuild[gi] = {
            guildId: guildId ?? null,
            userId: userId ?? null,
            guildName: guildId
              ? (guild?.name ?? info?.name ?? guildId)
              : `DM (${info?.username ?? info?.displayName ?? userId})`,
            entry,
            count: result.count,
            participants: result.participants ?? [],
            names: result.names ?? [],
            private: entry.private === true,
          };
          // One live meeting per server: the newest one with people in it. A server
          // with two live calls is rare, and reporting both would bury the answer.
          break;
        }
      }
    }
  );
  await Promise.all(workers);

  const found = foundByGuild.filter(Boolean);

  // Busiest call first, so the one with the most people in it is the one the
  // owner sees at the top.
  found.sort((a, b) => b.count - a.count || a.guildName.localeCompare(b.guildName));
  return found;
}

/**
 * The roster: who has used the bot, and where.
 *
 * `requestedBy` is the username that asked for each meeting, so this is a
 * record of who the bot has been working for - not Discord's member list,
 * which the bot can't read without the privileged intent.
 */
export async function rosterEverywhere(client, { scope = null } = {}) {
  const guilds = scope
    ? [{ guildId: scope, entries: await allSpaces({ guildId: scope }) }]
    : await spacesForEveryGuild();

  const rows = [];
  for (const { guildId, entries } of guilds) {
    const guild = client.guilds.cache.get(guildId);
    const info = await readScopeInfo({ guildId });

    const people = new Map();
    for (const entry of entries) {
      const who = entry.requestedBy ?? "unknown";
      const existing = people.get(who) ?? { name: who, meetings: 0, lastAt: null };
      existing.meetings++;
      if (!existing.lastAt || (entry.at && entry.at > existing.lastAt)) {
        existing.lastAt = entry.at ?? null;
      }
      people.set(who, existing);
    }

    rows.push({
      guildId,
      guildName: guild?.name ?? info?.name ?? guildId,
      memberCount: guild?.memberCount ?? info?.memberCount ?? null,
      totalMeetings: entries.length,
      people: [...people.values()].sort((a, b) => b.meetings - a.meetings),
    });
  }

  // The scopes come off the filesystem, whose order isn't guaranteed, so sort
  // them: busiest server first, then by name. The owner reads these lists and
  // they should not reshuffle between runs.
  rows.sort((a, b) => b.totalMeetings - a.totalMeetings || a.guildName.localeCompare(b.guildName));
  return rows;
}

/** Plain-text rendering of the global roster, trimmed to Discord's 2000. */
export function renderRoster(rows) {
  if (!rows.length) return "No meetings handed out yet, anywhere.";

  const lines = [`roster - ${rows.length} server(s)`];
  for (const row of rows) {
    lines.push("");
    lines.push(`${row.guildName} - ${row.totalMeetings} meeting(s)`);
    for (const person of row.people) {
      const when = person.lastAt ? person.lastAt.slice(0, 10) : "";
      lines.push(`   ${person.name} - ${person.meetings} meeting(s)${when ? ` - last ${when}` : ""}`);
    }
  }

  // Trim whole lines until it fits, rather than letting Discord reject it.
  while (lines.join("\n").length > 1950 && lines.length > 1) lines.pop();
  if (lines.join("\n").length > 1950) return "That roster is too long to show. Narrow it to one server.";
  return lines.join("\n");
}

/** Plain-text rendering of live meetings across servers. */
export function renderLiveMeetings(found) {
  if (!found.length) return "No people active rn lol";

  const lines = [`live meetings - ${found.length}`];
  for (const item of found) {
    lines.push("");
    lines.push(`${item.guildName}${item.private ? " (private)" : ""}`);
    // The names, when there are any. The count is always right; the list of
    // names is only ever the first few.
    const names = item.participants?.length
      ? ` - ${renderPresence(item.participants)}`
      : "";
    lines.push(`   ${item.entry.uri} - ${item.count} in it${names}`);
  }

  while (lines.join("\n").length > 1950 && lines.length > 1) lines.pop();
  return lines.join("\n");
}
