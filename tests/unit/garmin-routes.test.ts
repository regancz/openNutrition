// The Garmin routes: the status, connect and disconnect of a linked account, the manual refresh, and
// the two read-only cards. Every request goes through a mocked `withUser` that hands the handler a
// real in-memory Postgres, so what the routes read is read for real. Only the sync service is a fake
// in the tests that time a run, and `connect` and `disconnect` are fakes only where a refusal has to
// be passed on.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import type { Db } from '@/db'
import { garminActivities, garminDays, garminLinks, users } from '@/db/schema'
import { HttpError } from '@/server/http'
import { garminSecret, sealSession, type GarminSession } from '@/modules/integration/garmin/session'
import { connect, disconnect, sync } from '@/modules/integration/garmin/sync'
import * as accountRoute from '@/app/api/v1/integration/garmin/route'
import * as syncRoute from '@/app/api/v1/integration/garmin/sync/route'
import * as todayRoute from '@/app/api/v1/integration/garmin/today/route'
import * as bodyRoute from '@/app/api/v1/integration/garmin/body/route'
import { call, freshDb } from '../helpers'

const ctx = vi.hoisted(() => ({ db: null as unknown as Db, user: { id: '' } }))
vi.mock('@/server/api', () => ({ withUser: async () => ({ db: ctx.db, user: ctx.user }) }))
vi.mock('@/modules/integration/garmin/sync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/modules/integration/garmin/sync')>()
  return { ...actual, connect: vi.fn(actual.connect), disconnect: vi.fn(actual.disconnect), sync: vi.fn(actual.sync) }
})

const NOW = new Date('2026-12-24T12:00:00.000Z')
const TODAY = '2026-12-24'
const YESTERDAY = '2026-12-23'
const SESSION: GarminSession = { diToken: 'di-access-value', diRefreshToken: 'di-refresh-value', diClientId: 'GARMIN_CONNECT_MOBILE_ANDROID_DI_2025Q2' }

let h: Awaited<ReturnType<typeof freshDb>>
let db: Db

beforeAll(async () => {
  h = await freshDb()
  db = h.db
  ctx.db = db
})
afterAll(() => h.close())
afterEach(() => {
  vi.useRealTimers()
  // a reset, not a clear: a `...Once` a failing test never consumed must not reach the next test. A
  // reset keeps the wrapped service in place, so the tests that use the real one still do.
  vi.mocked(connect).mockReset()
  vi.mocked(disconnect).mockReset()
  vi.mocked(sync).mockReset()
})

/** A fresh account per test, and the one the mocked `withUser` answers for: no test sees another's rows. */
async function account(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({ email: `garmin-routes-${crypto.randomUUID()}@example.test`, displayName: 'G', settings: { mealSlots: [], photoRetentionDays: 0, aiPhotoConsent: false, showMicronutrients: [] } })
    .returning()
  ctx.user = { id: u.id }
  return u.id
}

/** A linked account whose session is sealed as the service seals it; nothing in these routes opens it. */
async function linked(id: string): Promise<void> {
  await db.insert(garminLinks).values({ userId: id, sessionCipher: sealSession(await garminSecret(db), SESSION, id), displayName: 'a1b2c3d4-e5f6-7890', remoteName: 'Ada Lovelace' })
}

const linksOf = (id: string) => db.select().from(garminLinks).where(eq(garminLinks.userId, id))
const daysOf = (id: string) => db.select().from(garminDays).where(eq(garminDays.userId, id))
const activitiesOf = (id: string) => db.select().from(garminActivities).where(eq(garminActivities.userId, id))

describe('status, connect and disconnect', () => {
  it('answers an unlinked status with the address to sign in at', async () => {
    await account()
    const r = await call(accountRoute.GET, 'GET', '/api/v1/integration/garmin')
    expect(r.status).toBe(200)
    expect(r.json.linked).toBe(false)
    expect(typeof r.json.signInUrl).toBe('string')
    expect(r.json.signInUrl).toMatch(/^https:\/\/sso\.garmin\.com\//)
  })

  it('refuses a China account before anything is sent anywhere', async () => {
    await account()
    const r = await call(accountRoute.POST, 'POST', '/api/v1/integration/garmin', { body: { region: 'cn', ticket: 'ST-abc' } })
    expect(r.status).toBe(400)
    expect(r.json.error.code).toBe('garmin_region_unsupported')
  })

  it('refuses a ticket that is not a ticket', async () => {
    await account()
    const r = await call(accountRoute.POST, 'POST', '/api/v1/integration/garmin', { body: { ticket: 'nope' } })
    expect(r.status).toBe(400)
    expect(r.json.error.code).toBe('garmin_bad_ticket')
  })

  it.each(['garmin_sync_running', 'garmin_sync_cancelled'])('passes a 409 %s from connect on unchanged', async (code) => {
    await account()
    vi.mocked(connect).mockRejectedValueOnce(new HttpError(409, code, 'The account is busy'))
    const r = await call(accountRoute.POST, 'POST', '/api/v1/integration/garmin', { body: { ticket: 'ST-abc' } })
    expect(r.status).toBe(409)
    expect(r.json).toEqual({ error: { code, message: 'The account is busy' } })
  })

  it.each(['garmin_sync_running', 'garmin_sync_cancelled'])('passes a 409 %s from disconnect on unchanged', async (code) => {
    await account()
    vi.mocked(disconnect).mockRejectedValueOnce(new HttpError(409, code, 'The account is busy'))
    const r = await call(accountRoute.DELETE, 'DELETE', '/api/v1/integration/garmin?removeImported=1')
    expect(r.status).toBe(409)
    expect(r.json).toEqual({ error: { code, message: 'The account is busy' } })
  })

  it('unlinks and takes the imported rows along', async () => {
    const id = await account()
    await linked(id)
    await db.insert(garminDays).values({ userId: id, date: TODAY, steps: 100 })
    await db.insert(garminActivities).values({ userId: id, activityId: 'a-run', date: TODAY, type: 'running' })
    const r = await call(accountRoute.DELETE, 'DELETE', '/api/v1/integration/garmin?removeImported=1')
    expect(r.status).toBe(200)
    expect(r.json).toEqual({ ok: true })
    expect(await linksOf(id)).toEqual([])
    expect(await daysOf(id)).toEqual([])
    expect(await activitiesOf(id)).toEqual([])
  })

  it('keeps the imported rows when asked only to unlink', async () => {
    const id = await account()
    await linked(id)
    await db.insert(garminDays).values({ userId: id, date: TODAY, steps: 100 })
    await db.insert(garminActivities).values({ userId: id, activityId: 'a-run', date: TODAY, type: 'running' })
    const r = await call(accountRoute.DELETE, 'DELETE', '/api/v1/integration/garmin')
    expect(r.status).toBe(200)
    expect(await linksOf(id)).toEqual([])
    expect(await daysOf(id)).toHaveLength(1)
    expect(await activitiesOf(id)).toHaveLength(1)
  })
})

describe('the manual sync', () => {
  it('answers what the run counted when it finishes in time', async () => {
    await account()
    vi.mocked(sync).mockResolvedValueOnce({ changed: 3, removed: 1 })
    const r = await call(syncRoute.POST, 'POST', '/api/v1/integration/garmin/sync')
    expect(r.status).toBe(200)
    expect(r.json).toEqual({ changed: 3, removed: 1 })
    expect(sync).toHaveBeenCalledWith(db, ctx.user.id)
  })

  it('passes a refusal from the run on unchanged', async () => {
    await account()
    vi.mocked(sync).mockRejectedValueOnce(new HttpError(401, 'garmin_reauth', 'Garmin needs you to sign in again'))
    const r = await call(syncRoute.POST, 'POST', '/api/v1/integration/garmin/sync')
    expect(r.status).toBe(401)
    expect(r.json).toEqual({ error: { code: 'garmin_reauth', message: 'Garmin needs you to sign in again' } })
  })

  it('answers 202 after a minute and leaves the run to finish', async () => {
    await account()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let finish!: (result: { changed: number; removed: number }) => void
    const run = new Promise<{ changed: number; removed: number }>((resolve) => {
      finish = resolve
    })
    vi.mocked(sync).mockReturnValueOnce(run)
    let answered = false
    const pending = call(syncRoute.POST, 'POST', '/api/v1/integration/garmin/sync').then((r) => {
      answered = true
      return r
    })
    await vi.advanceTimersByTimeAsync(59_999)
    expect(answered).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    const r = await pending
    expect(r.status).toBe(202)
    expect(r.json).toEqual({ status: 'running' })
    // nothing here stopped the run: it is still the same promise, and it resolves as it would have
    finish({ changed: 90, removed: 0 })
    await expect(run).resolves.toEqual({ changed: 90, removed: 0 })
  })

  it('leaves a run that fails after the answer to the link, not to the process', async () => {
    await account()
    const unhandled: unknown[] = []
    const seen = (e: unknown) => unhandled.push(e)
    process.on('unhandledRejection', seen)
    try {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      let fail!: (e: unknown) => void
      const run = new Promise<{ changed: number; removed: number }>((_, reject) => {
        fail = reject
      })
      vi.mocked(sync).mockReturnValueOnce(run)
      const pending = call(syncRoute.POST, 'POST', '/api/v1/integration/garmin/sync')
      await vi.advanceTimersByTimeAsync(60_000)
      expect((await pending).status).toBe(202)
      fail(new HttpError(502, 'garmin_unreachable', 'Garmin did not answer that request'))
      await new Promise((resolve) => setImmediate(resolve))
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', seen)
    }
  })
})

describe('the today card', () => {
  it('refuses a date that is not a date', async () => {
    await account()
    const r = await call(todayRoute.GET, 'GET', '/api/v1/integration/garmin/today?date=2026-13-45')
    expect(r.status).toBe(400)
    expect(r.json.error.code).toBe('invalid_input')
  })

  it('answers the day and the activities of that day, and nothing of another day', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
    const id = await account()
    await linked(id)
    await db.insert(garminDays).values([
      {
        userId: id,
        date: TODAY,
        weightKg: 70.5,
        bodyFat: 18.25,
        muscleMassKg: 55.5,
        boneMassKg: 3.5,
        bodyWater: 55.25,
        visceralFat: 7.5,
        rhr: 48,
        steps: 9210,
        distanceM: 7420.5,
        activeKcal: 640,
        bmrKcal: 1510,
        intensityMinutes: 42,
        vo2Max: 51.5,
        sleep: { score: 82, qualifier: 'GOOD', durationSec: 28_800, deepSec: 5_400, lightSec: 15_300, remSec: 6_900, awakeSec: 1_200, avgHr: 52, avgSpO2: 96, avgRespiration: 14.5, restingHr: 48, avgOvernightHrv: 61, hrvStatus: 'BALANCED', bodyBatteryChange: 34 },
        hrv: { status: 'BALANCED', lastNightMs: 61, weeklyAvgMs: 58, lastNight5MinHighMs: 84, baseline: null },
        bodyBattery: { min: 22, max: 88, current: 61 },
        stress: { avg: 28, max: 71 },
        training: { vo2Max: 51.5, status: null, loadBalance: null },
      },
      { userId: id, date: YESTERDAY, steps: 4000 },
    ])
    await db.insert(garminActivities).values([
      { userId: id, activityId: 'b-run', date: TODAY, type: 'running', name: 'Morning run', minutes: 42, distanceM: 8100, kcal: 520, avgHr: 148, maxHr: 171 },
      { userId: id, activityId: 'a-strength', date: TODAY, type: 'strength_training', name: 'Push day', minutes: 55, sets: 14, volumeKg: 6200, lifts: [{ exercise: 'Barbell Bench Press', category: 'bench', e1rm: 92.5 }] },
      { userId: id, activityId: 'c-yesterday', date: YESTERDAY, type: 'walking', name: 'Walk', minutes: 20 },
    ])
    const r = await call(todayRoute.GET, 'GET', `/api/v1/integration/garmin/today?date=${TODAY}`)
    expect(r.status).toBe(200)
    expect(r.json).toEqual({
      linked: true,
      date: TODAY,
      day: {
        weightKg: 70.5,
        bodyFat: 18.25,
        muscleMassKg: 55.5,
        boneMassKg: 3.5,
        bodyWater: 55.25,
        visceralFat: 7.5,
        rhr: 48,
        steps: 9210,
        distanceM: 7420.5,
        activeKcal: 640,
        bmrKcal: 1510,
        intensityMinutes: 42,
        vo2Max: 51.5,
        sleep: { score: 82, qualifier: 'GOOD', durationSec: 28_800, deepSec: 5_400, lightSec: 15_300, remSec: 6_900, awakeSec: 1_200, avgHr: 52, avgSpO2: 96, avgRespiration: 14.5, restingHr: 48, avgOvernightHrv: 61, hrvStatus: 'BALANCED', bodyBatteryChange: 34 },
        hrv: { status: 'BALANCED', lastNightMs: 61, weeklyAvgMs: 58, lastNight5MinHighMs: 84, baseline: null },
        bodyBattery: { min: 22, max: 88, current: 61 },
        stress: { avg: 28, max: 71 },
        training: { vo2Max: 51.5, status: null, loadBalance: null },
      },
      activities: [
        { activityId: 'a-strength', type: 'strength_training', name: 'Push day', minutes: 55, distanceM: null, kcal: null, avgHr: null, maxHr: null, sets: 14, volumeKg: 6200, lifts: [{ exercise: 'Barbell Bench Press', category: 'bench', e1rm: 92.5 }] },
        { activityId: 'b-run', type: 'running', name: 'Morning run', minutes: 42, distanceM: 8100, kcal: 520, avgHr: 148, maxHr: 171, sets: null, volumeKg: null, lifts: null },
      ],
    })
  })

  it('orders the activities by the number in the id, not by its digits', async () => {
    const id = await account()
    await linked(id)
    await db.insert(garminActivities).values([
      { userId: id, activityId: '100', date: TODAY, name: 'Hundred' },
      { userId: id, activityId: '9', date: TODAY, name: 'Nine' },
      { userId: id, activityId: '10', date: TODAY, name: 'Ten' },
    ])
    const r = await call(todayRoute.GET, 'GET', `/api/v1/integration/garmin/today?date=${TODAY}`)
    expect(r.status).toBe(200)
    expect(r.json.activities.map((activity: { activityId: string }) => activity.activityId)).toEqual(['9', '10', '100'])
  })

  it('takes the server today when no date is asked for', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
    const id = await account()
    await linked(id)
    await db.insert(garminDays).values({ userId: id, date: TODAY, steps: 100 })
    const r = await call(todayRoute.GET, 'GET', '/api/v1/integration/garmin/today')
    expect(r.status).toBe(200)
    expect(r.json.date).toBe(TODAY)
    expect(r.json.day.steps).toBe(100)
  })

  it('answers an empty day without a link', async () => {
    await account()
    const r = await call(todayRoute.GET, 'GET', `/api/v1/integration/garmin/today?date=${TODAY}`)
    expect(r.status).toBe(200)
    expect(r.json).toEqual({ linked: false, date: TODAY, day: null, activities: [] })
  })

  it('answers a linked account that has nothing for the day asked for', async () => {
    const id = await account()
    await linked(id)
    await db.insert(garminDays).values({ userId: id, date: YESTERDAY, steps: 4000 })
    const r = await call(todayRoute.GET, 'GET', `/api/v1/integration/garmin/today?date=${TODAY}`)
    expect(r.status).toBe(200)
    expect(r.json).toEqual({ linked: true, date: TODAY, day: null, activities: [] })
  })
})

describe('the body composition range', () => {
  it('refuses a range that runs backwards', async () => {
    await account()
    const r = await call(bodyRoute.GET, 'GET', '/api/v1/integration/garmin/body?from=2026-12-24&to=2026-12-01')
    expect(r.status).toBe(400)
    expect(r.json.error.code).toBe('invalid_range')
  })

  it('answers the days of the range, newest last', async () => {
    const id = await account()
    await linked(id)
    await db.insert(garminDays).values([
      { userId: id, date: '2026-12-20', weightKg: 70.5, bodyFat: 18.25 },
      { userId: id, date: '2026-12-10', weightKg: 71, muscleMassKg: 55.5 },
      { userId: id, date: '2026-12-31', weightKg: 69.5 },
    ])
    const r = await call(bodyRoute.GET, 'GET', '/api/v1/integration/garmin/body?from=2026-12-01&to=2026-12-24')
    expect(r.status).toBe(200)
    expect(r.json).toEqual({
      linked: true,
      days: [
        { date: '2026-12-10', weightKg: 71, bodyFat: null, muscleMassKg: 55.5, boneMassKg: null, bodyWater: null, visceralFat: null },
        { date: '2026-12-20', weightKg: 70.5, bodyFat: 18.25, muscleMassKg: null, boneMassKg: null, bodyWater: null, visceralFat: null },
      ],
    })
  })

  it('leaves out a day that carries nothing from the scale', async () => {
    const id = await account()
    await linked(id)
    await db.insert(garminDays).values([
      { userId: id, date: '2026-12-15', steps: 8000, rhr: 51 },
      { userId: id, date: '2026-12-18', bodyWater: 55.25 },
      { userId: id, date: '2026-12-20', weightKg: 70.5 },
    ])
    const r = await call(bodyRoute.GET, 'GET', '/api/v1/integration/garmin/body?from=2026-12-01&to=2026-12-24')
    expect(r.status).toBe(200)
    expect(r.json).toEqual({
      linked: true,
      days: [
        { date: '2026-12-18', weightKg: null, bodyFat: null, muscleMassKg: null, boneMassKg: null, bodyWater: 55.25, visceralFat: null },
        { date: '2026-12-20', weightKg: 70.5, bodyFat: null, muscleMassKg: null, boneMassKg: null, bodyWater: null, visceralFat: null },
      ],
    })
  })

  it('answers nothing at all without a link', async () => {
    await account()
    const r = await call(bodyRoute.GET, 'GET', '/api/v1/integration/garmin/body?from=2026-12-01&to=2026-12-24')
    expect(r.status).toBe(200)
    expect(r.json).toEqual({ linked: false, days: [] })
  })
})
