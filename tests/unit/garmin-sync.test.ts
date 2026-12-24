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
import { garminSecret, openSession, sealSession, type GarminSession } from '@/modules/integration/garmin/session'
import { signInUrl } from '@/modules/integration/garmin/tokens'
import { connect, disconnect, sync } from '@/modules/integration/garmin/sync'

const NOW = new Date('2026-12-24T12:00:00.000Z')
const TODAY = '2026-12-24'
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
  activities?: unknown[]
  sets?: Record<string, unknown>
}

/**
 * A Garmin client that answers what the test put in `state`, and counts every call. `state` is kept
 * so a test can change what Garmin says between two syncs.
 */
function fakeClient(state: FakeState = {}) {
  const calls = { ...NO_CALLS }
  const asked: { weightRange: [string, string][]; dailySummary: [string, string][]; exerciseSets: string[] } = { weightRange: [], dailySummary: [], exerciseSets: [] }
  const client: GarminClient = {
    profile: async () => {
      calls.profile++
      return { displayName: DISPLAY_NAME, fullName: 'Ada Lovelace' }
    },
    weightRange: async (from, to) => {
      calls.weightRange++
      asked.weightRange.push([from, to])
      return state.weight ?? null
    },
    dailySummary: async (displayName, date) => {
      calls.dailySummary++
      asked.dailySummary.push([displayName, date])
      return state.summary ?? null
    },
    sleep: async () => {
      calls.sleep++
      return null
    },
    hrv: async () => {
      calls.hrv++
      return null
    },
    stress: async () => {
      calls.stress++
      return null
    },
    trainingStatus: async () => {
      calls.trainingStatus++
      return null
    },
    activities: async (start, limit) => {
      calls.activities++
      return state.activities ? state.activities.slice(start, start + limit) : null
    },
    exerciseSets: async (activityId) => {
      calls.exerciseSets++
      asked.exerciseSets.push(activityId)
      return state.sets?.[activityId] ?? null
    },
  }
  return { client, calls, asked, state }
}

/** How often the fake was asked for data (everything but the profile). */
const dataCalls = (calls: typeof NO_CALLS) => calls.weightRange + calls.dailySummary + calls.sleep + calls.hrv + calls.stress + calls.trainingStatus + calls.activities + calls.exerciseSets

/** What Garmin's weight service answers for a set of weigh-ins, in grams as it sends them. */
const weightRange = (...days: [string, number][]) => ({ dailyWeightSummaries: days.map(([date, kg]) => ({ latestWeight: { calendarDate: date, weight: kg * 1000 } })) })

const DAILY_SUMMARY = { totalSteps: 9204, totalDistanceMeters: 7420.5, activeKilocalories: 512, bmrKilocalories: 1520, restingHeartRate: 52, moderateIntensityMinutes: 30, vigorousIntensityMinutes: 12, consumedKilocalories: 2100 }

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
const asTriples = (rows: { date: string; weightKg: number; source: string }[]) => rows.map((w) => [w.date, w.weightKg, w.source])
const linkOf = async (id: string) => (await db.select().from(garminLinks).where(eq(garminLinks.userId, id)))[0]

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
    // the last sync was an hour ago, so the window reaches three days back
    expect(fake.asked.weightRange).toEqual([['2026-12-21', TODAY]])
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
})
