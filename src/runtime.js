/**
 * The one Discord client, shared.
 *
 * The client is built in index.js because that is where it logs in. Everything
 * else that needs it - the scheduler posting to a channel, the owner commands
 * reading the guild cache - asks for it here, rather than importing index.js
 * and creating a cycle.
 */

let client = null;

/** Called once, at startup, with the live client. */
export function setClient(next) {
  client = next;
}

/** The live client, or null before startup finishes. */
export function getClient() {
  return client;
}
