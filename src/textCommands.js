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
 * The meeting words themselves — `meet`, `cd`, `qmeet`, `meet2`… and
 * `rand` — may carry a topic after them, plus a leading `quiet`
 * word that posts without the @everyone ping or a leading `squad` word
 * that pings only the Call Squad role: `meet movie night`,
 * `meet2 quiet valorant`, `meet squad movie night`. The command word
 * still has to be the whole first word of the message, so
 * "meeting at 3" never fires, and the exact-match commands (`last`, `who`,
 * `rooms`, `pingme`, `leaderboard`, `recent`, …) still refuse trailing
 * words entirely.
 *
 * A command switched off in config.json doesn't parse at all, so it behaves
 * exactly as if it had never existed.
 */

import { commandEnabled, featureEnabled } from "./config.js";
import { sanitizeTopic } from "./meetPost.js";

// Short aliases, resolved to the command they stand in for. `cd` is
// change-directory shorthand, which is muscle memory for anyone used to a
// terminal and quicker than typing "meet" in a busy channel.
const ALIASES = { cd: "meet", qmeet: "meet", lb: "leaderboard" };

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
  "rooms",
  "pingme",
  "leaderboard",
  "recent",
  "privatemeet",
]);

// Commands that take free-form arguments, so the message doesn't have to be
// exactly the command word. `giverole @person Role Name` is the one whose
// arguments stay raw text for its handler to pull apart.
//
// The meeting words take the topic form below instead: `meet`/`cd`,
// `meet2`…`meetN` and `rand` may be followed by `[quiet] [topic…]`, parsed
// into topic/ping options rather than a raw args string.
//
// Everything else stays exact-match on purpose: a command word inside a
// sentence never fires, which is what keeps ordinary conversation safe.
const TAKES_ARGUMENTS = new Set(["giverole"]);

/** The commands that accept a `[quiet] [topic…]` tail. */
function takesTopic(name) {
  return name === "meet" || name === "rand" || PRELOADED.test(name);
}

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

  // An optional prefix run (`!`, `~`, or a mix — `!meet`, `~meet`,
  // `!!meet`) is accepted as a familiar nudge, but never required.
  const text = content.trim().replace(/^[!~]+/, "").trim();
  if (!text || text.startsWith("/")) return null; // "/" is the slash-command path

  // The command word is the first one, with any trailing punctuation
  // (`meet!`, `rand.`) trimmed; the rest are its arguments.
  const [rawWord, ...rest] = text.split(/\s+/);
  const word = rawWord.replace(/[!.,]+$/, "");
  const name = ALIASES[word.toLowerCase()] ?? word.toLowerCase();
  if (!KNOWN.has(name) && !PRELOADED.test(name)) return null;
  if (!isEnabled(name)) return null;

  // Everything except the argument-taking commands has to be the whole
  // message, so a command word inside a sentence never fires. The meeting
  // words are the exception: their tail is a topic, parsed below.
  if (!TAKES_ARGUMENTS.has(name) && !takesTopic(name) && name !== "privatemeet" && rest.length) return null;

  // A command that needs arguments can't do anything without them, so it
  // doesn't fire on its own either.
  if (TAKES_ARGUMENTS.has(name) && !rest.length) return null;

  // The args key is only there when there are arguments, so the shape of
  // every other command is exactly what it always was.
  const options = { name };
  if (TAKES_ARGUMENTS.has(name)) {
    options.args = rest.join(" ").trim();
  } else if (name === "privatemeet" && rest.length) {
    // Mentions are routing, not topic: the handler reads them off the raw
    // message. Whatever words remain become the private topic, with any
    // leading quiet/squad words dropped (a DM post pings nobody anyway).
    let words = rest.filter((w) => !/^<@[!&]?\d+>$/.test(w));
    while (words.length && ["quiet", "squad"].includes(words[0].toLowerCase())) {
      words = words.slice(1);
    }
    const topic = sanitizeTopic(words.join(" "));
    if (topic) options.topic = topic;
  } else if (takesTopic(name) && rest.length) {
    // A leading `quiet` word keeps the post from pinging @everyone, when
    // quiet mode is switched on; with it off the word is just topic text.
    // Whatever remains is the topic, sanitized the same way the posted
    // header is, so mentions typed here can never ping anyone extra.
    let words = rest;
    if (words[0].toLowerCase() === "quiet" && featureEnabled("quietMode")) {
      options.ping = false;
      options.ping_mode = "quiet";
      words = words.slice(1);
    } else if (words[0].toLowerCase() === "squad") {
      // `meet squad movie night`: ping only the Call Squad role. The word
      // is consumed like `quiet`, never part of the topic it introduces.
      options.ping_mode = "squad";
      words = words.slice(1);
    }
    const topic = sanitizeTopic(words.join(" "));
    if (topic) options.topic = topic;
  }
  return { name, options };
}
