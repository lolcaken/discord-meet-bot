import { fileIn, readJson, updateJson } from "./dataPaths.js";

/**
 * Friendly names for a server's standing rooms, one small file per server:
 * `data/guilds/<guildId>/room-names.json`, shaped `{ "2": "gaming" }`.
 *
 * Slot numbers stay the storage (rooms.json decides the links); the alias
 * is only how people ask for a slot in typed words — `meet gaming` routes
 * to the slot aliased `gaming`. Aliases are stored lowercased, one per
 * slot 1-4, and validated so they can never collide with the command
 * words themselves (`quiet`, `squad`, `meet…`).
 */

const file = (guildId) => fileIn({ guildId }, "room-names.json");

/** Slots that can carry an alias — the four canonical standing rooms. */
export const NAMED_SLOTS = ["1", "2", "3", "4"];

/** Words an alias may not be, because the parser reads them first. */
const RESERVED_ALIASES = new Set(["quiet", "squad", "meet", "rand", "cd", "qmeet"]);

const ALIAS_PATTERN = /^[a-z0-9][a-z0-9_-]{0,23}$/;

/**
 * Normalize an alias as typed into its stored form, or null when it is
 * empty, malformed, or reserved. Case is folded: `Gaming` stores `gaming`.
 */
export function normalizeRoomAlias(name) {
  const alias = String(name ?? "").trim().toLowerCase();
  if (!ALIAS_PATTERN.test(alias)) return null;
  if (RESERVED_ALIASES.has(alias) || /^meet\d*$/.test(alias)) return null;
  return alias;
}

/** Every alias in a server, as `{ slot: alias }` with only valid entries. */
export async function loadRoomNames(guildId) {
  const raw = await readJson(file(guildId), {});
  const out = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const slot of NAMED_SLOTS) {
    const alias = normalizeRoomAlias(raw[slot]);
    if (alias) out[slot] = alias;
  }
  return out;
}

/**
 * Set (or, with a null name, clear) one slot's alias. Returns the updated
 * alias map. Throws on an invalid slot or alias so the caller can explain.
 */
export async function setRoomName(guildId, slot, name) {
  const key = String(slot);
  if (!NAMED_SLOTS.includes(key)) throw new Error(`Invalid room slot: ${slot}`);
  const alias = name === null || name === undefined || String(name).trim() === ""
    ? null
    : normalizeRoomAlias(name);
  if (name && !alias) throw new Error(`Invalid room name: ${name}`);

  return updateJson(file(guildId), {}, (current) => {
    const next = { ...(current && typeof current === "object" && !Array.isArray(current) ? current : {}) };
    // One alias names at most one slot: drop it from any other slot first.
    if (alias) {
      for (const s of Object.keys(next)) {
        if (s !== key && String(next[s]).toLowerCase() === alias) delete next[s];
      }
      next[key] = alias;
    } else {
      delete next[key];
    }
    return next;
  });
}

/**
 * The slot a typed word names in this server, or null. Matching is
 * case-insensitive and whole-word: callers pass the topic's first word.
 */
export async function roomSlotForAlias(guildId, word) {
  if (!guildId || !word) return null;
  const wanted = normalizeRoomAlias(word);
  if (!wanted) return null;
  const names = await loadRoomNames(guildId);
  for (const [slot, alias] of Object.entries(names)) {
    if (alias === wanted) return slot;
  }
  return null;
}
