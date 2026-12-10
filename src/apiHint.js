/** Google API errors are JSON blobs; show the part a human can act on. */
export function apiHint(err) {
  const message = err?.message ?? String(err ?? "");
  if (/time(?:d\s?)?out|aborted|ETIMEDOUT/i.test(message)) return "Google Meet API didn't respond in time — try again in a moment.";
  if (/no active conference/i.test(message)) return "Nobody is in that call right now — nothing to end.";
  if (/\(403\)/.test(message)) return "Google refused the request — the OAuth token may lack this scope.";
  if (/\(404\)/.test(message)) return "Google couldn't find that meeting space.";
  if (/\(429\)/.test(message)) return "Rate limited by Google (meetings created per minute). Try again in a moment.";
  if (/\(401\)|unauthorized|invalid_grant/i.test(message)) return "The Google OAuth token expired — re-run `npm run auth`.";
  return "Check the bot's logs for details.";
}
