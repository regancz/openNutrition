// The merged training view every surface reads: Garmin's activities while a Garmin account is
// linked, openGym's workouts for the days Garmin has nothing for, and openGym's plan. Every test
// runs against a real in-memory Postgres and touches no network.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Db } from '@/db'
import { garminActivities, garminLinks, opengymLinks, users, type OpenGymWorkout } from '@/db/schema'
import { liftTrends } from '@/lib/training'
import { training } from '@/modules/integration/opengym'
import { trainingView } from '@/modules/integration/training'
import { dayTargetsResolver } from '@/modules/account/dayTargets'
import { freshDb } from '../helpers'

const FROM = '2026-12-01'
const TO = '2026-12-31'
const TODAY = '2026-12-24'

let h: Awaited<ReturnType<typeof freshDb>>
let db: Db

beforeAll(async () => {
  h = await freshDb()
  db = h.db
})
afterAll(() => h.close())

/** A fresh account per test, so no test sees another one's rows. */
async function account(settings: Partial<typeof users.$inferInsert['settings']> = {}) {
  const [u] = await db
    .insert(users)
    .values({
      email: `garmin-training-${crypto.randomUUID()}@example.test`,
      displayName: 'G',
      settings: { mealSlots: [], photoRetentionDays: 0, aiPhotoConsent: false, showMicronutrients: [], ...settings },
    })
    .returning()
  return u
}

async function garminLinked(userId: string) {
  await db.insert(garminLinks).values({ userId, sessionCipher: 'sealed', displayName: 'a1b2c3d4-e5f6-7890' })
}

async function openGymLinked(userId: string, workouts: OpenGymWorkout[], plan: Record<string, string> = {}) {
  await db.insert(opengymLinks).values({ userId, baseUrl: 'https://gym.example.test', token: 'tok', workouts, plan })
}

describe('the training view', () => {
  it('reads Garmin activities first, and openGym for the days Garmin has nothing for', async () => {
    const u = await account()
    await garminLinked(u.id)
    await db.insert(garminActivities).values([
      { userId: u.id, activityId: '1001', date: '2026-12-20', type: 'strength_training', name: 'Push', minutes: 60, sets: 12, volumeKg: 4321.5, lifts: [{ exercise: 'BARBELL_BENCH_PRESS', category: 'BENCH_PRESS', e1rm: 100 }] },
      { userId: u.id, activityId: '1002', date: '2026-12-20', type: 'running', name: 'Morning run', minutes: 30 },
    ])
    await openGymLinked(u.id, [{ d: '2026-12-21', name: 'Pull', minutes: 45, sets: 10, prs: 1 }], { '2026-12-22': 'Legs' })

    const view = await trainingView(db, u.id, FROM, TO)
    expect(view.linked).toBe(true)
    expect(view.source).toBe('garmin')
    expect(view.plan).toEqual({ '2026-12-22': 'Legs' })
    // a Garmin activity has no end time, no records and no sets unless it is a strength session
    expect(view.workouts).toEqual([
      { d: '2026-12-20', name: 'Push', minutes: 60, sets: 12, prs: 0, volumeKg: 4321.5, lifts: [{ id: 'bench', key: 'bench', name: null, e1rm: 100 }] },
      { d: '2026-12-20', name: 'Morning run', minutes: 30, sets: 0, prs: 0 },
      { d: '2026-12-21', name: 'Pull', minutes: 45, sets: 10, prs: 1 },
    ])
  })

  it('keeps openGym only where Garmin recorded nothing that day', async () => {
    const u = await account()
    await garminLinked(u.id)
    await db.insert(garminActivities).values({ userId: u.id, activityId: '1001', date: '2026-12-20', type: 'strength_training', name: 'Push', minutes: 60 })
    await openGymLinked(u.id, [
      { d: '2026-12-20', name: 'Legs', minutes: 50, sets: 9, prs: 0 },
      { d: '2026-12-21', name: 'Pull', minutes: 45, sets: 10, prs: 1 },
    ])

    const view = await trainingView(db, u.id, FROM, TO)
    expect(view.workouts.map((w) => [w.d, w.name])).toEqual([
      ['2026-12-20', 'Push'],
      ['2026-12-21', 'Pull'],
    ])
  })

  it('is openGym alone, unchanged, when only openGym is linked', async () => {
    const u = await account()
    await openGymLinked(
      u.id,
      [{ d: '2026-12-21', name: 'Pull', minutes: 45, sets: 10, prs: 1, volumeKg: 5200, lifts: [{ id: '0025', key: 'bench', name: null, e1rm: 100 }], endMs: 1_795_000_000_000 }],
      { '2026-12-22': 'Legs' },
    )
    const og = await training(db, u.id, FROM, TO)
    expect(await trainingView(db, u.id, FROM, TO)).toEqual({ ...og, source: 'opengym' })

    const none = await account()
    expect(await trainingView(db, none.id, FROM, TO)).toEqual({ linked: false, source: null, workouts: [], plan: {} })
  })

  it('makes one lift of the two sources, so one trend comes out', async () => {
    const u = await account()
    await garminLinked(u.id)
    // 2026-12-05 falls in the three weeks before the last fourteen days, 2026-12-20 inside them
    await db.insert(garminActivities).values({
      userId: u.id,
      activityId: '1001',
      date: '2026-12-05',
      type: 'strength_training',
      name: 'Push',
      minutes: 60,
      sets: 10,
      lifts: [{ exercise: 'BARBELL_BENCH_PRESS', category: 'BENCH_PRESS', e1rm: 100 }],
    })
    await openGymLinked(u.id, [{ d: '2026-12-20', name: 'Push', minutes: 55, sets: 9, prs: 0, lifts: [{ id: '0025', key: 'bench', name: null, e1rm: 105 }] }])

    const view = await trainingView(db, u.id, FROM, TO)
    expect(view.workouts.flatMap((w) => w.lifts ?? []).map((l) => l.id)).toEqual(['bench', 'bench'])
    expect(liftTrends(view.workouts, TODAY)).toEqual([{ id: 'bench', key: 'bench', name: null, before: 100, now: 105, pct: 5 }])
  })

  it('names an exercise neither source knows by the person\'s own name', async () => {
    const u = await account()
    await garminLinked(u.id)
    await db.insert(garminActivities).values({
      userId: u.id,
      activityId: '1001',
      date: '2026-12-20',
      type: 'strength_training',
      name: 'Push',
      minutes: 60,
      sets: 10,
      lifts: [{ exercise: 'CABLE_FLY', category: 'BENCH_PRESS', e1rm: 60 }],
    })
    await openGymLinked(u.id, [{ d: '2026-12-21', name: 'Pull', minutes: 45, sets: 10, prs: 0, lifts: [{ id: 'c1', key: null, name: 'Cable fly', e1rm: 62 }] }])

    const view = await trainingView(db, u.id, FROM, TO)
    expect(view.workouts.flatMap((w) => w.lifts ?? [])).toEqual([
      { id: 'name:cable_fly', key: null, name: 'CABLE_FLY', e1rm: 60 },
      { id: 'name:cable fly', key: null, name: 'Cable fly', e1rm: 62 },
    ])
  })
})

describe('training-day targets', () => {
  const conf = { enabled: true, source: 'opengym' as const, weekdays: [1], extraKcal: 200 }
  const plan = { '2026-12-22': 'Legs', '2026-12-23': 'rest' }
  const ogWorkouts: OpenGymWorkout[] = [{ d: '2026-12-21', name: 'Pull', minutes: 45, sets: 10, prs: 0 }]

  const trainingOn = async (u: typeof users.$inferSelect, date: string) => (await dayTargetsResolver(db, u))({ energy: 2500 }, date).training

  it('follows the days Garmin recorded while a Garmin account is linked', async () => {
    const u = await account({ dayTargets: conf })
    await garminLinked(u.id)
    await db.insert(garminActivities).values({ userId: u.id, activityId: '1001', date: '2026-12-20', type: 'running', name: 'Run', minutes: 30 })
    await openGymLinked(u.id, ogWorkouts, plan)

    expect(await trainingOn(u, '2026-12-20')).toBe(true) // Garmin's activity
    expect(await trainingOn(u, '2026-12-21')).toBe(false) // openGym's workout is ignored
    expect(await trainingOn(u, '2026-12-22')).toBe(true) // the plan still comes from openGym
    expect(await trainingOn(u, '2026-12-23')).toBe(false)
  })

  it('follows Garmin without an openGym account, and openGym without a Garmin one', async () => {
    const garminOnly = await account({ dayTargets: conf })
    await garminLinked(garminOnly.id)
    await db.insert(garminActivities).values({ userId: garminOnly.id, activityId: '1001', date: '2026-12-20', type: 'running', name: 'Run', minutes: 30 })
    expect(await trainingOn(garminOnly, '2026-12-20')).toBe(true)
    expect(await trainingOn(garminOnly, '2026-12-22')).toBe(false) // no plan without openGym

    const openGymOnly = await account({ dayTargets: conf })
    await openGymLinked(openGymOnly.id, ogWorkouts, plan)
    expect(await trainingOn(openGymOnly, '2026-12-21')).toBe(true)
    expect(await trainingOn(openGymOnly, '2026-12-20')).toBe(false)
  })
})
