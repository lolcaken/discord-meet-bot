import { OAuth2Client } from "google-auth-library";
import { createGoogleApi } from "./googleApi.js";

const {
  GOOGLE_CLIENT_ID,
  GOOGLE_CLIENT_SECRET,
  GOOGLE_REFRESH_TOKEN,
} = process.env;

if (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET || !GOOGLE_REFRESH_TOKEN) {
  throw new Error(
    "Missing Google credentials. Run `npm run auth` first and copy the " +
      "printed GOOGLE_REFRESH_TOKEN into your .env file."
  );
}

const oAuth2Client = new OAuth2Client(GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET);
oAuth2Client.setCredentials({ refresh_token: GOOGLE_REFRESH_TOKEN });

// Every request goes through here, so every one of them retries a rate limit
// and gives up on a hung socket. Reading a space used to do its own fetch
// without either, and one 429 was enough to make the bot think a busy call
// was empty.
const api = createGoogleApi({
  getAccessToken: async () => (await oAuth2Client.getAccessToken()).token,
});

const BASE = "https://meet.googleapis.com/v2";

/**
 * Pre-fetches and caches an access token at boot, so the *first* /meet
 * after a bot restart doesn't pay the token-refresh round trip on top of
 * the actual meeting-creation call. Safe to call at startup; failures are
 * non-fatal since createOpenMeetSpace will just retry the refresh itself.
 */
export async function warmUpAuth() {
  try {
    await oAuth2Client.getAccessToken();
  } catch (err) {
    console.error("Token warmup failed (will retry on first /meet):", err);
  }
}

/**
 * Reads a meeting space. `name` accepts the resource name from creation
 * (`spaces/{spaceId}`) or a meeting-code alias (`spaces/abc-mnop-xyz`).
 * When someone has joined the call, the returned space has an
 * `activeConference` object populated. Same scope the bot already has
 * (`meetings.space.created`), so no re-auth is needed — usable only on
 * spaces created by this app.
 */
export async function getSpace(name) {
  return api.call(`${BASE}/${name}`, {}, "read space");
}

/**
 * Creates a new Google Meet space with "Open" access, meaning anyone with
 * the link can join immediately - no knocking / host approval required.
 * Uses the Google Meet REST API (meet.googleapis.com/v2/spaces).
 */
export async function createOpenMeetSpace() {
  // Creation is not freely retryable: a hung POST may already have created
  // the space, and every attempt counts against the per-minute create
  // quota. Two attempts with an 8s ceiling (was 3×20s ≈ a minute of hang
  // when Google stalls) instead of three at 20s.
  return api.call(
    `${BASE}/spaces`,
    {
      method: "POST",
      body: JSON.stringify({
        config: {
          accessType: "OPEN", // <-- anyone with the link joins, no approval
          entryPointAccess: "ALL",
        },
      }),
    },
    "create space",
    { attempts: 2, timeoutMs: 8_000 }
  );
}

/**
 * Reads a conference record - one call, past or present.
 *
 * A conference record outlives the call: it has `startTime`, and `endTime`
 * once the call is over (null while it is still running). That is what tells
 * the bot a call has finished, which is how it knows to post the report.
 */
export async function getConferenceRecord(name) {
  return api.call(`${BASE}/${name}`, {}, "read conference");
}

/**
 * Every call on this account, newest first.
 *
 * This is the Meet API's own record of what happened, and it does not depend
 * on the bot remembering anything - so it still works after the bot restarts,
 * or after its data folder is wiped and re-uploaded.
 *
 * The `space` on each record is the space's resource name, which is what
 * `getSpace` wants.
 */
export async function listConferenceRecords({ pageSize = 25 } = {}) {
  const response = await api.call(
    `${BASE}/conferenceRecords?pageSize=${pageSize}`,
    {},
    "list conferences"
  );
  return response?.conferenceRecords ?? [];
}

/**
 * Participants of one conference. `activeOnly` keeps just the people still in
 * the call — the API treats a null `latest_end_time` as "hasn't left", which
 * is the only genuinely live presence signal it exposes.
 *
 * With `activeOnly` false it returns everyone who was in the call, each with
 * when they first joined and when they left for the last time. That is the
 * attendance list the end-of-call report is built from.
 */
export async function listParticipants(conferenceName, { activeOnly = false, pageSize = 250 } = {}) {
  const query = new URLSearchParams({ pageSize: String(pageSize) });
  if (activeOnly) query.set("filter", "latest_end_time IS NULL");
  return api.call(
    `${BASE}/${conferenceName}/participants?${query}`,
    {},
    "list participants"
  );
}

/**
 * Ends the live conference in a space, dropping everyone currently in the
 * call. Throws when there's no active conference — Google answers
 * FAILED_PRECONDITION ("There is no active conference for the given space"),
 * not a 404.
 */
export async function endActiveConference(name) {
  return api.call(
    `${BASE}/${name}:endActiveConference`,
    { method: "POST", body: "{}" },
    "end conference"
  );
}
