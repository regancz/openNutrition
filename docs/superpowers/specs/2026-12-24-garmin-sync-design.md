# Garmin sync (account login through Garmin's own page)

Date: 2026-12-24. Status: complete, awaiting approval.

## Intent

When a person links their Garmin account, openNutrition treats Garmin as the source of truth for the
dimensions both sides cover (body weight, training) and shows the Garmin-only dimensions (sleep, HRV,
Body Battery, stress, resting heart rate, VO2 max, training status) next to the diary. Linking is an
account sign-in on Garmin's own page; the server never sees the password. Sync and refresh run the
same way the openGym link does, plus a background tick.

Why: a person who wears a Garmin already has weight and training there. Today openNutrition gets
weight and workouts only from openGym or by hand, and shows nothing about recovery. Garmin is the
better source for both, so once it is linked it wins.

## Goals

1. **Settings → Garmin** section: region (international / China), a three-step sign-in that ends with
   the person pasting the URL Garmin's page ends on, a live check, status (last sync, last error,
   session state), "refresh now", disconnect (optionally deleting imported rows).
2. **Session in the app**: the pasted one-time service ticket is exchanged on the server for a Garmin
   DI token pair (access + refresh), stored encrypted, refreshed automatically.
3. **Sync**: weight and body composition into `body_weights` / `garmin_days`, activities into a new
   table, daily wellness into a new per-day table.
4. **Garmin first**: while linked, weight and training are read from Garmin for display and for the
   check-in's training context; recovery metrics appear in a new Garmin card.
5. **Refresh**: the openGym skeleton (one sync per user, staleness, failure backoff, `lastSyncAt` /
   `lastError`) plus a background tick and a manual refresh.
6. **Credential hygiene**: no password ever reaches the server; the token pair is encrypted at rest,
   never returned to the client, wiped on disconnect; a rejected session asks for a new sign-in
   instead of retrying.
7. **Notice**: the section says this uses Garmin's consumer API for personal use, not a Garmin
   business integration.
8. **Tests**: token exchange and refresh against mocked responses, sync rules (ownership, prune,
   priority), migration journal consistency.

## Non-goals

- **No password login.** The server never receives a Garmin password, and there is no MFA step in
  our UI: both happen on Garmin's page.
- **No Personal API key.** Pasting a key was rejected; the official Personal API also lacks training
  status, body composition and readiness.
- **No local bridge process.** The ticket is pasted by hand. A loopback bridge that captures it
  automatically can be added later without touching the server contract.
- **China region.** The selector exists and explains why it is not supported yet. The same DI flow
  exists on the `.cn` hosts, so it is a second phase, not a redesign.
- **Writing to Garmin.** Reads only; no workout creation, no calendar writes.
- **TDEE, energy targets, macro targets.** Untouched. Garmin's calories are never added to a target:
  the adaptive expenditure already contains training, so adding them double counts.
- **Garmin's own food log** (`consumedKilocalories` in the daily summary, `/nutrition-service/food/logs`).
  Never imported: the diary stays the only intake source.
- **FIT files.** Not downloaded or stored.
- **The on-phone build (`local/`).** It has no AES in its crypto shim, no instrumentation tick and
  would need CORS to reach Garmin. The section is hidden there, like the openGym link is, and the
  new routes are added to the generator's skip list.
- **A hosted service for other people's accounts.** This is a personal, self-hosted integration.

## Anti-goals

- Storing a Garmin password, or logging in server-side with one.
- Silently overwriting a hand-entered weight.
- A second trend-weight algorithm, or any second intake source.
- Retrying a rejected session in a loop.
- Blocking a page while a sync runs.

## What was verified on 2026-12-24 (this machine, this account, international)

A stored DI token pair was used to call the consumer API directly with bearer auth and the native
app headers (`User-Agent: GCM-Android-5.23`, `X-Garmin-User-Agent: com.garmin.android.apps.connectmobile/5.23; …`,
`X-Garmin-Paired-App-Version: 10861`, `X-Garmin-Client-Platform: Android`, `X-App-Ver: 10861`,
`X-Lang: en`, `X-GCExperience: GC5`).

| Data | Endpoint | Result |
| --- | --- | --- |
| Weight, body composition | `/weight-service/weight/range/{from}/{to}` | 200; `dailyWeightSummaries[].latestWeight` has `weight` (grams), `bodyFat`, `muscleMass`, `boneMass`, `bodyWater`, `visceralFat`, `bmi`, `sourceType`, `calendarDate`, `timestampGMT` |
| Daily summary | `/usersummary-service/usersummary/daily/{displayName}?calendarDate=` | 200; `totalSteps`, `totalDistanceMeters`, `activeKilocalories`, `bmrKilocalories`, `totalKilocalories`, `restingHeartRate`, `floorsAscended`, `moderateIntensityMinutes`, `vigorousIntensityMinutes`, `intensityMinutesGoal`, `consumedKilocalories` (ignored) |
| Sleep | `/wellness-service/wellness/dailySleepData?date=` | 200; `dailySleepDTO`, `sleepLevels`, `restingHeartRate`, `avgOvernightHrv`, `hrvStatus`, `bodyBatteryChange`, SpO2 and respiration series |
| HRV | `/hrv-service/hrv/{date}` | 200; `hrvSummary`, `hrvReadings` |
| Stress, Body Battery | `/wellness-service/wellness/dailyStress/{date}` | 200; `avgStressLevel`, `maxStressLevel`, stress and body-battery series |
| Training status, load balance, VO2 max | `/metrics-service/metrics/trainingstatus/aggregated/{date}` | 200; `mostRecentVO2Max`, `mostRecentTrainingLoadBalance`, `mostRecentTrainingStatus` |
| Activities | `/activitylist-service/activities/search/activities?start=&limit=` | 200; `activityId`, `activityName`, `startTimeLocal`, `activityType`, `distance`, `duration`, `elapsedDuration`, `movingDuration`, `elevationGain`, `averageSpeed`, `isPR`, … |
| Exercise sets | `/activity-service/activity/{id}/exerciseSets` | 200; `{ activityId, exerciseSets }` (empty on this account: its last 100 activities are rides, runs and hikes) |
| Profile | `/userprofile-service/socialProfile` | 200; `displayName` (required by the daily summary path) |
| Training readiness | `/metrics-service/metrics/trainingreadiness/{date}` | 200 with an empty list on this account |
| Daily heart rate | `/wellness-service/wellness/dailyHeartRate/{date}` | 403 |
| Resting heart rate (stats) | `/userstats-service/wellness/daily/{date}` | 403 (use the daily summary or the sleep payload) |

Token pair on disk: `{ di_token, di_refresh_token, di_client_id }`, access token valid 24 hours,
client id `GARMIN_CONNECT_MOBILE_ANDROID_DI_2025Q2`.

## Constraints

**Garmin**

- Sign-in happens on `https://sso.garmin.com/sso/signin?id=gauth-widget&embedWidget=true&gauthHost=https://sso.garmin.com/sso&service=https://sso.garmin.com/sso/embed&source=https://sso.garmin.com/sso/embed&redirectAfterAccountLoginUrl=https://sso.garmin.com/sso/embed&redirectAfterAccountCreationUrl=https://sso.garmin.com/sso/embed`.
  After the person signs in (password, second factor and captcha all on Garmin's page) the address bar
  carries `?ticket=ST-…`. The ticket is single use and short lived.
- Exchange: `POST https://diauth.garmin.com/di-oauth2-service/oauth/token` with
  `grant_type=https://connectapi.garmin.com/di-oauth2-service/oauth/grant/service_ticket`, the ticket
  and the service URL, Basic auth `client_id:`; refresh with `grant_type=refresh_token`. Refresh
  tokens rotate, so the new pair must be written atomically. The exact request must be checked against
  `garminconnect` 0.3.22 (`client/session.py`) while implementing.
- Data calls need the bearer token plus the native app headers above; a bare request is refused.
- Garmin blocks sign-in from most cloud IPs. That does not affect this design (the browser signs in),
  but the token endpoint called from the server has not been tested from a datacenter IP. If it is
  refused, the fallback is to route the exchange through a small local helper.
- Rate limits are unpublished; requests must be serialised and 429 handled.
- China uses the same flow on `sso.garmin.cn`, `diauth.garmin.cn` and `connectapi.garmin.cn`.

**Repository**

- Next.js 16: read `node_modules/next/dist/docs/` before writing code (AGENTS.md). `node_modules` is
  not installed in this worktree, so `npm ci` is a precondition for implementation, tests and
  typecheck.
- Drizzle migrations must stay journal-consistent (`tests/unit/migrations-journal.test.ts`);
  `local/migrations.gen.ts` is regenerated by `scripts/local/gen.mjs`.
- `tests/unit/i18n.test.ts` requires every locale pack to define every English key, non-empty, same
  placeholders, no em dashes. New copy means nine files (`en`, `de`, `fr`, `it`, `es`, `pt`, `vi`,
  `zh`, `zh-Hant`).
- Settings search: new entries go into `SETTINGS_INDEX` (`src/app/(app)/settings/search.ts`).
- `body_weights` is unique per (user, date); the `source` column is plain text in SQL and an enum in
  Drizzle, so adding `'garmin'` needs no SQL change.
- `app_config` already holds server-wide values the app creates for itself (VAPID keys).
- `src/modules/checkin/service.ts` and `src/modules/analytics/service.ts` read weight by date and
  would take whichever row exists; the weight rule below keeps that unambiguous.

## Approaches

**A. Sign in on Garmin's page, paste the ticket (picked).** No password, no MFA step in our UI, no
local process, works from a remote server. One copy-paste.

**B. Loopback bridge that captures the ticket (later option).** Same server contract; the person runs
a small process and the paste disappears. Not built now.

**C. Server-side password login (rejected).** Needs the password on the server, an MFA step in our
UI, and a captcha fallback anyway; Garmin blocks it from cloud IPs.

**D. Official Personal API key (rejected).** Pasting a key, and no training status, body composition
or readiness.

**Storage shape.** Separate tables rather than one JSONB blob like openGym: daily wellness is read
per date by Today and the charts, and activities need per-activity rows.

## Data model

`garmin_links` (one per user)

| column | notes |
| --- | --- |
| `user_id` | primary key, cascade |
| `region` | `'intl'` or `'cn'`; `'cn'` can be stored but never connects yet |
| `session_cipher` | AES-256-GCM of `{ di_token, di_refresh_token, di_client_id }`, base64 |
| `token_expires_at` | timestamp from the access token's `exp` |
| `display_name` | Garmin `displayName`, needed by the daily summary path |
| `remote_name` | `fullName` from the profile, for display |
| `last_sync_at`, `last_error`, `imported` | same meaning as `opengym_links` |
| `needs_reauth` | true when a refresh was rejected; the section then asks for a new sign-in |
| `backfilled_at` | set after the first full backfill |

`garmin_days` (primary key user + date)

Columns: `weight_kg`, `body_fat`, `muscle_mass`, `bone_mass`, `body_water`, `visceral_fat`,
`rhr`, `steps`, `distance_m`, `active_kcal`, `bmr_kcal`, `intensity_minutes`, `vo2_max`.
JSONB: `sleep` (score, stages, duration), `hrv` (status, last night, baseline), `body_battery`
(charged, drained, min, max), `stress` (average, max), `training` (status, load balance).
`updated_at`.

`garmin_activities` (primary key user + activity id)

`date`, `type`, `name`, `minutes`, `distance_m`, `kcal`, `avg_hr`, `max_hr`, `sets`, `volume_kg`,
`lifts` (best estimated 1RM per recognised lift, same shape as `OpenGymWorkout.lifts`), `sets_raw`
(the exercise sets as returned), `updated_at`.

`body_weights.source` gains `'garmin'`.

## Authority and display rules (Garmin first)

**Weight.** One row per (user, date). Order of authority: hand-entered, then Garmin, then openGym.
A hand-entered row is never touched. Garmin inserts a row only for a date with no row at all, and
takes over an openGym row on a date it covers (the row's source becomes `'garmin'`, so openGym's sync
stops managing it). Garmin rows follow Garmin inside the synced window: changed values are updated,
weigh-ins removed there are removed here, and openGym's next sync re-inserts its own value for a date
that is free again. Outside the window nothing is touched. The expenditure estimate reads that single
row, so its maths does not change. Garmin's body composition (`body_fat`, `muscle_mass`) is stored and
shown next to the tape measurements, never mixed into them.

**Training.** While linked, every surface that reads training reads Garmin activities: Today's
training chip, the calendar, the "lifted" protein hint, the check-in's training context and the
coach view. openGym stays the fallback for a day Garmin has nothing for. Details:

- Every Garmin activity counts as training (a run is training), not only strength sessions. Only
  activities with exercise sets feed the lift trends.
- Lift identity is unified by `LIFTS` key (or the person's own exercise name), never by the source's
  own id, so one lift cannot split into two entries. While Garmin is linked, lift trends read Garmin
  only; openGym is used when Garmin has no strength activity in the window.
- Garmin sets go through the existing `e1rm()`; reps above 12 are not estimated, as today.
- The check-in keeps its rough MET-based session cost. Garmin's own `kcal` is shown as context in the
  Garmin card and never enters a target.
- Training-day targets: a past day is a training day when Garmin has an activity that day. Garmin has
  no plan, so future days keep using openGym's plan when openGym is linked, otherwise the fixed
  weekdays.

**Recovery and daily metrics.** Display only, in a new Garmin card. They never enter the expenditure
estimate or any target.

**Expenditure and targets.** No change.

## Sync and refresh

- `sync(db, userId)`: one run per user at a time, like `opengym.ts`. Order: ensure token, fetch
  windows, upsert, prune, update `last_sync_at` / `last_error`.
- **Connect** does a live check: exchange the ticket, read the profile, pull today's daily summary.
  The backfill is started afterwards, detached.
- **Token**: refreshed when within 15 minutes of expiry, or once on a 401 from a data call; the
  rotated pair is written in one statement. A rejected refresh sets `needs_reauth` and stops, with no
  retry loop.
- **First backfill** (detached, on the next background tick): 90 days of daily wellness, 400 days of
  activities and weigh-ins. Settings shows a "backfilling" state until `backfilled_at` is set; pages
  tolerate partial data.
- **Incremental window**: from the last successful sync minus three days of overlap (late uploads).
- **Outbound pacing**: one request at a time per user, about 1.5 s apart; 429 backs off.
- **Pages never wait for a sync.** `syncIfStale` (three hours, 15-minute backoff after a failure)
  starts the run and returns; Today, check-in, stats and calendar render what is stored and the
  client refetches when the run finishes, the way the settings screens already invalidate. The
  check-in is never computed mid-sync.
- `POST /api/v1/integration/garmin/sync` for the manual button (this one is awaited, with a timeout).
- A tick every six hours in `src/instrumentation.ts` for linked users in the Node runtime.
- **Prune**: Garmin rows inside the synced window that Garmin no longer reports are deleted; rows
  outside it are left alone.

**Dates.** Weigh-ins and activities use the local date Garmin reports (`calendarDate`,
`startTimeLocal`); daily wellness uses Garmin's own `calendarDate`. The diary's `dayStartHour` does
not apply to Garmin data.

## Settings section

```
Settings → Garmin
 Region   (•) International  connect.garmin.com
          ( ) China         connect.garmin.cn      (not supported yet, with the reason)

 How to connect
  1. Open Garmin's sign-in page   [Open]
  2. Sign in there (password, code, captcha: all on Garmin's page)
  3. Copy the address bar after signing in and paste it here
     [https://sso.garmin.com/sso/embed?ticket=ST-…]        [Connect]

 Connected as <name> · last sync 10:12 · session valid
 [Refresh now]  [Disconnect]

 Your password never reaches this server. Personal use only.
```

Keys: one new block in every locale pack; entries in `SETTINGS_INDEX`; the China option is
selectable and shows the explanation instead of the steps; the whole section is hidden in the
on-phone build.

## Security

- The token pair is encrypted with AES-256-GCM using a 32-byte secret the app creates once in
  `app_config` (same pattern as the VAPID pair), so no new environment variable is required. Treat it
  like a password: it grants the account's data.
- The ticket is accepted only in the shape `ST-[A-Za-z0-9._~-]+` (at most 2 KB), used once, and never
  logged. Tokens and tickets never appear in an error message or a log line.
- Nothing of the session is sent to the client; the API answers with the display name, status and
  timestamps only.
- Disconnect deletes the session and, on request, the imported rows.

## Documentation

- `docs/integration-garmin.md`: how to connect, regions, what is and is not synced, the endpoints and
  their limits, why the password never reaches the server, troubleshooting (403 endpoints, empty
  readiness, a rejected session).
- The privacy page and `PRIVACY.md`: Garmin is a new source of health data that leaves the server
  and is stored here (weight, body composition, activities, sleep, HRV, stress, heart rate), so "what
  leaves this server" and the storage statement need a Garmin clause.
- A CHANGELOG entry. `.env.example` needs no change.

## Decision log

- **Weight conflict: hand-entered wins**, the same rule openGym follows today. Garmin only fills free
  dates and takes over openGym rows. No schema change, no reader changes. Chosen by the project owner
  on 2026-12-24.
- **Connection: sign in on Garmin's own page and paste the resulting ticket**; the server exchanges
  it for a DI token pair. Chosen by the project owner on 2026-12-24, after the Personal API key, the
  server-side password login and the official OAuth (push only, no history) were laid out.
- **Region: international only** for now. China is selectable and explains why it is not supported.
- **Training surfaces, lift identity, non-blocking sync, detached backfill, dates, phone build out of
  scope, privacy copy**: settled during the design review; see the sections above.

## Left to the builder

- The exact token exchange and refresh requests, checked against `garminconnect` 0.3.22.
- The exercise-set payload shape (this account has no strength activity) and the training readiness
  payload shape (empty on this account).
- The exercise-name to `LIFTS` mapping for Garmin's catalogue.
- Final copy per locale, and the exact placement of the Garmin card on Today.
- Whether `sets_raw` is kept or dropped after parsing.

## Preconditions

- `npm ci` in this worktree, so the Next.js 16 docs, the tests and the typecheck are available.
