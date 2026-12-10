/**
 * Which handler runs for a command.
 *
 * This is the whole dispatch, in one table. It was a 435-line if-chain inside
 * one function, where the typed path and the slash path were interleaved and
 * the order mattered in ways that were easy to get wrong - a typed `meet`
 * carries the same command name as /meet, so if the slash branch were checked
 * first it would swallow it and hand out a random link.
 *
 * Kept as a pure function of the command name so it can be tested without a
 * Discord client, which is the only way to be sure the order is still right.
 */

/** The owner's commands, which are refused for anyone else. */
export const OWNER_COMMANDS = ["roster", "globalroster", "globallast"];

/**
 * A typed standing room: `meet`, `cd`, `meet2`...`meet9`.
 *
 * The slot is the number after `meet`, and "1" for plain `meet`.
 */
const ROOM = /^meet(?:([2-9]|[1-9][0-9]+))?$/;

/**
 * The route for a command.
 *
 * @param {string} name the command name, lower-case
 * @param {boolean} isText true when it came from a typed message
 * @returns {{ handler: string, slot?: string } | null} the handler to run, or
 *   null when nothing claims the command
 */
export function routeFor(name, isText) {
  if (!name) return null;

  // Typed commands are matched first, and deliberately so. A typed `meet`
  // carries the same command name as the slash /meet, so if the slash branch
  // were checked first it would swallow it and hand out a random pooled
  // link — exactly the behaviour typed `meet` must never have. Handling the
  // text path up front also keeps `meet2`-`meet9` from falling through.
  if (isText) {
    // `last` re-posts whichever meeting currently has people in it, for the
    // "I missed the link" case.
    if (name === "last") return { handler: "last" };

    // The owner's own commands.
    if (OWNER_COMMANDS.includes(name)) return { handler: "owner" };

    // `servers` lists every server the bot is in; main guild only.
    if (name === "servers") return { handler: "servers" };

    // Typed `giverole @person Role Name`. The mention and the role name both
    // come from the message itself, so this is the one command whose
    // arguments don't fit the slash-command option shape.
    if (name === "giverole") return { handler: "giveRole" };

    // `who` answers "who is in the call right now", in the channel.
    if (name === "who") return { handler: "who" };

    // Friend-group commands, typed forms.
    if (name === "rooms") return { handler: "rooms" };
    if (name === "pingme") return { handler: "pingme" };
    if (name === "leaderboard") return { handler: "leaderboard" };
    if (name === "recent") return { handler: "recent" };
    if (name === "privatemeet") return { handler: "privateMeet" };

    // Matched on the word, not merely "is it text": a typed `rand` is also a
    // text command, and it must fall through to its own random branch.
    const room = ROOM.exec(name);
    if (room) return { handler: "room", slot: room[1] ?? "1" };
  }

  if (name === "meet") return { handler: "meet" };
  if (name === "rand") return { handler: "rand" };
  if (name === "servers") return { handler: "servers" };
  if (OWNER_COMMANDS.includes(name)) return { handler: "owner" };
  if (name === "giverole") return { handler: "giveRole" };
  if (name === "who") return { handler: "who" };
  if (name === "schedule") return { handler: "schedule" };
  if (name === "end") return { handler: "end" };
  if (name === "roomname") return { handler: "roomname" };
  if (name === "rooms") return { handler: "rooms" };
  if (name === "pingme") return { handler: "pingme" };
  if (name === "leaderboard") return { handler: "leaderboard" };
  if (name === "recent") return { handler: "recent" };
  if (name === "privatemeet") return { handler: "privateMeet" };

  return null;
}
