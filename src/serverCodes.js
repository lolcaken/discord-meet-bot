import { fileIn, readJson } from "./dataPaths.js";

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
 * @param scope `{ guildId }` or `{ userId }`
 * @returns {string[]} the codes, without duplicates
 */
export async function serverCodesFor(scope) {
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
      if (entry && typeof entry.code === "string" && entry.code) codes.push(entry.code);
    }
  }

  return [...new Set(codes)];
}
