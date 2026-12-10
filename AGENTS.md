# AGENTS.md — working on discord-meet-bot

A Discord bot (`discord.js` v14, ESM, Node ≥18, no build step) that mints
open-access Google Meet spaces and posts them with a live participant
counter. One process, per-guild JSON state on disk, optional Discord
webhook logging.

## Repo conventions

- **ESM everywhere** (`"type": "module"`), LF line endings enforced by
  `.gitattributes` (`*.sh`, `*.js`, `*.mjs`, `*.json` are `eol=lf`). A CRLF
  `start.sh` breaks on Linux — it self-heals, and `build-zip.py` normalizes.
- **Feature gating lives in `config.json`**, loaded forgivingly by
  `src/config.js` (missing/broken/wrong-type → defaults + warning). Add new
  commands under `commands:`, new capabilities under `features:`, knobs
  under `limits:` (env vars still win over file via `limit()`). Config is
  cached at boot — edits need a restart. Secrets never go in `config.json`;
  they stay in `.env` (gitignored). `npm run config` prints the effective
  switches.
- **Never commit** `.env`, `data/`, `logs/`, `tests/*.txt`, `node_modules/`.
  `.gitignore` covers these; check `git status` before committing anyway.
- One handler module per command in `src/commands/`, dispatch in
  `src/routes.js` (pure, typed path matched before slash), parsing in
  `src/textCommands.js`. Slash registration in `src/deploy-commands.js`
  (filtered by `commandEnabled`, fingerprint-skipped when unchanged).

## Commands

```bash
npm test          # node tests/run-all.mjs — every suite in tests/, run from repo root
npm run config    # effective config.json switches/limits
npm run deploy    # register slash commands with Discord (guild + global)
npm start         # node index.js (root entry loads .env beside itself)
npm run auth      # one-time Google OAuth (local machine with browser)
bash start.sh     # host startup: npm install → deploy (non-fatal) → exec node
```

Tests are standalone `.mjs` suites (no framework): each prints PASS/FAIL
lines, writes a `tests/*-test.txt` transcript, and sets `process.exitCode`.
`run-all.mjs` spawns each from the repo root; `auth-test`/`endtest` need a
real Google refresh token in the process env and skip otherwise (2 skips is
normal). Inject fakes (inspect/mint/sendDM seams) instead of touching real
APIs; see `tests/watcher-test.mjs`, `tests/private-meet-test.mjs` for the
pattern. Suites that need isolation set `DATA_DIR` to a temp dir **before**
dynamic-importing src modules.

## Architecture map

- Entry: `index.js` loads `.env` from its own folder → `src/index.js`
  (login, boot seeding, sweeps, dispatch via `routes.js` + `context.js`
  gating: main-guild-only `/end`+`/servers`, guild-only set, owner gate).
- Meet: `src/googleMeet.js` (OAuth refresh client, throws at import without
  creds) over `src/googleApi.js` (timeout + `src/retry.js` transient-only
  retries). `src/meetingPool.js` pre-mints OPEN spaces.
- Live presence: `src/liveMeetings.js` (`countInside` → kind/count/names),
  `src/liveCalls.js` (concurrent newest-first scan), one watcher per space
  in `src/watchParticipants.js` (reposts attach; stops on 403/404 or 3
  straight failures; never re-edits a message marked `Call ended (…)`).
- State: `src/dataPaths.js` — snowflake-validated per-guild folders,
  per-file locked `updateJson` read-modify-write, unique temp names,
  corrupt JSON quarantined to `*.corrupt-<ts>`. Stores on top:
  `guildRooms`, `spaceRegistry`, `scheduleStore`, `callStore`, `roomNames`,
  `scopeInfo`/`scopeReports`/`inventory`.
- Scheduling: `src/scheduler.js` (timer clamp + re-arm, 60s recheck sweep,
  per-entry isolation). Recaps: `src/callSweeper.js` (60s sweep over
  `calls.json`; private server calls never recap publicly).
- Logging: `src/logger.js` → JSONL `logs/activity.log` (rotates) +
  `errorlog.json` (cap 200); `src/webhookQueue.js` drains per-URL lanes
  (a dead activity webhook never silences the error webhook).
- Private meets: `src/commands/privatemeet.js` — DMs only, recorded
  `private: true`; `serverCodesFor` excludes private codes unless
  `includePrivate`, `who` filters them account-wide, `globallast`
  (`globalMeetings.js`) includes DM scopes and tags `(private)`.

## Gotchas

- Typed commands need Discord's **Message Content** privileged intent.
- Standing-room codes must be minted by this project's own Google project
  or reads answer 403 forever. `rooms.json` is live-editable (read per
  command); seeding never overwrites existing slots.
- Slash changes need `npm run deploy` (or a `start.sh` restart) to appear
  in Discord; the fingerprint skip means unchanged lists cost no API call.
- `MAIN_GUILD_ID` unset ⇒ `/end` and `/servers` refuse everywhere and
  legacy migration/seeding are skipped.
- Owner ID is a constant in `src/owner.js`; main-guild seed codes live in
  `src/preloadedMeets.js`. Both are deployment-specific by design.
- Cooldowns are per-channel gates in `src/cooldowns.js` (`new`, `preloaded`,
  `last`, `who`, `rooms`) — new Google-touching commands need their own.
- Before pushing: `npm test` green (minus the 2 live-token skips),
  `npm run config` sane, `git status` shows no `.env`/`data`/`logs`/`*.txt`.
