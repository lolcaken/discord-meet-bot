/**
 * Plain-text commands for servers: `cd` (or `meet`), `meet2`…`meetN`, `rand`
 * and `last`.
 *
 * `cd` is the short alias for `meet` and resolves to the same preloaded link
 * 1 — the default standing room. There's deliberately no typed `meet1`:
 * typing that does nothing, because `meet` already is that one. The
 * preloaded links are text-only too: there's no /meet1 slash command, so
 * they don't clutter the command palette. `/meet` stays random from the pool.
 *
 * `last` re-posts whichever meeting currently has people in it, for when
 * someone missed the link. It is typed-only and servers-only; the handler
 * decides that, since parsing here is context-free.
 *
 * Returns null for anything that isn't one of those exact words, which is
 * what keeps ordinary conversation safe: "lets meet tomorrow" and
 * "i met him today" both fall through.
 *
 * A command switched off in config.json doesn't parse at all, so it behaves
 * exactly as if it had never existed.
 */

import { commandEnabled, featureEnabled } from "./config.js";

// Short aliases, resolved to the command they stand in for. `cd` is
// change-directory shorthand, which is muscle memory for anyone used to a
// terminal and quicker than typing "meet" in a busy channel.
const ALIASES = { cd: "meet" };

// Slot 1 is reached by typing plain `meet` (or `cd`), so this deliberately
// skips it. Any slot >= 2 parses; the handler ignores ones with no entry in
// PRELOADED_MEETS, which keeps this from needing to know the slot count.
const PRELOADED = /^meet([2-9]|[1-9][0-9]+)$/;

const KNOWN = new Set([
  "meet",
  "rand",
  "last",
  "who",
  "servers",
  "roster",
  "globalroster",
  "globallast",
  "giverole",
]);

// Commands that take arguments, so the message doesn't have to be exactly the
// command word. `giverole @person Role Name` is the only one for now.
//
// The rest stay exact-match on purpose: a command word inside a sentence
// never fires, which is what keeps ordinary conversation safe.
const TAKES_ARGUMENTS = new Set(["giverole"]);

/**
 * Is this parsed command allowed to run?
 *
 * The typed standing rooms (`meet`, `cd`, `meet2`…`meetN`) need both the meet
 * command and the standing-rooms feature, because they are the standing-room
 * flavour of meet - switch off either and there's nothing to post.
 *
 * Slot 1 is reached by typing plain `meet`, so it counts as a standing room
 * even though it doesn't match the PRELOADED pattern, which is for slots 2+.
 */
function isEnabled(name) {
  const isStandingRoom = name === "meet" || PRELOADED.test(name);
  if (isStandingRoom) {
    return commandEnabled("meet") && featureEnabled("standingRooms");
  }
  return commandEnabled(name);
}

export function parseTextCommand(content) {
  if (typeof content !== "string") return null;

  // A leading "!" is accepted as a familiar nudge, but never required.
  const text = content.trim().replace(/^!/, "").trim();
  if (!text || text.startsWith("/")) return null; // "/" is the slash-command path

  // The command word is the first one, and the rest are its arguments.
  const [word, ...rest] = text.split(/\s+/);
  const name = ALIASES[word.toLowerCase()] ?? word.toLowerCase();
  if (!KNOWN.has(name) && !PRELOADED.test(name)) return null;
  if (!isEnabled(name)) return null;

  // Everything except the argument-taking commands has to be the whole
  // message, so a command word inside a sentence never fires.
  if (!TAKES_ARGUMENTS.has(name) && rest.length) return null;

  // A command that needs arguments can't do anything without them, so it
  // doesn't fire on its own either.
  if (TAKES_ARGUMENTS.has(name) && !rest.length) return null;

  // The args key is only there when there are arguments, so the shape of
  // every other command is exactly what it always was.
  const options = { name };
  if (rest.length) options.args = rest.join(" ").trim();
  return { name, options };
}
