import { fileIn, readJson, listScopes } from "./dataPaths.js";

/**
 * Which spaces belong to a server.
 *
 * Two places hold them: `rooms.json` (the standing rooms - the slots, one
 * code each) and `spaces.json` (the links the bot handed out). The standing
 * rooms are the ones people actually meet in, and they used to be missing
 * from the lookup entirely.
 *
 * The codes are what identify a space across the API, because the canonical
 * space name cannot be derived from a meeting code.
 */

/**
 * Every meeting code this server is known by.
 *
 * Private meetings (`/privatemeet`, recorded with `private: true`) are
 * excluded by default: `last` and `who` must never match or repost a call
 * that was only ever meant for specific people's DMs. Pass
 * `{ includePrivate: true }` to see them anyway (owner tooling).
 *
 * @param scope `{ guildId }` or `{ userId }`
 * @returns {string[]} the codes, without duplicates
 */
export async function serverCodesFor(scope, { includePrivate = false } = {}) {
  const codes = [];

  const rooms = await readJson(fileIn(scope, "rooms.json"), {});
  if (rooms && typeof rooms === "object" && !Array.isArray(rooms)) {
    for (const code of Object.values(rooms)) {
      if (typeof code === "string" && code) codes.push(code);
    }
  }

  const spaces = await readJson(fileIn(scope, "spaces.json"), []);
  if (Array.isArray(spaces)) {
    for (const entry of spaces) {
      if (!entry || typeof entry.code !== "string" || !entry.code) continue;
      if (entry.private === true && !includePrivate) continue;
      codes.push(entry.code);
    }
  }

  return [...new Set(codes)];
}

/**
 * Every private meeting code recorded in any scope (guilds and DMs),
 * lowercased. `who` scans the whole account's calls without a per-server
 * accept filter, so this is how it keeps private calls out of its answer.
 */
export async function allPrivateCodes() {
  const codes = new Set();
  for (const scope of await listScopes()) {
    const scopeArg = scope.guildId ? { guildId: scope.guildId } : { userId: scope.userId };
    const spaces = await readJson(fileIn(scopeArg, "spaces.json"), []);
    if (!Array.isArray(spaces)) continue;
    for (const entry of spaces) {
      if (entry?.private === true && typeof entry.code === "string" && entry.code) {
        codes.add(entry.code.toLowerCase());
      }
    }
  }
  return codes;
}
