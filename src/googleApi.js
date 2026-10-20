import { withRetry } from "./retry.js";

/**
 * The Google transport: one request, with a retry and a timeout.
 *
 * This used to live inside googleMeet.js as a private helper, with one
 * exception: reading a space (`spaces.get`) did its own fetch, without either.
 * A single 429 on that one call emptied the whole scan - and the bot then
 * said "nobody's in a call" rather than admitting it couldn't check.
 *
 * The transport is a factory so it can be driven with a fake Google in the
 * tests, rather than needing real credentials and a live rate limiter.
 */

const REQUEST_TIMEOUT_MS = 20_000;

/**
 * @param getAccessToken returns a bearer token for the request
 * @param fetchImpl the fetch to use
 * @param timeoutMs how long a request may hang before it is abandoned
 */
export function createGoogleApi({
  getAccessToken,
  fetchImpl = fetch,
  timeoutMs = REQUEST_TIMEOUT_MS,
} = {}) {
  /**
   * One request, retried when the failure is worth repeating.
   *
   * @param url the full endpoint
   * @param init method, body and headers
   * @param label what this request is for, in the retry log
   */
  async function call(url, init = {}, label = "Google") {
    return withRetry(
      label,
      async () => {
        const accessToken = await getAccessToken();

        const response = await fetchImpl(url, {
          ...init,
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
            ...init.headers,
          },
          signal: init.signal ?? AbortSignal.timeout(timeoutMs),
        });

        if (!response.ok) {
          const body = await response.text();
          const err = new Error(`Google Meet API error (${response.status}): ${body}`);
          err.status = response.status;
          throw err;
        }

        if (response.status === 204) return null;
        const text = await response.text();
        return text ? JSON.parse(text) : null;
      },
      { attempts: 3 }
    );
  }

  return { call };
}
