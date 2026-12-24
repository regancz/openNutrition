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
import { connect, disconnect, linkedUserIds, sync, syncIfStale } from '@/modules/integration/garmin/sync'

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
  /** the activity ids whose sets Garmin no longer has: that path answers 404 */
  setsGone?: string[]
  profile?: unknown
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
      return state.summary ?? null
    },
    sleep: async () => {
      calls.sleep++
      await pass()
      return null
    },
    hrv: async () => {
      calls.hrv++
      await pass()
      return null
    },
    stress: async () => {
      calls.stress++
      await pass()
      return null
    },
    trainingStatus: async () => {
      calls.trainingStatus++
      await pass()
      return null
    },
    activities: async (start, limit) => {
      calls.activities++
      asked.activities.push([start, limit])
      await pass()
      return state.activities ? state.activities.slice(start, start + limit) : null
    },
    exerciseSets: async (activityId) => {
      calls.exerciseSets++
      asked.exerciseSets.push(activityId)
      await pass()
      if (state.setsGone?.includes(activityId)) throw new HttpError(502, 'garmin_unreachable', 'Garmin did not answer that request', { status: 404 })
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

    const s = await connect(db, id, { region: 'intl', ticket: 'ST-abc.def~1' }, { fetchImpl, now: NOW })

    // the check went through on the refreshed token, so today's row is there
    expect(s.changed).toBe(1)
    expect((await daysOf(id)).map((d) => d.steps)).toEqual([9204])
    // and the link holds the pair handed out during the check, not the one the ticket bought
    const link = await linkOf(id)
    expect(openSession(await garminSecret(db), link.sessionCipher, id)).toEqual(rotated)
    expect(link.tokenExpiresAt!.getTime() - Date.now()).toBeGreaterThan(3600_000) // the rotated pair's two hours, not the first one's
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
    const fake = fakeClient({ activities: [activity(1, '2026-12-23', 'strength_training'), activity(2, '2026-12-22', 'running')], setsGone: ['1'] })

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

    expect(fake.asked.weightRange).toEqual([['2025-11-20', TODAY]]) // 400 days, today included
    expect(fake.calls.dailySummary).toBe(90)
    expect(fake.calls.sleep).toBe(90)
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

    expect(fake.asked.weightRange[1]).toEqual(['2026-12-21', TODAY])
    expect(fake.calls.dailySummary - before).toBe(4)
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
