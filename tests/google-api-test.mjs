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
import { writeFileSync } from "node:fs";
import { createGoogleApi } from "../src/googleApi.js";

const out = [];
const say = (s) => { out.push(s); writeFileSync(new URL("google-api-test.txt", import.meta.url), out.join("\n") + "\n", "utf8"); };

let fail = 0;
const check = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) fail++;
  const detail = ok ? "" : ` want ${JSON.stringify(want)}`;
  say(`  ${ok ? "PASS" : "FAIL"}  ${label.padEnd(52)} got ${JSON.stringify(got)}${detail}`);
};

/** A fetch that answers with whatever the test tells it to. */
const fakeFetch = (answers) => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, init });
    const answer = answers[seen.length - 1] ?? answers[answers.length - 1];
    return {
      ok: answer.status >= 200 && answer.status < 300,
      status: answer.status,
      text: async () => answer.body ?? "",
    };
  };
  return { fetchImpl, seen };
};

const token = async () => "fake-token";

say("=== a rate limit is retried ===");
{
  const { fetchImpl, seen } = fakeFetch([
    { status: 429, body: "slow down" },
    { status: 200, body: JSON.stringify({ ok: true }) },
  ]);
  const api = createGoogleApi({ getAccessToken: token, fetchImpl });
  const result = await api.call("https://example.test/thing", {}, "read space");

  check("it eventually succeeded", result, { ok: true });
  check("it tried twice", seen.length, 2);
  check("both tries hit the same url", seen[0].url, seen[1].url);
}

say("\n=== a refusal is not retried ===");
{
  const { fetchImpl, seen } = fakeFetch([{ status: 403, body: "nope" }]);
  const api = createGoogleApi({ getAccessToken: token, fetchImpl });

  let error = null;
  try {
    await api.call("https://example.test/thing", {}, "read space");
  } catch (err) {
    error = err;
  }
  check("it failed", error !== null, true);
  check("it tried only once", seen.length, 1);
  check("the status is on the error", error?.status, 403);
  check("the message says what happened", /403/.test(error?.message ?? ""), true);
}

say("\n=== a server error is retried ===");
{
  const { fetchImpl, seen } = fakeFetch([
    { status: 500, body: "oops" },
    { status: 200, body: JSON.stringify({ fine: true }) },
  ]);
  const api = createGoogleApi({ getAccessToken: token, fetchImpl });
  const result = await api.call("https://example.test/thing", {}, "read space");
  check("it recovered", result, { fine: true });
  check("it tried twice", seen.length, 2);
}

say("\n=== every request carries a token and a timeout ===");
{
  const { fetchImpl, seen } = fakeFetch([{ status: 200, body: "{}" }]);
  const api = createGoogleApi({ getAccessToken: token, fetchImpl });
  await api.call("https://example.test/thing", {}, "read space");

  check("it sends the bearer token", seen[0].init.headers.Authorization, "Bearer fake-token");
  check("it sets a timeout signal", seen[0].init.signal instanceof AbortSignal, true);
}

say("\n=== a body is sent when there is one ===");
{
  const { fetchImpl, seen } = fakeFetch([{ status: 200, body: "{}" }]);
  const api = createGoogleApi({ getAccessToken: token, fetchImpl });
  await api.call("https://example.test/thing", { method: "POST", body: '{"a":1}' }, "create space");
  check("the method is passed through", seen[0].init.method, "POST");
  check("the body is passed through", seen[0].init.body, '{"a":1}');
}

say("\n=== an empty answer is null, not a parse error ===");
{
  const { fetchImpl } = fakeFetch([{ status: 204, body: "" }]);
  const api = createGoogleApi({ getAccessToken: token, fetchImpl });
  check("a 204 is null", await api.call("https://example.test/thing", {}, "read space"), null);
}

say("\n=== per-call attempts bound the retry budget (space creation) ===");
{
  // Creating a space passes { attempts: 2 }: a third answer must never be
  // reached, so a hung/slow Google cannot stall creation for a minute.
  const { fetchImpl, seen } = fakeFetch([
    { status: 500, body: "oops" },
    { status: 500, body: "oops again" },
    { status: 200, body: JSON.stringify({ late: true }) },
  ]);
  const api = createGoogleApi({ getAccessToken: token, fetchImpl });
  let error = null;
  try {
    await api.call("https://example.test/thing", { method: "POST" }, "create space", { attempts: 2, timeoutMs: 12_000 });
  } catch (err) {
    error = err;
  }
  check("it gave up within the smaller budget", error !== null, true);
  check("exactly two tries were made", seen.length, 2);
  check("the custom timeout signal was still set", seen[0].init.signal instanceof AbortSignal, true);
}

say(`\n${fail === 0 ? "ALL PASSED" : fail + " FAILED"}`);
process.exitCode = fail ? 1 : 0;
