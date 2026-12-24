// The Garmin sync service: connecting an account from the ticket the user brings back from Garmin's
// own sign-in page, the run that copies Garmin's days, activities and weigh-ins into the database,
// and disconnecting. Every test runs against a real in-memory Postgres and touches no network: the
// Garmin client is a fake handed in through `deps.client`, and Garmin's token endpoint is a fake fetch.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { and, eq } from 'drizzle-orm'
import type { Db } from '@/db'
import { bodyWeights, garminActivities, garminDays, garminLinks, users } from '@/db/schema'
import { freshDb } from '../helpers'
import { HttpError } from '@/server/http'
import type { GarminClient } from '@/modules/integration/garmin/client'
import { parseHrv, parseSleep, parseStress, parseTrainingStatus } from '@/modules/integration/garmin/parse'
import { garminSecret, openSession, sealSession, type GarminSession } from '@/modules/integration/garmin/session'
import { signInUrl } from '@/modules/integration/garmin/tokens'
import { connect, disconnect, linkedUserIds, sync, syncIfStale } from '@/modules/integration/garmin/sync'

const NOW = new Date('2026-12-24T12:00:00.000Z')
const TODAY = '2026-12-24'
/** The upper edge of every read window: a day past UTC today, for an account east of UTC. */
const TOMORROW = '2026-12-25'
const DISPLAY_NAME = 'a1b2c3d4-e5f6-7890'
const SESSION: GarminSession = { diToken: 'di-access-value', diRefreshToken: 'di-refresh-value', diClientId: 'GARMIN_CONNECT_MOBILE_ANDROID_DI_2025Q2' }
const SECRETS = [SESSION.diToken, SESSION.diRefreshToken]
const NO_CALLS = { profile: 0, weightRange: 0, dailySummary: 0, sleep: 0, hrv: 0, stress: 0, trainingStatus: 0, activities: 0, exerciseSets: 0 }

let h: Awaited<ReturnType<typeof freshDb>>
let db: Db

beforeAll(async () => {
  h = await freshDb()
  db = h.db
})
afterAll(() => h.close())
afterEach(() => vi.unstubAllGlobals())

/** A fresh account per test, so no test sees another one's rows or another one's run. */
async function account(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({ email: `garmin-sync-${crypto.randomUUID()}@example.test`, displayName: 'G', settings: { mealSlots: [], photoRetentionDays: 0, aiPhotoConsent: false, showMicronutrients: [] } })
    .returning()
  return u.id
}

/** A linked account whose history was imported an hour ago, so a sync looks at the last three days only. */
async function linked(id: string, over: Partial<typeof garminLinks.$inferInsert> = {}) {
  const anHourAgo = new Date(NOW.getTime() - 60 * 60_000)
  const [row] = await db
    .insert(garminLinks)
    .values({
      userId: id,
      sessionCipher: sealSession(await garminSecret(db), SESSION, id),
      tokenExpiresAt: new Date(NOW.getTime() + 60 * 60_000),
      displayName: DISPLAY_NAME,
      remoteName: 'Ada Lovelace',
      lastSyncAt: anHourAgo,
      backfilledAt: anHourAgo,
      ...over,
    })
    .returning()
  return row
}

interface FakeState {
  weight?: unknown
  summary?: unknown
  sleep?: unknown
  hrv?: unknown
  stress?: unknown
  training?: unknown
  /** a list is paged as Garmin pages it; anything else is handed back as the answer itself */
  activities?: unknown[] | Record<string, unknown>
  sets?: Record<string, unknown>
  profile?: unknown
  /** the paths that answer 404: a per-day path by name, the sets of an activity as `exerciseSets:<id>` */
  gone?: string[]
}

/**
 * A Garmin client that answers what the test put in `state`, and counts every call. `state` is kept
 * so a test can change what Garmin says between two syncs. With `blockOnCall`, the n-th call is held
 * until `release()`: `blocked` resolves once that call has been reached.
 */
function fakeClient(state: FakeState = {}, blockOnCall?: number) {
  const calls = { ...NO_CALLS }
  const asked: { weightRange: [string, string][]; dailySummary: [string, string][]; exerciseSets: string[]; activities: [number, number][] } = { weightRange: [], dailySummary: [], exerciseSets: [], activities: [] }
  let reached: () => void = () => {}
  const blocked = new Promise<void>((resolve) => {
    reached = () => resolve()
  })
  let open: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    open = () => resolve()
  })
  let n = 0
  const pass = async () => {
    if (blockOnCall !== undefined && ++n === blockOnCall) {
      reached()
      await gate
    }
  }
  /** Garmin's answer for a path it has nothing for: a 404, as the client reports it. */
  const notFound = (path: string) => {
    if (state.gone?.includes(path)) throw new HttpError(502, 'garmin_unreachable', 'Garmin did not answer that request', { status: 404 })
  }
  const client: GarminClient = {
    profile: async () => {
      calls.profile++
      await pass()
      return state.profile ?? { displayName: DISPLAY_NAME, fullName: 'Ada Lovelace' }
    },
    weightRange: async (from, to) => {
      calls.weightRange++
      asked.weightRange.push([from, to])
      await pass()
      return state.weight ?? null
    },
    dailySummary: async (displayName, date) => {
      calls.dailySummary++
      asked.dailySummary.push([displayName, date])
      await pass()
      notFound('dailySummary')
      return state.summary ?? null
    },
    sleep: async () => {
      calls.sleep++
      await pass()
      notFound('sleep')
      return state.sleep ?? null
    },
    hrv: async () => {
      calls.hrv++
      await pass()
      notFound('hrv')
      return state.hrv ?? null
    },
    stress: async () => {
      calls.stress++
      await pass()
      notFound('stress')
      return state.stress ?? null
    },
    trainingStatus: async () => {
      calls.trainingStatus++
      await pass()
      notFound('trainingStatus')
      return state.training ?? null
    },
    activities: async (start, limit) => {
      calls.activities++
      asked.activities.push([start, limit])
      await pass()
      if (!Array.isArray(state.activities)) return state.activities ?? null
      return state.activities.slice(start, start + limit)
    },
    exerciseSets: async (activityId) => {
      calls.exerciseSets++
      asked.exerciseSets.push(activityId)
      await pass()
      notFound(`exerciseSets:${activityId}`)
      return state.sets?.[activityId] ?? null
    },
  }
  return { client, calls, asked, state, blocked, release: open }
}

/** How often the fake was asked for data (everything but the profile). */
const dataCalls = (calls: typeof NO_CALLS) => calls.weightRange + calls.dailySummary + calls.sleep + calls.hrv + calls.stress + calls.trainingStatus + calls.activities + calls.exerciseSets

/** What Garmin's weight service answers for a set of weigh-ins, in grams as it sends them. */
const weightRange = (...days: [string, number][]) => ({ dailyWeightSummaries: days.map(([date, kg]) => ({ latestWeight: { calendarDate: date, weight: kg * 1000 } })) })

const DAILY_SUMMARY = { totalSteps: 9204, totalDistanceMeters: 7420.5, activeKilocalories: 512, bmrKilocalories: 1520, restingHeartRate: 52, moderateIntensityMinutes: 30, vigorousIntensityMinutes: 12, consumedKilocalories: 2100 }

const SLEEP = {
  dailySleepDTO: { sleepScores: { overall: { value: 82, qualifierKey: 'GOOD' } }, sleepTimeSeconds: 27000, deepSleepSeconds: 5400, lightSleepSeconds: 15000, remSleepSeconds: 6000, awakeSleepSeconds: 600, avgHeartRate: 55, averageSpO2Value: 96, averageRespirationValue: 14.5 },
  restingHeartRate: 52,
  avgOvernightHrv: 48,
  hrvStatus: 'BALANCED',
  bodyBatteryChange: 18,
}

const HRV = { hrvSummary: { status: 'BALANCED', lastNightAvg: 48, weeklyAvg: 45, lastNight5MinHigh: 80, baseline: { lowUpper: 30, balancedLow: 38, balancedUpper: 60 } } }

const STRESS = {
  avgStressLevel: 28,
  maxStressLevel: 74,
  bodyBatteryValueDescriptorsDTOList: [
    { key: 'timestamp', index: 0 },
    { key: 'bodyBatteryStatus', index: 1 },
    { key: 'bodyBatteryLevel', index: 2 },
  ],
  bodyBatteryValuesArray: [
    [1766544000000, 1, 62, 2],
    [1766547600000, 1, 41, 2],
  ],
}

const TRAINING = {
  mostRecentVO2Max: { generic: { vo2MaxPreciseValue: 48.6 } },
  mostRecentTrainingStatus: { latestTrainingStatusData: { '2026-12-24': { trainingStatus: 'PRODUCTIVE' } } },
  mostRecentTrainingLoadBalance: { metricsTrainingLoadBalanceDTOMap: { '2026-12-24': { monthlyLoadAerobic: 500 } } },
}

const activity = (id: number, date: string, typeKey: string) => ({ activityId: id, startTimeLocal: `${date}T07:30:00.0`, activityName: 'Morning', activityType: { typeKey }, duration: 3600, distance: 5000, calories: 400, averageHR: 120, maxHR: 150 })

/** A token endpoint that answers the way Garmin does for a good ticket. */
const tokenEndpoint = () =>
  vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ access_token: SESSION.diToken, refresh_token: SESSION.diRefreshToken, expires_in: 3600 }), { status: 200 }))

/** The HttpError a call refuses with. Anything else, or no refusal at all, fails the test. */
async function refusal(run: () => Promise<unknown>): Promise<HttpError> {
  try {
    await run()
  } catch (e) {
    if (e instanceof HttpError) return e
    throw e
  }
  throw new Error('expected a refusal, got none')
}

const weights = (id: string) => db.select().from(bodyWeights).where(eq(bodyWeights.userId, id)).orderBy(bodyWeights.date)
const daysOf = (id: string) => db.select().from(garminDays).where(eq(garminDays.userId, id)).orderBy(garminDays.date)
const activitiesOf = (id: string) => db.select().from(garminActivities).where(eq(garminActivities.userId, id)).orderBy(garminActivities.activityId)
const asTriples = (rows: { date: string; weightKg: number; source: string }[]) => rows.map((w) => [w.date, w.weightKg, w.source])
const linkOf = async (id: string) => (await db.select().from(garminLinks).where(eq(garminLinks.userId, id)))[0]

const tick = () => new Promise((resolve) => setTimeout(resolve, 25))

/** Wait for something a run started in the background does: a second at most, then the test fails. */
async function until(done: () => Promise<boolean> | boolean): Promise<void> {
  for (let n = 0; n < 50; n++) {
    if (await done()) return
    await tick()
  }
  throw new Error('the background run never got there')
}

describe('connect', () => {
  it('refuses a China account before it asks Garmin anything', async () => {
    const id = await account()
    const fake = fakeClient()
    const fetchImpl = tokenEndpoint()

    const e = await refusal(() => connect(db, id, { region: 'cn', ticket: 'ST-abc.def' }, { client: fake.client, fetchImpl }))

    expect(e).toMatchObject({ status: 400, code: 'garmin_region_unsupported' })
    expect(fake.calls).toEqual(NO_CALLS)
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(await db.select().from(garminLinks).where(eq(garminLinks.userId, id))).toHaveLength(0)
  })

  it('refuses a pasted value that is not a Garmin ticket, and stores nothing', async () => {
    const id = await account()
    const fake = fakeClient()
    const fetchImpl = tokenEndpoint()

    const e = await refusal(() => connect(db, id, { region: 'intl', ticket: 'https://example.test/?ticket=ST-abc' }, { client: fake.client, fetchImpl }))

    expect(e).toMatchObject({ status: 400, code: 'garmin_bad_ticket' })
    expect(fake.calls).toEqual(NO_CALLS)
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(await db.select().from(garminLinks).where(eq(garminLinks.userId, id))).toHaveLength(0)
  })

  it('connects an account: the sealed session, the profile, and a live check against Garmin', async () => {
    const id = await account()
    const fake = fakeClient({ summary: DAILY_SUMMARY })
    const fetchImpl = tokenEndpoint()

    const s = await connect(db, id, { region: 'intl', ticket: 'ST-abc.def~1' }, { client: fake.client, fetchImpl, now: NOW })

    // the ticket was spent at Garmin's token endpoint, and nowhere else
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(String(fetchImpl.mock.calls[0][0])).toBe('https://diauth.garmin.com/di-oauth2-service/oauth/token')
    expect(fake.calls.profile).toBe(1)
    expect(fake.asked.dailySummary).toEqual([[DISPLAY_NAME, TODAY]])

    const link = await linkOf(id)
    expect(openSession(await garminSecret(db), link.sessionCipher, id)).toEqual(SESSION)
    expect(link.displayName).toBe(DISPLAY_NAME)
    expect(link.remoteName).toBe('Ada Lovelace')
    expect(link.tokenExpiresAt).toBeInstanceOf(Date)
    expect(link.tokenExpiresAt!.getTime()).toBeGreaterThan(Date.now())
    expect(link.backfilledAt).toBeNull()
    expect(link.lastSyncAt).toBeNull()
    expect(link.needsReauth).toBe(false)
    expect(link.lastError).toBeNull()

    expect(s).toMatchObject({ linked: true, region: 'intl', signInUrl: signInUrl('intl'), remoteName: 'Ada Lovelace', lastSyncAt: null, lastError: null, needsReauth: false, backfilling: true, changed: 1 })
    expect(typeof s.tokenExpiresAt).toBe('string')

    // the live check stored today's summary, and never Garmin's own food log
    const [day] = await db.select().from(garminDays).where(and(eq(garminDays.userId, id), eq(garminDays.date, TODAY)))
    expect(day).toMatchObject({ steps: 9204, distanceM: 7420.5, activeKcal: 512, bmrKcal: 1520, intensityMinutes: 42, rhr: 52 })
    expect(JSON.stringify(day)).not.toContain('2100')

    // nothing of the session leaves through the status
    for (const secret of SECRETS) expect(JSON.stringify(s)).not.toContain(secret)
  })

  it('refuses a profile it cannot read a display name from, and stores nothing', async () => {
    const id = await account()
    const fake = fakeClient({ profile: { fullName: 'Ada Lovelace' } })
    const fetchImpl = tokenEndpoint()

    const e = await refusal(() => connect(db, id, { region: 'intl', ticket: 'ST-abc.def~1' }, { client: fake.client, fetchImpl }))

    expect(e).toMatchObject({ status: 502, code: 'garmin_profile_unreadable' })
    expect(await db.select().from(garminLinks).where(eq(garminLinks.userId, id))).toHaveLength(0)
  })

  it('stores the session Garmin rotated during the live check', async () => {
    const id = await account()
    const rotated: GarminSession = { diToken: 'di-access-rotated', diRefreshToken: 'di-refresh-rotated', diClientId: SESSION.diClientId }
    let tokenCalls = 0
    let summaryCalls = 0
    // no client is handed in: this is the real one, so the 401 it meets on the live check runs its own refresh
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url.startsWith('https://diauth.garmin.com')) {
        const session = tokenCalls++ === 0 ? SESSION : rotated
        return new Response(JSON.stringify({ access_token: session.diToken, refresh_token: session.diRefreshToken, expires_in: tokenCalls === 1 ? 3600 : 7200 }), { status: 200 })
      }
      if (url.includes('/userprofile-service/socialProfile')) return new Response(JSON.stringify({ displayName: DISPLAY_NAME, fullName: 'Ada Lovelace' }), { status: 200 })
      if (url.includes('/usersummary-service/')) return summaryCalls++ === 0 ? new Response('', { status: 401 }) : new Response(JSON.stringify(DAILY_SUMMARY), { status: 200 })
      throw new Error(`unexpected request to ${url}`)
    })

    // startSync: false, because this test is about the live check; the run that follows a connect is
    // the next test's
    const s = await connect(db, id, { region: 'intl', ticket: 'ST-abc.def~1' }, { fetchImpl, now: NOW, startSync: false })

    // the check went through on the refreshed token, so today's row is there
    expect(s.changed).toBe(1)
    expect((await daysOf(id)).map((d) => d.steps)).toEqual([9204])
    // and the link holds the pair handed out during the check, not the one the ticket bought
    const link = await linkOf(id)
    expect(openSession(await garminSecret(db), link.sessionCipher, id)).toEqual(rotated)
    expect(link.tokenExpiresAt!.getTime() - Date.now()).toBeGreaterThan(3600_000) // the rotated pair's two hours, not the first one's
  })

  it('starts the first import behind the answer, once the connect no longer holds the account', async () => {
    const id = await account()
    // the connect talks to Garmin through the fetch it is handed; the run it starts afterwards has no
    // client of its own, so it goes through the global one, which is held on its first request
    const connectFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input)
      if (url.startsWith('https://diauth.garmin.com')) return new Response(JSON.stringify({ access_token: SESSION.diToken, refresh_token: SESSION.diRefreshToken, expires_in: 3600 }), { status: 200 })
      if (url.includes('/userprofile-service/socialProfile')) return new Response(JSON.stringify({ displayName: DISPLAY_NAME, fullName: 'Ada Lovelace' }), { status: 200 })
      if (url.includes('/usersummary-service/')) return new Response(JSON.stringify(DAILY_SUMMARY), { status: 200 })
      throw new Error(`unexpected request to ${url}`)
    })
    let open: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      open = () => resolve()
    })
    const runFetch = vi.fn<typeof fetch>(async () => {
      await gate
      return new Response('', { status: 500 })
    })
    vi.stubGlobal('fetch', runFetch)

    // the answer comes back while the run is still held on its first request: the connect does not wait
    const s = await connect(db, id, { region: 'intl', ticket: 'ST-abc.def~1' }, { fetchImpl: connectFetch, now: NOW })

    expect(s).toMatchObject({ linked: true, backfilling: true })
    await until(() => runFetch.mock.calls.length === 1)
    expect(String(runFetch.mock.calls[0][0])).toContain('/weight-service/weight/range/')
    // nothing of the run has been written yet, and the account is no longer held
    expect((await linkOf(id)).lastSyncAt).toBeNull()
    open()
    // the run was the only one, and its failure is on the link where the settings page reads it
    await until(async () => (await linkOf(id)).lastError !== null)
    expect(runFetch).toHaveBeenCalledTimes(1)
    expect((await linkOf(id)).lastSyncAt).toBeNull()
    expect((await linkOf(id)).needsReauth).toBe(false)
  })

  it('keeps the imported history when the same account signs in again, and starts over for another', async () => {
    const id = await account()
    const before = await linked(id)
    const fake = fakeClient({ summary: DAILY_SUMMARY })

    const s = await connect(db, id, { region: 'intl', ticket: 'ST-abc.def~1' }, { client: fake.client, fetchImpl: tokenEndpoint(), now: NOW })

    // the same Garmin account: no second backfill of 400 days, and the old session's reason is gone
    expect(s.backfilling).toBe(false)
    let link = await linkOf(id)
    expect(link.backfilledAt).toEqual(before.backfilledAt)
    expect(link.needsReauth).toBe(false)
    expect(link.lastError).toBeNull()

    // a live check that fails must not zero the count of imported days either
    await db.update(garminLinks).set({ imported: 42 }).where(eq(garminLinks.userId, id))
    const failing = fakeClient()
    failing.client.dailySummary = async () => {
      throw new HttpError(502, 'garmin_unreachable', 'Garmin did not answer')
    }
    await expect(connect(db, id, { region: 'intl', ticket: 'ST-abc.def~1' }, { client: failing.client, fetchImpl: tokenEndpoint(), now: NOW })).rejects.toMatchObject({ status: 502, code: 'garmin_unreachable' })
    link = await linkOf(id)
    expect(link.imported).toBe(42)
    expect(link.backfilledAt).toEqual(before.backfilledAt)

    // another Garmin account on the same row: nothing of the first one's history is kept
    const other = fakeClient({ profile: { displayName: 'someone-else', fullName: 'Other Person' }, summary: DAILY_SUMMARY })
    await connect(db, id, { region: 'intl', ticket: 'ST-abc.def~1' }, { client: other.client, fetchImpl: tokenEndpoint(), now: NOW })

    link = await linkOf(id)
    expect(link.displayName).toBe('someone-else')
    expect(link.backfilledAt).toBeNull()
  })

  it('reads the whole gap when the same account reconnects after ten days without a sync', async () => {
    const id = await account()
    const tenDaysAgo = new Date(NOW.getTime() - 10 * 86_400_000)
    await linked(id, { lastSyncAt: tenDaysAgo, backfilledAt: tenDaysAgo })
    const fake = fakeClient({ summary: DAILY_SUMMARY })

    await connect(db, id, { region: 'intl', ticket: 'ST-abc.def~1' }, { client: fake.client, fetchImpl: tokenEndpoint(), now: NOW })

    // the same account: the last sync stays where it was, beside what was imported before
    let link = await linkOf(id)
    expect(link.lastSyncAt).toEqual(tenDaysAgo)
    expect(link.backfilledAt).toEqual(tenDaysAgo)

    // the connect stored the token's expiry against the real clock: it is set against this test's
    // clock so that the run that follows uses the stored session whatever the time of day
    const expiry = new Date(NOW.getTime() + 60 * 60_000)
    await db.update(garminLinks).set({ tokenExpiresAt: expiry }).where(eq(garminLinks.userId, id))
    const after = fakeClient({ summary: DAILY_SUMMARY })
    await sync(db, id, { client: after.client, now: NOW })

    // from that last sync and three days more to a day past today: no day of the gap is left unread
    expect(after.asked.weightRange).toEqual([['2026-12-11', TOMORROW]])
    expect(after.calls.dailySummary).toBe(15) // 2026-12-11 to 2026-12-25
    const dates = (await daysOf(id)).map((d) => d.date)
    expect(dates).toHaveLength(15)
    expect(dates[0]).toBe('2026-12-11')
    expect(dates.at(-1)).toBe(TOMORROW)

    // another Garmin account on the same row starts from scratch: no last sync, no imported history
    const other = fakeClient({ profile: { displayName: 'someone-else', fullName: 'Other Person' }, summary: DAILY_SUMMARY })
    await connect(db, id, { region: 'intl', ticket: 'ST-abc.def~1' }, { client: other.client, fetchImpl: tokenEndpoint(), now: NOW })

    link = await linkOf(id)
    expect(link.displayName).toBe('someone-else')
    expect(link.lastSyncAt).toBeNull()
    expect(link.backfilledAt).toBeNull()
    await db.update(garminLinks).set({ tokenExpiresAt: expiry }).where(eq(garminLinks.userId, id))
    const first = fakeClient()
    await sync(db, id, { client: first.client, now: NOW })

    expect(first.asked.weightRange).toEqual([['2025-11-20', TOMORROW]]) // the whole 400 days again
    expect(first.calls.dailySummary).toBe(91)
  })

  it('refuses to connect while a sync is running: one request stream per account', async () => {
    const id = await account()
    const before = await linked(id)
    const fake = fakeClient({ weight: weightRange([TODAY, 80.4]) }, 2)
    const run = sync(db, id, { client: fake.client, now: NOW })
    await fake.blocked
    const fetchImpl = tokenEndpoint()

    const e = await refusal(() => connect(db, id, { region: 'intl', ticket: 'ST-abc.def~1' }, { client: fakeClient().client, fetchImpl }))

    expect(e).toMatchObject({ status: 409, code: 'garmin_sync_running' })
    expect(fetchImpl).not.toHaveBeenCalled() // the ticket was not spent
    // the run carries on with the session and the history it holds
    fake.release()
    await run
    const link = await linkOf(id)
    expect(link.sessionCipher).toBe(before.sessionCipher)
    expect(link.backfilledAt).toEqual(before.backfilledAt)
    expect(link.lastSyncAt).toEqual(NOW)
  })

  it('refuses to connect while an account is being unlinked: it does not come back', async () => {
    const id = await account()
    await linked(id)
    const fake = fakeClient({ weight: weightRange([TODAY, 80.4]) }, 2)
    const run = sync(db, id, { client: fake.client, now: NOW })
    await fake.blocked
    const unlinked = disconnect(db, id, true)
    const fetchImpl = tokenEndpoint()

    const e = await refusal(() => connect(db, id, { region: 'intl', ticket: 'ST-abc.def~1' }, { client: fakeClient().client, fetchImpl }))

    expect(e).toMatchObject({ status: 409, code: 'garmin_sync_cancelled' })
    expect(e.message).toBe('This account is being unlinked') // a connect is told about the account, not about a sync
    expect(fetchImpl).not.toHaveBeenCalled()
    fake.release()
    await expect(run).rejects.toMatchObject({ status: 409, code: 'garmin_sync_cancelled' })
    await unlinked
    expect(await db.select().from(garminLinks).where(eq(garminLinks.userId, id))).toHaveLength(0)
  })

  it('keeps what a sync stored for today when it reconnects: only the summary columns are written', async () => {
    const id = await account()
    await linked(id)
    const kept = { sleep: parseSleep(SLEEP), hrv: parseHrv(HRV), stress: parseStress(STRESS).stress, bodyBattery: parseStress(STRESS).bodyBattery, training: parseTrainingStatus(TRAINING) }
    await db.insert(garminDays).values({ userId: id, date: TODAY, weightKg: 80.4, steps: 1, rhr: 99, vo2Max: 47, ...kept })
    const fake = fakeClient({ summary: DAILY_SUMMARY })

    const s = await connect(db, id, { region: 'intl', ticket: 'ST-abc.def~1' }, { client: fake.client, fetchImpl: tokenEndpoint(), now: NOW })

    expect(s.changed).toBe(1)
    const [day] = await daysOf(id)
    // the summary columns are what Garmin says now
    expect(day).toMatchObject({ steps: 9204, distanceM: 7420.5, activeKcal: 512, bmrKcal: 1520, intensityMinutes: 42, rhr: 52 })
    // and everything a sync had stored for today is still there
    expect(day).toMatchObject({ weightKg: 80.4, vo2Max: 47 })
    expect(day.sleep).toEqual(kept.sleep)
    expect(day.hrv).toEqual(kept.hrv)
    expect(day.stress).toEqual(kept.stress)
    expect(day.bodyBattery).toEqual(kept.bodyBattery)
    expect(day.training).toEqual(kept.training)
  })
})

describe('sync', () => {
  it('runs once per account: a second caller gets the run already under way', async () => {
    const id = await account()
    await linked(id)
    const fake = fakeClient({ weight: weightRange([TODAY, 80.4]) })

    const first = sync(db, id, { client: fake.client, now: NOW })
    const second = sync(db, id, { client: fake.client, now: NOW })

    expect(second).toBe(first)
    await first
    expect(fake.calls.weightRange).toBe(1)
  })

  it('never touches a weight the person entered by hand', async () => {
    const id = await account()
    await linked(id)
    const [mine] = await db.insert(bodyWeights).values({ userId: id, date: '2026-12-22', weightKg: 79.9, source: 'manual' }).returning()
    const fake = fakeClient({ weight: weightRange(['2026-12-22', 80.4]) })

    await sync(db, id, { client: fake.client, now: NOW })

    const rows = await weights(id)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: mine.id, date: '2026-12-22', weightKg: 79.9, source: 'manual' })
  })

  it('takes over an openGym weigh-in: the same row, with Garmin’s value and source', async () => {
    const id = await account()
    await linked(id)
    const [gym] = await db.insert(bodyWeights).values({ userId: id, date: '2026-12-22', weightKg: 80.2, source: 'opengym' }).returning()
    const fake = fakeClient({ weight: weightRange(['2026-12-22', 80.4]) })

    await sync(db, id, { client: fake.client, now: NOW })

    const rows = await weights(id)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: gym.id, date: '2026-12-22', weightKg: 80.4, source: 'garmin' })
  })

  it('follows Garmin for its own weigh-ins: inserts, updates, removes inside the window, keeps what is older', async () => {
    const id = await account()
    await linked(id)
    await db.insert(bodyWeights).values([
      { userId: id, date: '2026-12-01', weightKg: 81.1, source: 'garmin' }, // older than the window
      { userId: id, date: '2026-12-21', weightKg: 81.0, source: 'garmin' }, // inside it, and Garmin no longer reports it
    ])
    const fake = fakeClient({ weight: weightRange(['2026-12-22', 80.4], ['2026-12-23', 80.2]) })

    const first = await sync(db, id, { client: fake.client, now: NOW })

    expect(first.changed).toBeGreaterThan(0)
    expect(first.removed).toBeGreaterThan(0)
    // the last sync was an hour ago, so the window reaches three days back and a day ahead
    expect(fake.asked.weightRange).toEqual([['2026-12-21', TOMORROW]])
    expect(asTriples(await weights(id))).toEqual([
      ['2026-12-01', 81.1, 'garmin'],
      ['2026-12-22', 80.4, 'garmin'],
      ['2026-12-23', 80.2, 'garmin'],
    ])

    // Garmin changes one weigh-in and drops the other
    fake.state.weight = weightRange(['2026-12-22', 80.0])
    await sync(db, id, { client: fake.client, now: NOW })

    expect(asTriples(await weights(id))).toEqual([
      ['2026-12-01', 81.1, 'garmin'],
      ['2026-12-22', 80, 'garmin'],
    ])
  })

  it('gives up when Garmin refuses the session: needsReauth, an error to show, and no data call', async () => {
    const id = await account()
    await linked(id)
    const fake = fakeClient({ weight: weightRange([TODAY, 80.4]) })
    await sync(db, id, { client: fake.client, now: NOW })
    const before = dataCalls(fake.calls)

    // the stored token is about to expire, and Garmin refuses to renew it
    await db.update(garminLinks).set({ tokenExpiresAt: new Date(NOW.getTime() + 5 * 60_000) }).where(eq(garminLinks.userId, id))
    const refused = vi.fn<typeof fetch>(async () => new Response('', { status: 400 }))
    vi.stubGlobal('fetch', refused)

    const e = await refusal(() => sync(db, id, { client: fake.client, now: NOW }))

    expect(e).toMatchObject({ status: 401, code: 'garmin_reauth' })
    expect(refused).toHaveBeenCalledTimes(1)
    expect(dataCalls(fake.calls)).toBe(before)
    const link = await linkOf(id)
    expect(link.needsReauth).toBe(true)
    expect(link.lastError).toBeTruthy()
    for (const secret of SECRETS) expect(JSON.stringify([e.message, e.details, link.lastError])).not.toContain(secret)
  })

  it('will not offer a session Garmin has refused: it stops before any client call', async () => {
    const id = await account()
    await linked(id, { needsReauth: true })
    const fake = fakeClient({ weight: weightRange([TODAY, 80.4]) })

    const e = await refusal(() => sync(db, id, { client: fake.client, now: NOW }))

    expect(e).toMatchObject({ status: 401, code: 'garmin_reauth' })
    expect(fake.calls).toEqual(NO_CALLS)
    expect(await daysOf(id)).toHaveLength(0)
  })

  it('imports activities with their sets, and asks for sets only where there are some', async () => {
    const id = await account()
    await linked(id)
    const sets = { exerciseSets: [{ setType: 'ACTIVE', repetitionCount: 10, weight: 60000, exercises: [{ name: 'BARBELL_BENCH_PRESS', category: 'BENCH_PRESS' }] }] }
    const fake = fakeClient({ activities: [activity(1, '2026-12-23', 'strength_training'), activity(2, '2026-12-22', 'running')], sets: { '1': sets } })

    await sync(db, id, { client: fake.client, now: NOW })

    expect(fake.asked.exerciseSets).toEqual(['1'])
    const rows = await activitiesOf(id)
    expect(rows.map((r) => r.activityId)).toEqual(['1', '2'])
    // one working set of ten at 60 kg: 600 kg of volume, and 60 × (1 + 10/30) as the estimated one-rep max
    expect(rows[0]).toMatchObject({ date: '2026-12-23', type: 'strength_training', name: 'Morning', minutes: 60, sets: 1, volumeKg: 600 })
    expect(rows[0].lifts).toEqual([{ exercise: 'BARBELL_BENCH_PRESS', category: 'BENCH_PRESS', e1rm: 80 }])
    expect(rows[0].setsRaw).toEqual(sets)
    expect(rows[1]).toMatchObject({ date: '2026-12-22', type: 'running', sets: null, volumeKg: null, lifts: null, setsRaw: null })
  })

  it('carries on when Garmin no longer has the sets of an activity it listed', async () => {
    const id = await account()
    await linked(id)
    const fake = fakeClient({ activities: [activity(1, '2026-12-23', 'strength_training'), activity(2, '2026-12-22', 'running')], gone: ['exerciseSets:1'] })

    const out = await sync(db, id, { client: fake.client, now: NOW })

    expect(fake.asked.exerciseSets).toEqual(['1'])
    expect(out.changed).toBeGreaterThan(0)
    const rows = await activitiesOf(id)
    expect(rows.map((r) => r.activityId)).toEqual(['1', '2'])
    expect(rows[0]).toMatchObject({ type: 'strength_training', sets: null, volumeKg: null, lifts: null, setsRaw: null })
    expect((await linkOf(id)).lastError).toBeNull()
  })

  it('prunes a day Garmin no longer reports inside the window, and keeps one outside it', async () => {
    const id = await account()
    await linked(id)
    await db.insert(garminDays).values([
      { userId: id, date: '2026-12-22', steps: 5000, rhr: 50 }, // inside the window, and Garmin reports nothing for it now
      { userId: id, date: '2026-12-01', steps: 4000 }, // older than the window
    ])
    const fake = fakeClient({ weight: weightRange([TODAY, 80.4]) })

    const out = await sync(db, id, { client: fake.client, now: NOW })

    expect((await daysOf(id)).map((d) => d.date)).toEqual(['2026-12-01', TODAY])
    expect(out.removed).toBe(1)
  })

  it('backfills 90 days of wellness and 400 days of activities and weight, then reads only what changed', async () => {
    const id = await account()
    await linked(id, { lastSyncAt: null, backfilledAt: null })
    const fake = fakeClient({
      weight: weightRange(['2026-06-07', 80.4], ['2025-01-01', 81]), // one inside the 400 days, one older
      activities: [activity(1, '2026-12-23', 'running'), activity(2, '2025-01-01', 'running')],
    })

    await sync(db, id, { client: fake.client, now: NOW })

    expect(fake.asked.weightRange).toEqual([['2025-11-20', TOMORROW]]) // 400 days, and a day ahead
    expect(fake.calls.dailySummary).toBe(91) // 90 days of wellness, and the day past UTC today
    expect(fake.calls.sleep).toBe(91)
    expect(fake.asked.activities).toEqual([[0, 100]])
    expect((await activitiesOf(id)).map((r) => r.activityId)).toEqual(['1']) // the older one is outside the window
    // a weigh-in older than the wellness window keeps its weight and nothing else
    expect((await daysOf(id)).map((d) => [d.date, d.weightKg, d.steps])).toEqual([['2026-06-07', 80.4, null]])
    const link = await linkOf(id)
    expect(link.backfilledAt).toEqual(NOW)
    expect(link.lastSyncAt).toEqual(NOW)

    // the second run reads the last sync and three days more, and leaves the older weigh-in alone
    const before = fake.calls.dailySummary
    await sync(db, id, { client: fake.client, now: NOW })

    expect(fake.asked.weightRange[1]).toEqual(['2026-12-21', TOMORROW])
    expect(fake.calls.dailySummary - before).toBe(5)
    expect((await daysOf(id)).map((d) => d.date)).toEqual(['2026-06-07'])
    expect(asTriples(await weights(id))).toEqual([['2026-06-07', 80.4, 'garmin']])
  })

  it('syncs quietly when stale, at once when fresh, and not again inside the backoff after a failure', async () => {
    // every request the run it starts could make is answered here: that run has no client of its own
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response('', { status: 500 }))
    vi.stubGlobal('fetch', fetchImpl)
    const stale = new Date(Date.now() - 4 * 3600_000)
    const far = new Date(Date.now() + 24 * 3600_000)

    // a link that was synced just now
    const fresh = await account()
    await linked(fresh, { lastSyncAt: new Date(), tokenExpiresAt: far })
    await syncIfStale(db, fresh)
    await tick()
    expect(fetchImpl).not.toHaveBeenCalled()

    // a stale link: a run is under way, and syncIfStale is back while it is still held on its first request
    const id = await account()
    await linked(id, { lastSyncAt: stale, tokenExpiresAt: far })
    let open: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      open = () => resolve()
    })
    fetchImpl.mockImplementationOnce(async () => {
      await gate
      return new Response('', { status: 500 })
    })
    await syncIfStale(db, id)
    await tick()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    open()
    // Garmin never answered, and syncIfStale did not throw: the failure is on the link
    await until(async () => (await linkOf(id)).lastError !== null)
    expect((await linkOf(id)).lastError).toBeTruthy()

    // fifteen minutes after a failure, a page does not start another run
    const backoff = await account()
    await linked(backoff, { lastSyncAt: stale, tokenExpiresAt: far })
    const failing = fakeClient()
    failing.client.weightRange = async () => {
      throw new HttpError(502, 'garmin_unreachable', 'Garmin did not answer')
    }
    await expect(sync(db, backoff, { client: failing.client, now: NOW })).rejects.toMatchObject({ code: 'garmin_unreachable' })
    const before = fetchImpl.mock.calls.length
    await syncIfStale(db, backoff)
    await tick()
    expect(fetchImpl.mock.calls.length).toBe(before)
  })
  it('will not start a sync while an account is being unlinked', async () => {
    const id = await account()
    await linked(id)
    const fake = fakeClient({ weight: weightRange([TODAY, 80.4]) }, 2)
    const run = sync(db, id, { client: fake.client, now: NOW })
    await fake.blocked
    const unlinked = disconnect(db, id, true)
    const other = fakeClient()

    await expect(sync(db, id, { client: other.client, now: NOW })).rejects.toMatchObject({ status: 409, code: 'garmin_sync_cancelled' })

    expect(other.calls).toEqual(NO_CALLS)
    fake.release()
    await expect(run).rejects.toMatchObject({ status: 409, code: 'garmin_sync_cancelled' })
    await unlinked
    expect(await db.select().from(garminLinks).where(eq(garminLinks.userId, id))).toHaveLength(0)
  })

  it('stores each wellness column from its own path', async () => {
    const id = await account()
    await linked(id)
    const fake = fakeClient({ summary: DAILY_SUMMARY, sleep: SLEEP, hrv: HRV, stress: STRESS, training: TRAINING })

    await sync(db, id, { client: fake.client, now: NOW })

    const [day] = await daysOf(id)
    expect(day.sleep).toEqual({ score: 82, qualifier: 'GOOD', durationSec: 27000, deepSec: 5400, lightSec: 15000, remSec: 6000, awakeSec: 600, avgHr: 55, avgSpO2: 96, avgRespiration: 14.5, restingHr: 52, avgOvernightHrv: 48, hrvStatus: 'BALANCED', bodyBatteryChange: 18 })
    expect(day.hrv).toEqual({ status: 'BALANCED', lastNightMs: 48, weeklyAvgMs: 45, lastNight5MinHighMs: 80, baseline: { lowUpper: 30, balancedLow: 38, balancedUpper: 60 } })
    expect(day.stress).toEqual({ avg: 28, max: 74 })
    expect(day.bodyBattery).toEqual({ min: 41, max: 62, current: 41 })
    expect(day.training).toEqual({ vo2Max: 48.6, status: { '2026-12-24': { trainingStatus: 'PRODUCTIVE' } }, loadBalance: { '2026-12-24': { monthlyLoadAerobic: 500 } } })
    expect(day.vo2Max).toBe(48.6)
    // and the summary keeps its own columns
    expect(day).toMatchObject({ steps: 9204, distanceM: 7420.5, activeKcal: 512, bmrKcal: 1520, intensityMinutes: 42, rhr: 52 })
  })

  it('treats a 404 from a per-day path as no data: that column stays empty and the day survives', async () => {
    const id = await account()
    await linked(id)
    const fake = fakeClient({ summary: DAILY_SUMMARY, sleep: SLEEP, gone: ['hrv'] })

    await sync(db, id, { client: fake.client, now: NOW })

    const rows = await daysOf(id)
    expect(rows).toHaveLength(5) // the window, to a day past today
    expect(rows[0]).toMatchObject({ date: '2026-12-21', steps: 9204, rhr: 52, hrv: null })
    expect(rows[0].sleep).toMatchObject({ score: 82, qualifier: 'GOOD' })
    expect((await linkOf(id)).lastError).toBeNull()
  })

  it('stores no sets when the sets path answers with nothing at all', async () => {
    const id = await account()
    await linked(id)
    // no sets payload: the path answers null, as it does for a 204 or an empty body
    const fake = fakeClient({ activities: [activity(1, '2026-12-23', 'strength_training')] })

    await sync(db, id, { client: fake.client, now: NOW })

    expect(fake.asked.exerciseSets).toEqual(['1'])
    const [row] = await activitiesOf(id)
    expect(row).toMatchObject({ activityId: '1', sets: null, volumeKg: null, lifts: null, setsRaw: null })
  })

  it('stops reading at once when the activity list is no list at all', async () => {
    const id = await account()
    await linked(id)
    await db.insert(garminActivities).values({ userId: id, activityId: '900', date: '2026-12-22', type: 'running', name: 'Morning' })
    const fake = fakeClient({ activities: { error: 'not a list' } })

    const out = await sync(db, id, { client: fake.client, now: NOW })

    expect(fake.calls.activities).toBe(1) // not ten pages
    expect((await activitiesOf(id)).map((r) => r.activityId)).toEqual(['900']) // nothing added, nothing pruned
    expect(out.removed).toBe(0)
  })

  it('reads no body as no answer: an activity list that answers null prunes nothing', async () => {
    const id = await account()
    await linked(id)
    await db.insert(garminActivities).values({ userId: id, activityId: '900', date: '2026-12-22', type: 'running', name: 'Morning' })
    // no activities payload: the path answers null, as it does for a 204 or an empty body
    const fake = fakeClient()

    const out = await sync(db, id, { client: fake.client, now: NOW })

    expect(fake.calls.activities).toBe(1) // it stopped reading: the list was never read to its end
    expect((await activitiesOf(id)).map((r) => r.activityId)).toEqual(['900'])
    expect(out.removed).toBe(0)
    expect((await linkOf(id)).lastError).toBeNull()
  })

  it('still prunes when Garmin answers with an empty list', async () => {
    const id = await account()
    await linked(id)
    await db.insert(garminActivities).values({ userId: id, activityId: '900', date: '2026-12-22', type: 'running', name: 'Morning' })
    const fake = fakeClient({ activities: [] })

    const out = await sync(db, id, { client: fake.client, now: NOW })

    expect(fake.calls.activities).toBe(1)
    expect(await activitiesOf(id)).toEqual([])
    expect(out.removed).toBe(1)
  })

  it('keeps reading while a full page is still inside the window, and prunes nothing it has not seen', async () => {
    const id = await account()
    await linked(id)
    await db.insert(garminActivities).values({ userId: id, activityId: '900', date: '2026-12-22', type: 'running', name: 'Dropped by Garmin' })
    // ten full pages, every activity inside the window (the same hundred ids over and over): Garmin
    // never reaches past the window, so the run never reads to the end of the list
    const hundred = Array.from({ length: 100 }, (_, n) => activity(1000 + n, '2026-12-22', 'running'))
    const fake = fakeClient({ activities: Array.from({ length: 1000 }, (_, n) => hundred[n % 100]) })

    const out = await sync(db, id, { client: fake.client, now: NOW })

    expect(fake.asked.activities).toEqual(Array.from({ length: 10 }, (_, page) => [page * 100, 100]))
    // what Garmin no longer lists is still here: it was never asked for
    expect((await activitiesOf(id)).map((r) => r.activityId)).toContain('900')
    expect(out.removed).toBe(0)
    expect((await linkOf(id)).lastError).toBeNull()
  })

  it('asks for a new sign-in when the stored seal cannot be opened', async () => {
    const id = await account()
    await linked(id)
    // a cipher this server cannot open: a tampered row, or one sealed with a key that is gone
    await db.update(garminLinks).set({ sessionCipher: 'not-a-seal-this-server-can-open' }).where(eq(garminLinks.userId, id))
    const fake = fakeClient({ weight: weightRange([TODAY, 80.4]) })

    const e = await refusal(() => sync(db, id, { client: fake.client, now: NOW }))

    expect(e).toMatchObject({ status: 401, code: 'garmin_reauth' })
    expect(fake.calls).toEqual(NO_CALLS) // no data call, and no token request
    const link = await linkOf(id)
    expect(link.needsReauth).toBe(true)
    expect(link.lastError).toBeTruthy()
    for (const secret of SECRETS) expect(JSON.stringify([e.message, e.details, link.lastError])).not.toContain(secret)
    // and no page retries it: a refused session waits for the person
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchImpl)
    await syncIfStale(db, id)
    await tick()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('reads a 400 from the day past UTC today as no data, and finishes the run', async () => {
    const id = await account()
    await linked(id)
    const fake = fakeClient({ summary: DAILY_SUMMARY, stress: STRESS })
    // Garmin answers 400 for a day that has not come yet, and the window reaches a day past UTC today
    fake.client.stress = async (date) => {
      if (date === TOMORROW) throw new HttpError(502, 'garmin_unreachable', 'Garmin did not answer that request', { status: 400 })
      return STRESS
    }

    await sync(db, id, { client: fake.client, now: NOW })

    const rows = await daysOf(id)
    expect(rows).toHaveLength(5)
    expect(rows[0]).toMatchObject({ date: '2026-12-21', steps: 9204, stress: { avg: 28, max: 74 } })
    // the day that has not come yet keeps what it was given, and no stress
    expect(rows.at(-1)).toMatchObject({ date: TOMORROW, steps: 9204, stress: null, bodyBattery: null })
    expect((await linkOf(id)).lastError).toBeNull()
  })

  it('reads a day past UTC today, so an account east of UTC keeps its own today', async () => {
    const id = await account()
    await linked(id)
    const fake = fakeClient({
      weight: weightRange([TOMORROW, 80.4], ['2026-12-26', 81]), // tomorrow is inside the window, the day after is not
      activities: [activity(1, TOMORROW, 'running'), activity(2, '2026-12-26', 'running')],
    })

    await sync(db, id, { client: fake.client, now: NOW })

    expect(fake.asked.weightRange).toEqual([['2026-12-21', TOMORROW]])
    expect(asTriples(await weights(id))).toEqual([[TOMORROW, 80.4, 'garmin']])
    expect((await daysOf(id)).map((d) => d.date)).toEqual([TOMORROW])
    expect((await activitiesOf(id)).map((r) => r.activityId)).toEqual(['1'])
  })

  it('leaves a refused session alone: the reason stays, and no page retries it', async () => {
    const id = await account()
    await linked(id, { needsReauth: true, lastError: 'Garmin no longer accepts this session' })
    const fake = fakeClient()

    const e = await refusal(() => sync(db, id, { client: fake.client, now: NOW }))

    expect(e).toMatchObject({ status: 401, code: 'garmin_reauth' })
    expect(fake.calls).toEqual(NO_CALLS)
    expect((await linkOf(id)).lastError).toBe('Garmin no longer accepts this session')

    // and a page that would sync a stale link does not start a run that could only fail again
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchImpl)
    await syncIfStale(db, id)
    await tick()
    expect(fetchImpl).not.toHaveBeenCalled()
    expect((await linkOf(id)).lastError).toBe('Garmin no longer accepts this session')
  })

  it('refuses a sync while a connect is under way: the connect owns the account', async () => {
    const id = await account()
    await linked(id) // a run could start on this one, and that is what must not happen beside a connect
    let open: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      open = () => resolve()
    })
    // the ticket exchange has not answered yet, so the connect is in flight
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      await gate
      return new Response(JSON.stringify({ access_token: SESSION.diToken, refresh_token: SESSION.diRefreshToken, expires_in: 3600 }), { status: 200 })
    })
    const connecting = connect(db, id, { region: 'intl', ticket: 'ST-abc.def~1' }, { client: fakeClient({ summary: DAILY_SUMMARY }).client, fetchImpl, now: NOW })
    const other = fakeClient()

    await expect(sync(db, id, { client: other.client, now: NOW })).rejects.toMatchObject({ status: 409, code: 'garmin_sync_running' })

    expect(other.calls).toEqual(NO_CALLS)
    open()
    expect((await connecting).linked).toBe(true)
    // and once the connect is over, a sync runs as usual: it needs no token request, so nothing here reaches the network
    const net = vi.fn<typeof fetch>(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', net)
    await sync(db, id, { client: other.client }) // the clock it reads is the one the connect stored its expiry against
    expect(net).not.toHaveBeenCalled()
    expect(other.calls.weightRange).toBe(1)
  })

  it('lets a sync run after a connect that failed', async () => {
    const id = await account()
    const before = await linked(id)
    // a profile with no display name ends the connect, after the ticket was spent
    const failing = fakeClient({ profile: { fullName: 'Ada Lovelace' } })
    await expect(connect(db, id, { region: 'intl', ticket: 'ST-abc.def~1' }, { client: failing.client, fetchImpl: tokenEndpoint() })).rejects.toMatchObject({ status: 502, code: 'garmin_profile_unreadable' })
    const fake = fakeClient({ weight: weightRange([TODAY, 80.4]) })

    const out = await sync(db, id, { client: fake.client, now: NOW })

    expect(out.changed).toBeGreaterThan(0)
    expect(fake.calls.weightRange).toBe(1)
    expect((await linkOf(id)).sessionCipher).toBe(before.sessionCipher) // the connect that failed stored nothing
  })

  it('stops between two per-day calls: a flagged run sends no further request', async () => {
    const id = await account()
    await linked(id)
    // the second call is the first day's daily summary: the flag is set while that one is in flight
    const fake = fakeClient({ summary: DAILY_SUMMARY }, 2)
    const run = sync(db, id, { client: fake.client, now: NOW })
    await fake.blocked
    const unlinked = disconnect(db, id, true)
    fake.release()

    await expect(run).rejects.toMatchObject({ status: 409, code: 'garmin_sync_cancelled' })
    await unlinked
    // the check runs before each of a day's five paths, so only the one already in flight was made
    expect(fake.calls).toMatchObject({ weightRange: 1, dailySummary: 1, sleep: 0, hrv: 0, stress: 0, trainingStatus: 0, activities: 0 })
  })
})

describe('linkedUserIds', () => {
  it('lists only the accounts whose session still works', async () => {
    const usable = await account()
    const refused = await account()
    await linked(usable)
    await linked(refused, { needsReauth: true })

    const ids = await linkedUserIds(db)

    expect(ids).toContain(usable)
    expect(ids).not.toContain(refused)
  })
})

describe('disconnect', () => {
  it('with the imported data removed, leaves only what the person entered', async () => {
    const id = await account()
    await linked(id)
    const fake = fakeClient({ weight: weightRange([TODAY, 80.4]), activities: [activity(1, TODAY, 'running')] })
    await sync(db, id, { client: fake.client, now: NOW })
    await db.insert(bodyWeights).values({ userId: id, date: '2026-12-01', weightKg: 81.1, source: 'manual' })

    // something of each kind really was imported
    expect(await db.select().from(garminDays).where(eq(garminDays.userId, id))).not.toHaveLength(0)
    expect(await db.select().from(garminActivities).where(eq(garminActivities.userId, id))).not.toHaveLength(0)
    expect((await weights(id)).some((w) => w.source === 'garmin')).toBe(true)

    await disconnect(db, id, true)

    expect(await db.select().from(garminLinks).where(eq(garminLinks.userId, id))).toHaveLength(0)
    expect(await db.select().from(garminDays).where(eq(garminDays.userId, id))).toHaveLength(0)
    expect(await db.select().from(garminActivities).where(eq(garminActivities.userId, id))).toHaveLength(0)
    expect(asTriples(await weights(id))).toEqual([['2026-12-01', 81.1, 'manual']])
  })

  it('stops a sync that is running and outlasts it: nothing of it is left', async () => {
    const id = await account()
    await linked(id)
    await db.insert(garminDays).values({ userId: id, date: '2026-12-22', steps: 5000 })
    await db.insert(garminActivities).values({ userId: id, activityId: '900', date: '2026-12-22', type: 'running', name: 'Morning' })
    await db.insert(bodyWeights).values([
      { userId: id, date: '2026-12-22', weightKg: 81, source: 'garmin' },
      { userId: id, date: '2026-12-01', weightKg: 79.9, source: 'manual' },
    ])
    // the second call is the first day's daily summary: the run is stuck in the middle of its window
    const fake = fakeClient({ weight: weightRange(['2026-12-23', 80.4]) }, 2)
    const run = sync(db, id, { client: fake.client, now: NOW })
    await fake.blocked

    const unlinked = disconnect(db, id, true) // the flag is set before this call returns
    fake.release()

    await expect(run).rejects.toMatchObject({ status: 409, code: 'garmin_sync_cancelled' })
    await unlinked
    // it stopped where it was: it never reached the activities, so nothing was pruned and no day was written
    expect(fake.calls.activities).toBe(0)
    expect(await db.select().from(garminLinks).where(eq(garminLinks.userId, id))).toHaveLength(0)
    expect(await daysOf(id)).toHaveLength(0)
    expect(await activitiesOf(id)).toHaveLength(0)
    expect(asTriples(await weights(id))).toEqual([['2026-12-01', 79.9, 'manual']])
  })

  it('a stopped sync writes nothing and prunes nothing: unlinking without removing keeps what was there', async () => {
    const id = await account()
    await linked(id)
    await db.insert(garminDays).values({ userId: id, date: '2026-12-22', steps: 5000 })
    await db.insert(bodyWeights).values({ userId: id, date: '2026-12-22', weightKg: 81, source: 'garmin' })
    // Garmin reports a weigh-in and an activity on a free day: a run that went on would add both
    const fake = fakeClient({ weight: weightRange(['2026-12-23', 80.4]), activities: [activity(1, '2026-12-23', 'running')] }, 2)
    const run = sync(db, id, { client: fake.client, now: NOW })
    await fake.blocked

    const unlinked = disconnect(db, id, false)
    fake.release()

    await expect(run).rejects.toMatchObject({ status: 409, code: 'garmin_sync_cancelled' })
    await unlinked
    // the link is gone, and the imported rows are exactly the ones that were there before the run
    expect(await db.select().from(garminLinks).where(eq(garminLinks.userId, id))).toHaveLength(0)
    expect((await daysOf(id)).map((d) => d.date)).toEqual(['2026-12-22'])
    expect(asTriples(await weights(id))).toEqual([['2026-12-22', 81, 'garmin']])
    expect(await activitiesOf(id)).toHaveLength(0)
  })

  it('unlinks an account when nothing is running, and a sync after that finds nothing to sync', async () => {
    const id = await account()
    await linked(id)
    await db.insert(garminDays).values({ userId: id, date: '2026-12-22', steps: 5000 })
    await db.insert(bodyWeights).values([
      { userId: id, date: '2026-12-22', weightKg: 81, source: 'garmin' },
      { userId: id, date: '2026-12-01', weightKg: 79.9, source: 'manual' },
    ])

    await disconnect(db, id, true)

    expect(await db.select().from(garminLinks).where(eq(garminLinks.userId, id))).toHaveLength(0)
    expect(await daysOf(id)).toHaveLength(0)
    expect(asTriples(await weights(id))).toEqual([['2026-12-01', 79.9, 'manual']])
    // and the next sync is not held back by the flag: there is simply no link
    const fake = fakeClient()
    await expect(sync(db, id, { client: fake.client, now: NOW })).rejects.toMatchObject({ status: 404, code: 'garmin_not_linked' })
    expect(fake.calls).toEqual(NO_CALLS)
  })
})
