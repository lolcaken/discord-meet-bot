import { fileIn, readJson, writeJson, listScopes } from "./dataPaths.js";

/**
 * The calls the bot has seen, one file per server (or per DM user).
 *
 * A call is written down the first time the bot sees it live, and the sweep
 * that posts the end-of-call report reads it from here. That split is the
 * whole point: the watcher is in memory and dies with the process, but the
 * call is on disk, so a report still goes out after a restart.
 *
 * The first message posted for a call is the one that gets the report, so a
 * later `last` repost of the same call does not replace it.
 */

const MAX_ENTRIES = 100;

const file = (scope) => fileIn(scope, "calls.json");

/** The calls in one scope. */
export async function loadCalls(scope) {
  const entries = await readJson(file(scope), []);
  return Array.isArray(entries) ? entries : [];
}

/** Every call across every scope, each tagged with the scope it belongs to. */
export async function loadAllCalls() {
  const out = [];
  for (const scope of await listScopes()) {
    const scopeArg = scope.guildId ? { guildId: scope.guildId } : { userId: scope.userId };
    const entries = await readJson(file(scopeArg), []);
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (entry && typeof entry === "object") out.push({ ...entry, __scope: scopeArg });
    }
  }
  return out;
}

/** One call, by its conference id, or null. */
export async function findCall(scope, conferenceId) {
  const calls = await loadCalls(scope);
  return calls.find((c) => c?.conferenceId === conferenceId) ?? null;
}

/**
 * Writes a call down, if it isn't already there.
 *
 * The first one wins: a call watched by two messages keeps the first
 * message, so the report lands on the original post rather than on whatever
 * was reposted most recently.
 */
export async function recordCall(scope, call) {
  const calls = await loadCalls(scope);
  if (calls.some((c) => c?.conferenceId === call?.conferenceId)) {
    return calls.find((c) => c?.conferenceId === call?.conferenceId);
  }

  const entry = {
    reportedAt: null,
    attendees: null,
    ...call,
  };

  await writeJson(file(scope), [entry, ...calls].slice(0, MAX_ENTRIES));
  return entry;
}

/**
 * Marks that a call's report could not be posted, so it is tried again.
 *
 * After a few failures the attempt is given up on, so a call that can never
 * be reported - a deleted space, a channel the bot lost access to - doesn't
 * get retried on every sweep forever.
 */
export async function markAttempt(scope, conferenceId) {
  const calls = await loadCalls(scope);
  const next = calls.map((c) =>
    c?.conferenceId === conferenceId ? { ...c, attempts: (c.attempts ?? 0) + 1 } : c
  );
  await writeJson(file(scope), next);
  return next.find((c) => c?.conferenceId === conferenceId) ?? null;
}

/**
 * Marks a call as reported, keeping the attendees for the history.
 */
export async function markReported(scope, conferenceId, { reportedAt, attendees } = {}) {
  const calls = await loadCalls(scope);
  const next = calls.map((c) =>
    c?.conferenceId === conferenceId
      ? { ...c, reportedAt: reportedAt ?? c.reportedAt, attendees: attendees ?? c.attendees }
      : c
  );
  await writeJson(file(scope), next);
  return next.find((c) => c?.conferenceId === conferenceId) ?? null;
}
