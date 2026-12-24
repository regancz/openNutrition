# Garmin Account Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Link a Garmin account by signing in on Garmin's own page, then sync weight, body composition, activities and daily wellness into openNutrition, with Garmin first wherever both sides have data.

**Architecture:** A new `src/modules/integration/garmin/` module holds the session crypto, the ticket exchange, a thin HTTP client for Garmin's consumer API, pure parsers and the sync service (same shape as `src/modules/integration/opengym.ts`). Data lands in three new tables. A merged training view (`src/modules/integration/training.ts`) lets Garmin take precedence over openGym for every surface that reads training.

**Tech Stack:** Next.js 16 (App Router route handlers), TypeScript, Drizzle ORM on Postgres / PGlite, Zod, `node:crypto` (AES-256-GCM), Vitest. No new dependencies, no new environment variables.

**Spec:** `docs/superpowers/specs/2026-12-24-garmin-sync-design.md`

## Global Constraints

- Run `npm ci` first; `node_modules` is absent. Before writing Next.js code, read the matching guide in `node_modules/next/dist/docs/` (AGENTS.md).
- No new npm dependencies. No new environment variables. Crypto comes from `node:crypto`.
- Migrations: `npx drizzle-kit generate --name garmin`. `drizzle/meta/_journal.json` must stay ascending with `when <= Date.now()` (`tests/unit/migrations-journal.test.ts`). Then `node scripts/local/gen.mjs` regenerates `local/routes.gen.ts` and `local/migrations.gen.ts`.
- i18n: every key added to `src/i18n/en.ts` must exist, non-empty, with the same `{placeholders}`, in `de`, `fr`, `it`, `es`, `pt`, `vi`, `zh`, `zh-Hant`; no em dash in any string (`tests/unit/i18n.test.ts`).
- Settings search: new settings go into `SETTINGS_INDEX` in `src/app/(app)/settings/search.ts` (`tests/unit/settings-search.test.ts`).
- `body_weights` is unique per (user, date); its `source` enum gains `'garmin'` in Drizzle only (plain text in SQL).
- Garmin data is display-only except weight and activities. TDEE, energy targets and macro targets are never touched by Garmin data. `consumedKilocalories` from the daily summary is never read.
- Weight authority: hand-entered > Garmin > openGym. A hand-entered row is never modified or deleted.
- Tokens and tickets never appear in a log, an error message or an API response. Ticket shape: `/^ST-[A-Za-z0-9._~-]+$/`, at most 2048 characters.
- Garmin requests carry exactly these headers, plus `Authorization: Bearer <di_token>` and `Accept: application/json`: `User-Agent: GCM-Android-5.23`; `X-Garmin-User-Agent: com.garmin.android.apps.connectmobile/5.23; ; Google/sdk_gphone64_arm64/google; Android/33; Dalvik/2.1.0`; `X-Garmin-Paired-App-Version: 10861`; `X-Garmin-Client-Platform: Android`; `X-App-Ver: 10861`; `X-Lang: en`; `X-GCExperience: GC5`; `Accept-Language: en-US,en;q=0.9`.
- One Garmin request at a time per user, at least 1500 ms apart. Auth failures are never retried in a loop.
- Region `cn` is stored but never connects: it answers `HttpError(400, 'garmin_region_unsupported')` without any network call.
- Tests: `npx vitest run <file>`; DB-backed tests use `createDb('pglite:memory')` and `setDbForTests`. Every task ends with `npm run typecheck && npm run lint` green and one commit on the current branch (`hip-starfish`).

## Review Focus

1. **A pasted value that is not a fresh Garmin ticket** (wrong host, no `ticket` parameter, malformed or oversized ticket, ticket already used) must be refused with a clear message and must leave no half-created link. Pinned in Task 2 (`extractTicket`, one-shot exchange) and Task 5 (`connect`).
2. **A session Garmin rejects mid-sync** (revoked, or the refresh token rotated by another client) must set `needs_reauth`, record `lastError` and stop, with no retry loop. Pinned in Task 5.
3. **Several syncs at once for one user** (page open, background tick, "refresh now") must collapse into one run. Pinned in Task 5.
4. **A Garmin weigh-in on a date that already has a hand-entered weight** must leave the hand-entered row exactly as it is. Pinned in Task 5.
5. **Data Garmin stops reporting** must be pruned inside the synced window and left alone outside it. Pinned in Task 5.

---

### Task 1: Session storage (schema, migration, crypto)

**Files:**
- Modify: `src/db/schema.ts` (new tables and types; `bodyWeights.source` enum)
- Create: `src/modules/integration/garmin/session.ts`
- Create (generated): `drizzle/0022_garmin.sql`, `drizzle/meta/0022_snapshot.json`, journal entry
- Regenerate: `local/migrations.gen.ts`, `local/routes.gen.ts`
- Test: `tests/unit/garmin-session.test.ts`, `tests/unit/garmin-schema.test.ts`

**Interfaces:**
- Consumes: `Db` from `@/db`; `appConfig` from `@/db/schema`.
- Produces:
  - `garminLinks` (one row per user): `userId` (pk, cascade), `region` (`'intl' | 'cn'`, default `'intl'`), `sessionCipher` text, `tokenExpiresAt` timestamp, `displayName` text, `remoteName` text, `lastSyncAt` timestamp, `lastError` text, `imported` integer default 0, `needsReauth` boolean default false, `backfilledAt` timestamp, `createdAt`.
  - `garminDays` (pk `userId` + `date`): `weightKg`, `bodyFat`, `muscleMassKg`, `boneMassKg`, `bodyWater`, `visceralFat`, `rhr`, `steps`, `distanceM`, `activeKcal`, `bmrKcal`, `intensityMinutes`, `vo2Max` (all nullable reals / integers), JSONB `sleep`, `hrv`, `bodyBattery`, `stress`, `training`, `updatedAt`.
  - `garminActivities` (pk `userId` + `activityId` text): `date`, `type`, `name`, `minutes`, `distanceM`, `kcal`, `avgHr`, `maxHr`, `sets`, `volumeKg`, JSONB `lifts`, JSONB `setsRaw`, `updatedAt`.
  - Types `GarminLift { exercise: string; category: string | null; e1rm: number }`, `GarminSleep { score: number | null; qualifier: string | null; durationSec: number | null; deepSec: number | null; lightSec: number | null; remSec: number | null; awakeSec: number | null; avgHr: number | null; avgSpO2: number | null; avgRespiration: number | null; restingHr: number | null; avgOvernightHrv: number | null; hrvStatus: string | null; bodyBatteryChange: number | null }`, `GarminHrv { status: string | null; lastNightMs: number | null; weeklyAvgMs: number | null; lastNight5MinHighMs: number | null; baseline: unknown | null }`, `GarminBodyBattery { min: number | null; max: number | null; current: number | null }`, `GarminStress { avg: number | null; max: number | null }`, `GarminTraining { vo2Max: number | null; status: unknown | null; loadBalance: unknown | null }`.
  - `session.ts`: `GarminSession { diToken: string; diRefreshToken: string; diClientId: string }`; `garminSecret(db: Db): Promise<Buffer>`; `sealSession(secret: Buffer, s: GarminSession, userId: string): string`; `openSession(secret: Buffer, cipher: string, userId: string): GarminSession` (throws on tampering, on a wrong secret, and on a seal made for another account: the user id is AES-GCM additional authenticated data).

- [ ] **Step 1: Install and read the Next.js guides**

```bash
npm ci
ls node_modules/next/dist/docs
```

Read the index of `node_modules/next/dist/docs/` (AGENTS.md requires it before any Next.js code).

- [ ] **Step 2: Write the failing session test**

`tests/unit/garmin-session.test.ts`:
- `sealSession` then `openSession` returns an equal `GarminSession`.
- Flipping one byte of the ciphertext makes `openSession` throw.
- A different 32-byte secret makes `openSession` throw.
- A seal made for another account's user id does not open, and a session that is not three non-empty strings is refused by `sealSession`.
- `garminSecret(db)` returns 32 bytes, stores them under `app_config` key `'garmin-secret'`, and a second call returns the same bytes (read-then-insert with `onConflictDoNothing`, like the VAPID pair).

- [ ] **Step 3: Run it and watch it fail**

Run: `npx vitest run tests/unit/garmin-session.test.ts`
Expected: FAIL, module `@/modules/integration/garmin/session` not found.

- [ ] **Step 4: Implement the schema and the crypto module**

- `src/db/schema.ts`: add the three tables and the types above; extend `bodyWeights.source` to `['manual', 'opengym', 'garmin']`.
- `src/modules/integration/garmin/session.ts`: AES-256-GCM; the sealed string is base64 of `iv (12 bytes) | authTag (16 bytes) | ciphertext`; `garminSecret` reads `app_config` key `'garmin-secret'` (32 random bytes, base64 in JSON) and creates it when missing.

- [ ] **Step 5: Generate the migration and the on-phone bundles**

```bash
npx drizzle-kit generate --name garmin
node scripts/local/gen.mjs
```

Check `drizzle/meta/_journal.json`: the new entry's `when` is greater than the previous one and not in the future.

- [ ] **Step 6: Write the schema test**

`tests/unit/garmin-schema.test.ts`: `createDb('pglite:memory')` applies all migrations; insert one `garmin_links` row, one `garmin_days` row, one `garmin_activities` row and one `body_weights` row with `source: 'garmin'`; assert each insert returns a row and that a second `garmin_days` row for the same (user, date) is rejected.

- [ ] **Step 7: Run the tests**

Run: `npx vitest run tests/unit/garmin-session.test.ts tests/unit/garmin-schema.test.ts tests/unit/migrations-journal.test.ts`
Expected: PASS.

- [ ] **Step 8: Typecheck, lint, commit**

```bash
npm run typecheck && npm run lint
git add src/db/schema.ts src/modules/integration/garmin/session.ts drizzle local tests/unit/garmin-session.test.ts tests/unit/garmin-schema.test.ts
git commit -m "feat(garmin): session storage, tables and migration"
```

---

### Task 2: Ticket exchange and refresh

**Files:**
- Create: `src/modules/integration/garmin/tokens.ts`
- Test: `tests/unit/garmin-tokens.test.ts`

**Interfaces:**
- Consumes: `GarminSession` from Task 1; `HttpError` from `@/server/http`.
- Produces:
  - `GarminRegion = 'intl' | 'cn'`.
  - `GARMIN_HOSTS: Record<GarminRegion, { sso: string; diauth: string; connectapi: string; grantType: string; serviceUrl: string }>` with `intl` = `https://sso.garmin.com`, `https://diauth.garmin.com`, `https://connectapi.garmin.com`, `https://connectapi.garmin.com/di-oauth2-service/oauth/grant/service_ticket`, `https://sso.garmin.com/sso/embed`; `cn` = the same paths on `garmin.cn`.
  - `GARMIN_DI_CLIENT_IDS = ['GARMIN_CONNECT_MOBILE_ANDROID_DI_2025Q2', 'GARMIN_CONNECT_MOBILE_ANDROID_DI_2024Q4', 'GARMIN_CONNECT_MOBILE_ANDROID_DI', 'GARMIN_CONNECT_MOBILE_IOS_DI']`.
  - `signInUrl(region): string`.
  - `extractTicket(input: string): string`.
  - `exchangeTicket(o: { region: GarminRegion; ticket: string; fetchImpl?: typeof fetch }): Promise<{ session: GarminSession; expiresAt: Date }>`.
  - `refreshSession(o: { region: GarminRegion; session: GarminSession; fetchImpl?: typeof fetch }): Promise<{ session: GarminSession; expiresAt: Date }>`.
  - `tokenExpiry(jwt: string): Date | null`.

- [ ] **Step 1: Write the failing test**

`tests/unit/garmin-tokens.test.ts`, all with a fake `fetchImpl`:
- `extractTicket('https://sso.garmin.com/sso/embed?ticket=ST-abc.def~1')` returns `'ST-abc.def~1'`; a bare `'ST-abc'` is accepted.
- `extractTicket('https://evil.example/?ticket=ST-abc')` throws `HttpError` 400 `garmin_bad_ticket`; so does `'hello'`, `'ST-'`, and a ticket of 2049 characters.
- `exchangeTicket` sends `POST` to `https://diauth.garmin.com/di-oauth2-service/oauth/token`, `Authorization: Basic base64(clientId + ':')`, `Content-Type: application/x-www-form-urlencoded`, body `grant_type=<grantType>&service_ticket=<ticket>&service_url=<serviceUrl>`, and returns `diToken`, `diRefreshToken`, `diClientId` from `access_token`, `refresh_token` and the client id that answered, with `expiresAt` from `expires_in`.
- A 401 or a 400 from the token endpoint is a refusal: the exchange moves on to the next client id and throws `HttpError` 401 `garmin_ticket_rejected` when none accepts; `refreshSession` throws `HttpError` 401 `garmin_session_rejected` for both.
- A 2xx that carries both tokens but no numeric `expires_in` falls back to the access token's own `exp`; a pair with no expiry anywhere is `garmin_token_unavailable`.
- A 500 throws `HttpError` 502 `garmin_token_unavailable` and the fake fetch was called exactly once.
- `refreshSession` sends `grant_type=refresh_token&refresh_token=<...>&client_id=<diClientId>`; a 401 throws `HttpError` 401 `garmin_session_rejected`; a success returns the rotated pair.
- `tokenExpiry` returns the `exp` date of a JWT and `null` for `alg: none` or a malformed token.

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run tests/unit/garmin-tokens.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `tokens.ts`**

- `signInUrl`: `https://sso.garmin.com/sso/signin?id=gauth-widget&embedWidget=true&gauthHost=https://sso.garmin.com/sso&service=https://sso.garmin.com/sso/embed&source=https://sso.garmin.com/sso/embed&redirectAfterAccountLoginUrl=https://sso.garmin.com/sso/embed&redirectAfterAccountCreationUrl=https://sso.garmin.com/sso/embed` (`.cn` host for `cn`).
- `extractTicket`: accept a bare ticket or a URL whose host is the region's SSO host; read the `ticket` parameter; validate shape and length.
- `exchangeTicket`: try the client ids in order, stop at the first 2xx; 401/403 → `garmin_ticket_rejected`; any 5xx or network error → `garmin_token_unavailable`, no retry; a 2xx without `access_token` and `refresh_token` → `garmin_token_unavailable`.
- `refreshSession`: one request, no retry.
- `tokenExpiry`: decode the payload without verifying the signature; reject `alg: none`; return `new Date(exp * 1000)` or `null`.

- [ ] **Step 4: Run the test, typecheck, lint, commit**

```bash
npx vitest run tests/unit/garmin-tokens.test.ts && npm run typecheck && npm run lint
git add src/modules/integration/garmin/tokens.ts tests/unit/garmin-tokens.test.ts
git commit -m "feat(garmin): ticket exchange and token refresh"
```

---

### Task 3: Garmin API client

**Files:**
- Create: `src/modules/integration/garmin/client.ts`
- Test: `tests/unit/garmin-client.test.ts`

**Interfaces:**
- Consumes: `GarminSession`, `GarminRegion` from Task 2.
- Produces:
  - `GarminClientOptions { region: GarminRegion; session: GarminSession; refresh: () => Promise<{ session: GarminSession; expiresAt: Date }>; onSession: (s: GarminSession, expiresAt: Date) => Promise<void>; fetchImpl?: typeof fetch; minIntervalMs?: number }`.
  - `GarminClient { profile(); weightRange(from, to); dailySummary(displayName, date); sleep(date); hrv(date); stress(date); trainingStatus(date); activities(start, limit); exerciseSets(activityId: string) }` — each returns the parsed JSON, or `null` for 204 / an empty body. Every request carries a 20 s timeout, error bodies are cancelled, and a refreshed session is used only after `onSession` resolves.
  - `createGarminClient(o: GarminClientOptions): GarminClient`.

- [ ] **Step 1: Write the failing test**

`tests/unit/garmin-client.test.ts`:
- The request carries the eight native headers from Global Constraints plus `Authorization: Bearer <di_token>` and `Accept: application/json`.
- Paths: `profile` → `/userprofile-service/socialProfile`; `weightRange` → `/weight-service/weight/range/{from}/{to}`; `dailySummary` → `/usersummary-service/usersummary/daily/{displayName}?calendarDate={date}`; `sleep` → `/wellness-service/wellness/dailySleepData?date={date}`; `hrv` → `/hrv-service/hrv/{date}`; `stress` → `/wellness-service/wellness/dailyStress/{date}`; `trainingStatus` → `/metrics-service/metrics/trainingstatus/aggregated/{date}`; `activities` → `/activitylist-service/activities/search/activities?start={start}&limit={limit}`; `exerciseSets` → `/activity-service/activity/{id}/exerciseSets`.
- A 401 triggers `refresh` once, `onSession` once, and one retry with the new token; a second 401 throws `HttpError` 401 `garmin_session_rejected`.
- A 403 throws `HttpError` 403 `garmin_forbidden` and never calls `refresh`.
- A 429 waits `retry-after` (default 2 s, at most 30 s) and retries once; a second 429 throws `HttpError` 429 `garmin_rate_limited`.
- 204 and an empty 200 body both return `null`.
- A network error throws `HttpError` 502 `garmin_unreachable`.
- With `minIntervalMs: 50` and fake timers, a second call starts at least 50 ms after the first.

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run tests/unit/garmin-client.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `client.ts`**

Serialise calls through one promise chain per client so requests never overlap; keep the last request time and wait `minIntervalMs` (default 1500) before the next one.

- [ ] **Step 4: Run the test, typecheck, lint, commit**

```bash
npx vitest run tests/unit/garmin-client.test.ts && npm run typecheck && npm run lint
git add src/modules/integration/garmin/client.ts tests/unit/garmin-client.test.ts
git commit -m "feat(garmin): consumer API client with refresh and pacing"
```

---

### Task 4: Parsers and the lift map

**Files:**
- Create: `src/modules/integration/garmin/parse.ts`, `src/modules/integration/garmin/lifts.ts`
- Test: `tests/unit/garmin-parse.test.ts`

**Interfaces:**
- Consumes: the JSON shapes from Task 3; `LIFTS`, `e1rm` from `@/lib/training`; the JSONB types from Task 1.
- Produces:
  - `LiftKey` (the union of the `LIFTS` keys), `GARMIN_LIFT_KEYS` (a const map of Garmin exercise names to `LiftKey`) and `liftKeyFor(exercise: string): LiftKey | null`.
  - `GarminWeightDay { date: string; weightKg: number; bodyFat: number | null; muscleMassKg: number | null; boneMassKg: number | null; bodyWater: number | null; visceralFat: number | null }`; `parseWeightRange(raw): GarminWeightDay[]`.
  - `parseDailySummary(raw): { steps: number | null; distanceM: number | null; activeKcal: number | null; bmrKcal: number | null; intensityMinutes: number | null; rhr: number | null }`.
  - `parseSleep(raw): GarminSleep | null`; `parseHrv(raw): GarminHrv | null`; `parseStress(raw): { stress: GarminStress | null; bodyBattery: GarminBodyBattery | null }`; `parseTrainingStatus(raw): GarminTraining | null`.
  - `GarminActivityRow { activityId: string; date: string; type: string; name: string; minutes: number | null; distanceM: number | null; kcal: number | null; avgHr: number | null; maxHr: number | null }`; `parseActivities(raw): GarminActivityRow[]`.
  - `parseExerciseSets(raw): { sets: number; volumeKg: number; lifts: GarminLift[]; raw: unknown }`. Every parser returns `null` when every field it would return is null, so "nothing to store" has one shape.

- [ ] **Step 1: Write the failing test**

`tests/unit/garmin-parse.test.ts`, with inline fixtures using these exact fields:
- Weight: `dailyWeightSummaries[].latestWeight` with `calendarDate`, `weight` (grams), `bodyFat`, `muscleMass` (grams), `boneMass` (grams), `bodyWater`, `visceralFat`. `weight: 64500` becomes `64.5` kg; `muscleMass: 30399` becomes `30.4` kg; a day without `latestWeight`, or a weight outside 20–400 kg, is skipped.
- Daily summary: `totalSteps`, `totalDistanceMeters`, `activeKilocalories`, `bmrKilocalories`, `restingHeartRate`, `moderateIntensityMinutes + vigorousIntensityMinutes`; a fixture containing `consumedKilocalories: 2100` leaves every returned field unaffected and the parser's output object has no such key.
- Sleep: `dailySleepDTO.sleepScores.overall.value` and `.qualifierKey`, `dailySleepDTO.sleepTimeSeconds`, `deepSleepSeconds`, `lightSleepSeconds`, `remSleepSeconds`, `awakeSleepSeconds`, `avgHeartRate`, `averageSpO2Value`, `averageRespirationValue`; top-level `restingHeartRate`, `avgOvernightHrv`, `hrvStatus`, `bodyBatteryChange`.
- HRV: `hrvSummary.status`, `.lastNightAvg`, `.weeklyAvg`, `.lastNight5MinHigh`, and `.baseline` stored as-is.
- Stress: `avgStressLevel`, `maxStressLevel`; body battery from `bodyBatteryValueDescriptorsDTOList` (keys `timestamp`, `bodyBatteryStatus`, `bodyBatteryLevel`, `bodyBatteryVersion`) and `bodyBatteryValuesArray` rows `[timestampMs, status, level, version]`: `min` and `max` over the level column, `current` from the last row.
- Training status: `mostRecentVO2Max.generic.vo2MaxPreciseValue`; `mostRecentTrainingStatus.latestTrainingStatusData` and `mostRecentTrainingLoadBalance.metricsTrainingLoadBalanceDTOMap` stored as-is.
- Activities: `activityId`, `activityName`, `startTimeLocal` (`'2026-12-24 06:09:18'` → date `2026-12-24`), `duration` (seconds → minutes, rounded), `distance`, `calories`, `averageHR`, `maxHR`, `activityType.typeKey`.
- Exercise sets: entries with `setType` (`'ACTIVE'` counts, `'REST'` does not), `repetitionCount`, `weight` (grams), `exercises[0].name` and `.category`; a session of 3 active sets of 10 × 60 kg gives `sets: 3`, `volumeKg: 1800`, and one `GarminLift` per exercise with the best `e1rm()`; a set of 15 reps produces no lift (the 12-rep cap).

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run tests/unit/garmin-parse.test.ts`
Expected: FAIL, modules not found.

- [ ] **Step 3: Implement `lifts.ts`**

Map Garmin exercise names to `LIFTS` keys, using the names from Garmin's own taxonomy:
`BARBELL_BENCH_PRESS`, `BENCH_PRESS`, `SMITH_MACHINE_BENCH_PRESS`, `WIDE_GRIP_BARBELL_BENCH_PRESS` → `bench`; `BARBELL_BACK_SQUAT`, `BACK_SQUAT`, `WEIGHTED_BACK_SQUATS`, `WIDE_STANCE_BARBELL_SQUAT` → `squat`; `BARBELL_DEADLIFT`, `DEADLIFT`, `TRAP_BAR_DEADLIFT` → `deadlift`; `BARBELL_SHOULDER_PRESS`, `OVERHEAD_PRESS`, `SMITH_MACHINE_OVERHEAD_PRESS` → `ohp`; `BARBELL_ROW`, `BENT_OVER_ROW_WITH_BARBELL`, `SEATED_CABLE_ROW`, `T_BAR_ROW` → `row`; `ROMANIAN_DEADLIFT`, `BARBELL_STRAIGHT_LEG_DEADLIFT` → `rdl`; `INCLINE_BARBELL_BENCH_PRESS`, `INCLINE_SMITH_MACHINE_BENCH_PRESS` → `incline`; `BARBELL_FRONT_SQUAT`, `DUMBBELL_FRONT_SQUAT` → `frontSquat`; `DUMBBELL_BENCH_PRESS`, `NEUTRAL_GRIP_DUMBBELL_BENCH_PRESS` → `dbBench`; `INCLINE_DUMBBELL_BENCH_PRESS` → `dbIncline`; `LEG_PRESS` → `legPress`; `BARBELL_HIP_THRUST_WITH_BENCH`, `BARBELL_HIP_THRUST_ON_FLOOR` → `hipThrust`.

- [ ] **Step 4: Implement `parse.ts`**

Every parser tolerates a missing or wrongly typed field by returning `null` for that field (or skipping the row); no parser throws on a malformed payload. `parseExerciseSets` keeps the raw payload in `raw`.

- [ ] **Step 5: Run the test, typecheck, lint, commit**

```bash
npx vitest run tests/unit/garmin-parse.test.ts && npm run typecheck && npm run lint
git add src/modules/integration/garmin/parse.ts src/modules/integration/garmin/lifts.ts tests/unit/garmin-parse.test.ts
git commit -m "feat(garmin): parsers for weight, wellness, activities and sets"
```

---

### Task 5: Sync service

**Files:**
- Create: `src/modules/integration/garmin/sync.ts`
- Test: `tests/unit/garmin-sync.test.ts`

**Interfaces:**
- Consumes: Tasks 1–4; `bodyWeights`, `garminLinks`, `garminDays`, `garminActivities` from `@/db/schema`.
- Produces:
  - `connectSchema = z.object({ region: z.enum(['intl', 'cn']).default('intl'), ticket: z.string().trim().min(4).max(4096) })`.
  - `GarminStatus = { linked: boolean; region: GarminRegion; signInUrl: string; remoteName: string | null; lastSyncAt: string | null; lastError: string | null; imported: number; needsReauth: boolean; backfilling: boolean; tokenExpiresAt: string | null }`.
  - `status(db, userId): Promise<GarminStatus>`.
  - `connect(db, userId, input): Promise<GarminStatus & { changed: number }>`.
  - `disconnect(db, userId, removeImported: boolean): Promise<void>`.
  - `sync(db, userId, deps?: { client?: GarminClient; now?: Date }): Promise<{ changed: number; removed: number }>`.
  - `syncIfStale(db, userId): Promise<void>` (starts the run and returns).
  - `linkedUserIds(db): Promise<string[]>` (links with `needsReauth = false`).

- [ ] **Step 1: Write the failing test**

`tests/unit/garmin-sync.test.ts`, DB-backed with `createDb('pglite:memory')` + `setDbForTests`, a fake `GarminClient` injected through `deps.client`:
- `connect` with `region: 'cn'` throws `HttpError` 400 `garmin_region_unsupported` and the fake client was never called.
- `connect` with a bad ticket throws `HttpError` 400 `garmin_bad_ticket` and leaves no `garmin_links` row.
- `connect` stores the sealed session, `displayName`, `remoteName`, `tokenExpiresAt`, sets `backfilledAt` to null, and returns `linked: true`.
- Two `sync` calls started together resolve to the same promise (the fake client's `weightRange` was called once).
- A Garmin weigh-in on a date that has a hand-entered weight leaves that row's `weightKg` and `source: 'manual'` untouched and inserts nothing for that date.
- A Garmin weigh-in on a date that has an openGym row updates that row's `weightKg` and sets `source: 'garmin'`.
- A Garmin weigh-in on a free date inserts a row with `source: 'garmin'`; a changed value on a later sync updates it; a weigh-in Garmin no longer reports inside the window is deleted, and one outside the window stays.
- A rejected refresh sets `needsReauth: true` and `lastError`, and the fake client's data methods were not called again.
- `disconnect(db, userId, true)` removes the link, the `garmin_*` rows and the `source: 'garmin'` weights, and keeps hand-entered weights.

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run tests/unit/garmin-sync.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `sync.ts`**

- In-flight map per user, like `opengym.ts`; `lastAttempt` map with a 15-minute backoff; `STALE_MS = 3 * 60 * 60 * 1000`.
- `connect`: region check first, then `extractTicket`, `exchangeTicket`, `client.profile()`, seal and store the session, pull today's daily summary as a live check, clear `lastError`, leave `backfilledAt` null.
- `sync`: ensure the token (refresh when `tokenExpiresAt` is within 15 minutes, or once after a 401); on `garmin_session_rejected` set `needsReauth` and `lastError` and throw `HttpError` 401 `garmin_reauth`; window = last sync minus 3 days, or the backfill (90 days of wellness, 400 days of activities and weight) while `backfilledAt` is null; upsert `garmin_days`, `garmin_activities` (fetching `exerciseSets` only for activities whose `activityType.typeKey` contains `strength`) and `body_weights`; prune inside the window; set `lastSyncAt`, `imported`, `backfilledAt`.
- Weight rule exactly as in Global Constraints: never touch a `manual` row; insert only when no row exists for the date; convert an `opengym` row in place to `source: 'garmin'`; update and delete only `garmin` rows inside the window.
- `syncIfStale`: return early when fresh or inside the backoff, otherwise start `sync` without awaiting it and swallow its error.
- One client per user: build it once per `sync` run (the in-flight map already allows one run per user), so the 1500 ms spacing holds for that user; a token refresh triggered by a 401 is exempt from the spacing.
- `client.profile()` answers `unknown`: read `displayName` (the daily summary path needs it) and `fullName` defensively; a payload without a string `displayName` is `HttpError(502, 'garmin_profile_unreadable')`.
- Seal and open with the account's user id: `sealSession(secret, session, userId)` and `openSession(secret, cipher, userId)`.
- A per-day endpoint that answers 404 (`garmin_unreachable` with `details.status === 404`) means "no data for that day": skip the day, do not fail the run.

- [ ] **Step 4: Run the test, typecheck, lint, commit**

```bash
npx vitest run tests/unit/garmin-sync.test.ts && npm run typecheck && npm run lint
git add src/modules/integration/garmin/sync.ts tests/unit/garmin-sync.test.ts
git commit -m "feat(garmin): sync service with weight authority and pruning"
```

---

### Task 6: Routes

**Files:**
- Create: `src/app/api/v1/integration/garmin/route.ts`, `src/app/api/v1/integration/garmin/sync/route.ts`, `src/app/api/v1/integration/garmin/today/route.ts`, `src/app/api/v1/integration/garmin/body/route.ts`
- Modify: `scripts/local/gen.mjs` (SKIP list)
- Test: `tests/unit/garmin-routes.test.ts`

**Interfaces:**
- Consumes: `status`, `connect`, `connectSchema`, `disconnect`, `sync` from Task 5; `withUser` from `@/server/api`; `route`, `json`, `body`, `query`, `HttpError` from `@/server/http`.
- Produces: `GET /api/v1/integration/garmin` (status), `POST /api/v1/integration/garmin` (connect), `DELETE /api/v1/integration/garmin?removeImported=1` (disconnect), `POST /api/v1/integration/garmin/sync` (manual refresh), `GET /api/v1/integration/garmin/today?date=YYYY-MM-DD` (card data: `{ linked, date, day, activities }`), `GET /api/v1/integration/garmin/body?from=&to=` (`{ linked, days: [{ date, weightKg, bodyFat, muscleMassKg, boneMassKg, bodyWater, visceralFat }] }` from `garmin_days`).

- [ ] **Step 1: Read the route handler guide**

Read the route handlers guide in `node_modules/next/dist/docs/` before writing the files.

- [ ] **Step 2: Write the failing test**

`tests/unit/garmin-routes.test.ts` with `vi.mock('@/server/api', ...)` returning a stub `{ db, user }`:
- `POST` with `{ region: 'cn', ticket: 'ST-abc' }` answers 400 with code `garmin_region_unsupported`.
- `POST` with `{ ticket: 'nope' }` answers 400 with code `garmin_bad_ticket`.
- `GET` answers 200 with `linked: false` and a `signInUrl` string when the stub has no link.
- `GET /today?date=2026-13-45` answers 400.
- `GET /body?from=2026-12-24&to=2026-12-01` answers 400.
- `POST /sync` answers 200 with the run's `{ changed, removed }` when it finishes inside the timeout, and 202 with `{ status: 'running' }` when it is still running after 60 seconds (fake timers).
- A 409 from `connect` (`garmin_sync_running` or `garmin_sync_cancelled`) is passed through unchanged.

- [ ] **Step 3: Run it and watch it fail**

Run: `npx vitest run tests/unit/garmin-routes.test.ts`
Expected: FAIL, route modules not found.

- [ ] **Step 4: Implement the four route files**

Mirror `src/app/api/v1/integration/opengym/route.ts` and `.../sync/route.ts`. The manual sync route awaits `sync` and returns `{ status: 'running' }` with 202 when it takes longer than 60 seconds. `today` reads `garmin_days` and `garmin_activities` for the date (default: `clientToday`). `body` reads `garmin_days` for the range, newest last, and answers `{ linked: false, days: [] }` without a link.

- [ ] **Step 5: Keep the on-phone build free of these routes**

Add `/^\/api\/v1\/integration\/garmin/` to `SKIP` in `scripts/local/gen.mjs`, then run `node scripts/local/gen.mjs` and confirm `local/routes.gen.ts` has no garmin entry.

- [ ] **Step 6: Run the test, typecheck, lint, commit**

```bash
npx vitest run tests/unit/garmin-routes.test.ts && npm run typecheck && npm run lint
git add src/app/api/v1/integration/garmin scripts/local/gen.mjs local tests/unit/garmin-routes.test.ts
git commit -m "feat(garmin): status, connect, disconnect, sync, today and body routes"
```

---

### Task 7: Garmin-first training view and its readers

**Files:**
- Create: `src/modules/integration/training.ts`, `src/app/api/v1/integration/training/route.ts`
- Modify: `src/modules/checkin/service.ts`, `src/modules/integration/service.ts`, `src/modules/account/dayTargets.ts`, `src/app/(app)/page.tsx`, `src/app/(app)/calendar/page.tsx`, `scripts/local/gen.mjs`
- Test: `tests/unit/garmin-training.test.ts`

**Interfaces:**
- Consumes: `garminActivities` from Task 1; `training` from `@/modules/integration/opengym`; `LIFTS`, `LiftBest` from `@/lib/training`; `OpenGymWorkout` from `@/db/schema`.
- Produces:
  - `TrainingView { linked: boolean; source: 'garmin' | 'opengym' | null; workouts: OpenGymWorkout[]; plan: Record<string, string> }`.
  - `trainingView(db, userId, from, to): Promise<TrainingView>` — Garmin activities mapped to `OpenGymWorkout` (`d`, `name`, `minutes`, `sets`, `prs: 0`, `volumeKg`, `lifts` as `LiftBest`, `endMs`); for a date Garmin has nothing for, openGym's workout for that date; `plan` from openGym only. `LiftBest.id` is unified across sources: a recognised lift uses its `LIFTS` key (Garmin through `liftKeyFor(exercise)`, openGym through `LIFTS[openGymId]`), an unrecognised one uses `'name:' + name.toLowerCase()`; `key` is the `LIFTS` key or null, `name` the person's own name for an unrecognised lift.
  - `GET /api/v1/integration/training?from=&to=` — calls `syncIfStale` for both links without awaiting, then returns `trainingView`.

- [ ] **Step 1: Write the failing test**

`tests/unit/garmin-training.test.ts`, DB-backed:
- With a Garmin activity on 2026-12-20 and an openGym workout on 2026-12-21, `trainingView` returns `source: 'garmin'`, both workouts, and the Garmin one first for its date.
- With Garmin linked and no Garmin activity on a date openGym has, that date's workout comes from openGym.
- With only openGym linked the view is unchanged from today's `training()` output (`source: 'opengym'`).
- A Garmin lift whose exercise maps to `bench` and an openGym `bench` lift on another date end up with the same `LiftBest.id`, so `liftTrends` sees one lift.

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run tests/unit/garmin-training.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement the view and switch the readers**

- `src/modules/checkin/service.ts`: replace `openGymTraining(...)` with `trainingView(db, user.id, from, to)`; keep `sessionKcal`, `liftTrends` and `strengthVerdict` as they are.
- `src/modules/integration/service.ts` (`coachView`): same replacement.
- `src/modules/account/dayTargets.ts`: when a Garmin link exists, `done` is the set of Garmin activity dates (openGym's done workouts are ignored); `plan` still comes from openGym. Without a Garmin link nothing changes.
- `src/app/(app)/page.tsx` and `src/app/(app)/calendar/page.tsx`: fetch `/api/v1/integration/training` instead of `/api/v1/integration/opengym/training` with the same `from`/`to`; widen the response type to `TrainingView`.
- Add `/^\/api\/v1\/integration\/training/` to `SKIP` in `scripts/local/gen.mjs`, regenerate.
- If nothing else references `src/app/api/v1/integration/opengym/training/route.ts` after this change, delete it.

- [ ] **Step 4: Run the tests, typecheck, lint, commit**

```bash
npx vitest run tests/unit/garmin-training.test.ts tests/unit/day-targets.test.ts tests/unit/training.test.ts && npm run typecheck && npm run lint
git add src/modules/integration/training.ts src/app/api/v1/integration/training src/modules/checkin/service.ts src/modules/integration/service.ts src/modules/account/dayTargets.ts "src/app/(app)/page.tsx" "src/app/(app)/calendar/page.tsx" scripts/local/gen.mjs local tests/unit/garmin-training.test.ts
git commit -m "feat(garmin): Garmin-first training view for check-in, coach, calendar and targets"
```

---

### Task 8: Settings section, copy and search

**Files:**
- Create: `src/app/(app)/settings/GarminSection.tsx`
- Modify: `src/app/(app)/settings/sections.tsx`, `src/app/(app)/settings/search.ts`, `src/i18n/en.ts`, `src/i18n/de.ts`, `src/i18n/fr.ts`, `src/i18n/it.ts`, `src/i18n/es.ts`, `src/i18n/pt.ts`, `src/i18n/vi.ts`, `src/i18n/zh.ts`, `src/i18n/zh-Hant.ts`
- Test: `tests/unit/i18n.test.ts`, `tests/unit/settings-search.test.ts` (existing, must stay green)

**Interfaces:**
- Consumes: `useApi`, `api`, `invalidate`, `toast`, `errorText` and the `Row` / `Section` components as `OpenGymSection` uses them; the routes from Task 6; `signInUrl` from the status payload (Task 5).
- Produces: the `gm.*` message keys and a `GarminSection` rendered next to `OpenGymSection`.

- [ ] **Step 1: Read the client component guide**

Read the client components guide in `node_modules/next/dist/docs/` before writing the component.

- [ ] **Step 2: Add the keys to `en.ts`, then to the other eight packs**

Keys: `gm.title`, `gm.intro`, `gm.region`, `gm.region.intl`, `gm.region.cn`, `gm.cn.unsupported`, `gm.open`, `gm.step1`, `gm.step2`, `gm.step3`, `gm.paste`, `gm.connect`, `gm.linked` (`{name}`), `gm.syncNow`, `gm.lastSync` (`{when}`), `gm.synced` (`{n}`), `gm.syncRunning`, `gm.backfilling`, `gm.reauth`, `gm.disconnect`, `gm.disconnectConfirm`, `gm.footer`, `gm.error.ticket`, `gm.error.session`, `gm.error.region`, `gm.error.busy`. No em dashes; the same `{placeholders}` in every pack.

- [ ] **Step 3: Write the component**

`GarminSection.tsx`, following `OpenGymSection`: a region segmented control; when `cn` is selected, the explanation from `gm.cn.unsupported` and no input; otherwise a button that opens `signInUrl` in a new tab, three numbered steps, a paste field, and a Connect button. When linked: a row with the name, a "sync now" row showing `lastError` or the last sync time, a "backfilling" hint while `backfilling` is true, a "sign in again" hint when `needsReauth` is true, and a disconnect row that asks for confirmation and calls `DELETE ?removeImported=1`. After connect, sync and disconnect, call `invalidate('/api/v1/integration/garmin', '/api/v1/body-weights', '/api/v1/analytics/', '/api/v1/integration/training')`. A manual sync that answers 202 `{ status: 'running' }` shows `gm.syncRunning` and invalidates; a 409 (`garmin_sync_running` or `garmin_sync_cancelled`) from connect, sync or disconnect shows `gm.error.busy`. `gm.synced` counts rows written, not weigh-ins. The section is not rendered in the on-phone build (follow the gate `OpenGymSection` / `pair.row` uses for it).

- [ ] **Step 4: Render it and index it**

- In `sections.tsx`, render `<GarminSection />` immediately after `<OpenGymSection />`.
- In `search.ts`, add `['gm.title', { local: 'never' }]` to the keys of the page that hosts `OpenGymSection`.

- [ ] **Step 5: Run the tests, typecheck, lint, commit**

```bash
npx vitest run tests/unit/i18n.test.ts tests/unit/settings-search.test.ts && npm run typecheck && npm run lint
git add "src/app/(app)/settings" src/i18n
git commit -m "feat(garmin): settings section, copy in nine languages, search entry"
```

---

### Task 9: Today card, background tick, docs

**Files:**
- Create: `src/app/(app)/GarminCard.tsx`
- Modify: `src/app/(app)/page.tsx`, `src/components/MeasurementsCard.tsx`, `src/instrumentation.ts`, `PRIVACY.md`, `src/app/(public)/privacy/page.tsx`, `CHANGELOG.md`
- Create: `docs/integration-garmin.md`
- Test: `tests/unit/garmin-tick.test.ts`

**Interfaces:**
- Consumes: `GET /api/v1/integration/garmin/today` from Task 6; `linkedUserIds`, `syncIfStale` from Task 5; the `gm.*` keys from Task 8.
- Produces: `garminTick(db)` in `src/modules/integration/garmin/sync.ts` (add it there), a `GarminCard` on Today, the documentation.

- [ ] **Step 1: Write the failing tick test**

`tests/unit/garmin-tick.test.ts`: with two linked users and one whose `needsReauth` is true, `garminTick(db)` calls the injected sync function for the two linked users only, and a failing user does not stop the others.

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run tests/unit/garmin-tick.test.ts`
Expected: FAIL, `garminTick` not exported.

- [ ] **Step 3: Implement the tick and register it**

Add `garminTick(db)` to `src/modules/integration/garmin/sync.ts`; in `src/instrumentation.ts` import it and add it to the 30-second start-up run plus `setInterval(runGarmin, 6 * 60 * 60_000)`, each user in its own try/catch.

- [ ] **Step 4: Add the Today card**

`GarminCard.tsx`: fetches `/api/v1/integration/garmin/today?date=<client today>`; renders nothing when `linked` is false or the day is empty; otherwise shows sleep score and duration, HRV status and last night, Body Battery min/max/current, resting heart rate, steps, active kcal, and the day's activities. Render it in `page.tsx` after the day's rings. New copy goes into the nine packs (`gm.card.*`), no em dashes.

Then show the scale's body composition next to the tape: in `src/components/MeasurementsCard.tsx`, fetch `/api/v1/integration/garmin/body?from=<today-365>&to=<today>`; when linked and the newest day has `bodyFat`, render one read-only row after the tape rows using the new key `measure.garminBodyFat` (label, that day's date, the value in %). Do not add it to `byKind`, and do not let it change `measuredNewer` or `navy`. Add `measure.garminBodyFat` to the nine packs.

- [ ] **Step 5: Write the documentation**

- `docs/integration-garmin.md`: how to connect (the three steps), regions and why China is not supported yet, what is and is not synced (including that Garmin's own food log is never imported), the endpoints and their limits, why the password never reaches the server, troubleshooting (403 endpoints, empty training readiness, `needsReauth`).
- `PRIVACY.md` and `src/app/(public)/privacy/page.tsx`: Garmin as a source of health data that leaves the server and is stored here (weight, body composition, activities, sleep, HRV, stress, heart rate).
- `CHANGELOG.md`: one entry under the unreleased heading.

- [ ] **Step 6: Run everything, commit**

```bash
npx vitest run && npm run typecheck && npm run lint
git add "src/app/(app)/GarminCard.tsx" "src/app/(app)/page.tsx" src/components/MeasurementsCard.tsx src/instrumentation.ts src/modules/integration/garmin/sync.ts src/i18n PRIVACY.md "src/app/(public)/privacy/page.tsx" CHANGELOG.md docs/integration-garmin.md tests/unit/garmin-tick.test.ts
git commit -m "feat(garmin): Today card, background tick, privacy copy and docs"
```

---

## Self-review notes

- Spec coverage: connection (Tasks 2, 6, 8), session storage (1), sync and refresh (3, 5, 6, 9), Garmin-first rules (5, 7), data model (1), parsers (4), UI (8, 9), body composition beside the tape measurements (9), security (1, 2, 5), docs and privacy (9), phone build (6, 7). The Personal API key path, the loopback bridge, China, writes to Garmin and Garmin's food log are non-goals in the spec and have no task.
- Field names in Task 4 were taken from live payloads on 2026-12-24 (weight, daily summary, sleep, HRV, stress, training status, activities) and from the exercise-set parser of the local `garmin-mcp`; the readiness payload and a populated exercise-set payload were not available and stay unparsed in v1.
- `GarminBodyBattery` carries `min`, `max` and `current`; charged and drained are not in the stress payload and are left out of v1.
- Garmin rows carry no `endMs` and none is invented: `garmin_activities` stores the date only, and Garmin's start time is a naive local string that cannot become an epoch without the account's timezone. What that costs is recorded in `docs/integration-garmin.md`: on a Garmin day Today's "usual start" time and the fuel hint that goes with it do not appear.
- Steps that would need a live Garmin account (exchange and refresh) are covered by fake-fetch tests; nothing in the plan requires network access to Garmin to go green.
