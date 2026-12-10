# Changelog

What changed, and why. Newest first.

---

## Unreleased — friend groups, private meets, and a faster scan

### New

**`/privatemeet` (and typed `privatemeet`) — a link only chosen people ever see.**
In a server the link is DM'd to the author plus whoever was picked (slash
options, typed mentions, or an ephemeral user picker with a "Just me"
button); the channel only ever gets a short, link-free acknowledgement.
Closed DMs are reported by name. In a DM it just posts there. Private calls
are recorded and logged like any other, but `last`/`who` never match them,
server-channel recaps stay out of the channel, and the owner's
`globallast` still lists them live, tagged `(private)` — DM ones included.

**Named standing rooms.** `/roomname slot:2 name:gaming` gives a room a
friendly alias (Manage Channels/Guild or the owner); `/rooms` lists the
server's rooms with aliases and live headcounts, and typing `meet gaming`
(or `qmeet gaming`) posts that room.

**Call Squad.** `pingme` toggles membership of an opt-in "Call Squad" role,
and squad ping mode (`meet squad …`, or `ping_mode: squad` on `/meet` and
`/rand`) pings only that role instead of `@everyone`.

**Call history.** `/leaderboard` (typed `leaderboard`/`lb`) ranks the
server by time in calls, optionally just this week; `/recent` lists the
latest ended calls with durations, names and relative timestamps. When the
end-of-call report posts, the original message's live count line is
rewritten to `Call ended (<duration>)`.

### Faster and steadier

- `last`/`who` skip already-ended records and inspect the rest concurrently
  (bounded), still returning the newest live call; `globallast` scans guilds
  concurrently and no longer risks Discord's 3-second deadline.
- JSON stores are serialized per file with unique temp names, and corrupt
  files are quarantined to `*.corrupt-<timestamp>` instead of being silently
  wiped. One watcher polls each space: reposts attach instead of duplicating,
  and one transient Google error no longer freezes the counter.
- Log and error webhooks drain on independent lanes, so a dead activity
  webhook can't silence error alerts. Schedules re-arm safely past the
  `setTimeout` ceiling and one bad entry can't block the rest.
- `/giverole` no longer crashes on the bot-member getter, and creating an
  Administrator role is owner/administrator-only. `/end code:` only accepts
  codes belonging to the current server. `liveNames` and
  `participantNames` are one switch now (the old key still works).
- `scripts/mint-codes.mjs` import path fixed.
- `/privatemeet`'s picker flow rebuilt (acknowledge first, mint after,
  never strand the summary), empty/bot-only picks mint nothing, and Meet
  API calls carry tight timeouts (10s requests; creation 2×12s) so a hung
  Google call can't stall commands or pile up watcher polls. Typed
  commands accept `!`/`~` prefix runs and trailing punctuation
  (`!!meet movie`, `privatemeet!`).

---

## Unreleased — the named-people update

The big one. The bot now knows **who** is in your call, not just how many.

### New

**The live counter names the people.**

```
👤 3 · Alice, Bob, Charlie
👤 5 · Alice, Bob, Charlie, Anon, Anon
👤 8 · Alice, Bob, Charlie, Dan, Eve +3 more
```

The bot was already fetching the whole participant list every fifteen seconds
and throwing it away, keeping only the number. Now it uses it. Nobody joined
without signing in to Google has no name to show, so they're **Anon**. More than
five people and the rest become `+3 more` — but the count is always the real one.

Turn it off with `features.liveNames` if you'd rather have just the number.

**`who` — typed or slashed.** Answers who's in the call right now, in the channel,
instead of making you go and look at the meeting message. `/who` or just `who`.

**The end-of-call report.** When everyone has left, the bot replies to the
original message with who was actually there:

```
call ended, people who was in `abc-defg-hij`
```

The embed below it lists everyone, with when they joined, when they left, and how
long they were there. The times are Discord's own timestamps, so **each person
sees them in their own timezone**.

Two numbers, and they aren't the same: the **call's** length, and how long
**each person** was in it. Someone who joins twenty minutes late was not there
for the whole call, and the report says so.

It waits about five minutes after the last person leaves, so someone stepping out
for a coffee doesn't count as the end of the call.

Turn it off with `features.callRecap`.

**`globallast` names people too.** The owner's view of every live meeting across
every server now reads `Bounty Hunters - 3 (Alice, Bob, Charlie)` instead of a
bare count.

### Fixed

**`last` stays inside its own server.** It used to post whichever call on the
account had people in it, even when that call belonged to a different server,
with an `a call is live in another server` prefix. It now only accepts a call
whose meeting code belongs to the server it was typed in — a standing room or a
link handed out there. The cross-server view stays with the owner-only
`globallast`.

**`last` and `who` found the call again.** This was the big one.

They looked for the meeting in the bot's own list of the links it had handed out.
That list is a cache of the bot's own behaviour, not a fact about the world: it is
per-server, it lives on disk, and a redeploy that wipes the data folder erases it
while the call is still live.

So the bot said **"No people active rn lol"** and **"nobody's in a call rn"** while
**six people were sitting in a live call** — the same call it had posted. The live
counter on the message still worked, because it polls the space directly and never
consults that list, which is exactly how the bug showed up.

The answer now comes from the **Meet API's own record of the account's calls**,
which depends on nothing the bot has to remember. A call belonging to another
server is still reported, labelled as such, rather than being hidden.

**Reading a space retries instead of giving up on a 429.** Every Google call went
through one helper with a retry and a timeout — except `spaces.get`, which did its
own fetch with neither. A single 429 on that one call emptied the whole scan.

**The bot no longer claims nobody is there when it couldn't check.** If every space
came back unreadable, `last` and `who` said the room was empty. Now they say they
couldn't read the meetings, which is a thing you can act on.

**The standing rooms are in the lookup.** They weren't: only the links the bot had
handed out were. The standing rooms are where people actually meet.

**`/roster` works again.** It was throwing `ReferenceError: client is not defined`
and answering "something went wrong". The per-server roster was dead; the global
one still worked. One line, fixed.

**The `last` scan is bounded.** `last` used to walk *every* meeting the bot had
handed out — up to 50 — and each check is two Google calls. That's up to **100
sequential API calls per invocation**, and any member of any server could set it
off. It now checks the first 8, which is where the live one almost always is.

**`last` has its own cooldown.** It shared `meet`'s, so typing `meet` and then
`last` told you to wait — exactly backwards, since `last` is what you type when
you've lost the link.

**The live counter stops when the call empties.** It used to poll every fifteen
seconds for the full two hours, every time, even after everyone left — 480 Google
calls per posted meeting, and ten meetings a day is 4,800. It now stops after a
few empty polls.

**Background sweeps report their own failures.** A `setInterval` whose promise
rejected was caught by the global handler, so the bot stayed up — but that sweep
stopped running, and nothing said so. The schedule scan could quietly stop firing
and you'd never know. Every sweep now names itself when it fails.

**The error log stopped losing entries.** Every error was written to the same
temporary file and renamed into place, so two errors logged at the same moment
raced and one of them was lost. Each write gets its own temp file now.

**`npm run auth` writes the token itself.** It used to print the refresh token
and trust you to paste it into `.env`. That step is easy to get wrong — paste it
into the wrong file, add a second line instead of replacing the first, forget to
save — and when it goes wrong the only symptom is `invalid_grant`, which looks
like a server problem rather than a copy-paste one. It now finds `.env` from its
own location, replaces the line, and says where it wrote. The token isn't printed
at all.

### Changed

**`src/index.js` went from 1386 lines to 493.** Every command is now its own
module under `src/commands/`, and the routing that decides which one runs is a
single pure function in `src/routes.js`.

That's not tidiness for its own sake. The old dispatcher was a 435-line if-chain
where the typed path and the slash path were interleaved, and the order mattered
in ways that were easy to get wrong — a typed `meet` carries the same command
name as `/meet`, so if the slash branch were checked first it would swallow it
and hand out a random link. That's a real bug the old code once had. The order is
now a **test** rather than a comment.

### Numbers

| | Before | Now |
| --- | --- | --- |
| `src/index.js` | 1386 lines | 493 lines |
| Source modules | 21 | 51 |
| Test suites | 27 | 45 |
| Commands | 9 | 10 |
| Upload package | 78 KB | 100 KB |

**42 tests pass, 0 fail** (2 skipped — they need a live Google token).

### Verified against the live API, not just the docs

Every endpoint the new features use was checked against the real Meet API with
the real token, and the scope the bot already had — no new Google permissions, no
re-consent.

A real call from the test group came back as `👤 1 · Saeed`, and the report
rendered `**Saeed** · 13:26 → 13:28 · 2m 23s` with a `call ran 4m 55s` footer.

That live data taught us something worth having: the call ran 4m 55s but Saeed
was only in it 2m 23s. **Call length ≠ time in**, so the report shows both.

The `last` and `who` fix was verified the same way — against a call that was
actually live at the time, with six people in it:

```
a call is live in another server:
👤 6 · Hadi, Frostz, Yousif, Yousif, ً +1 more
https://meet.google.com/ckk-tgiq-kju
```

### Known limits

- **The names are Google names.** The Meet API has no email and no Discord name,
  so what shows is the name on someone's Google account — first name only in the
  counter, full name in the embed. There's no way to show a Discord name instead.
- **A call the bot never saw start can't be reported.** The report comes from a
  sweep reading the calls off disk, which is why it survives a restart mid-call —
  but the bot has to have been running when the call began.
- **`last` only recognises a call it has a code for.** The meeting codes in the
  server's `rooms.json` and `spaces.json` are what mark a call as belonging
  there, so a wiped data folder means a call posted before the wipe is no longer
  recognised.
- **Transcripts and Gemini smart-notes aren't in.** They need a Google Workspace
  account and a restricted Drive scope.

---

## Earlier

- **`/giverole` hands a role to someone in the server.** Creates the role if it
  doesn't exist yet, and can make it an Administrator. Guild-only, and it needs
  **Manage Roles** — the bot's own role (`hadi`) has to be given that permission
  and dragged above the roles you want to hand out.
- **The repo got organised, and `config.json` appeared.** Commands and features
  can be switched off without touching code. Secrets stayed in `.env`.
- **The slash commands were never actually being registered.** They existed in
  the source and nowhere else.
- **The startup script survives Windows line endings.** A `.sh` file with CRLF
  endings is broken on Linux: bash reads `set -u\r` as an invalid option and dies
  on line one, with the error pointing at the wrong thing entirely.
- **The startup script's paths can be overridden.**
- **The webhook log stopped dropping lines.** Posts are paced just under
  Discord's ceiling, and a rate-limited one pauses the queue for exactly as long
  as Discord asks and then resumes.
- **An unknown command answers instead of failing.** Falling off the end with no
  reply is what makes Discord report "This interaction failed" after its
  three-second deadline.
