// The merged training view every surface reads: Garmin's activities while a Garmin account is
// linked, openGym's workouts for the days Garmin has nothing for, and openGym's plan. Every test
// runs against a real in-memory Postgres and touches no network.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Db } from '@/db'
import { garminActivities, garminLinks, opengymLinks, users, type OpenGymWorkout } from '@/db/schema'
import { liftTrends } from '@/lib/training'
import { training } from '@/modules/integration/opengym'
import { trainingView, type TrainingView } from '@/modules/integration/training'
import { dayTargetsResolver } from '@/modules/account/dayTargets'
import { ApiError, type ApiState } from '@/lib/client/api'
import { trainingLabel, trainingOf } from '@/lib/client/training'
import { freshDb } from '../helpers'

const FROM = '2026-12-01'
const TO = '2026-12-31'
const TODAY = '2026-12-24'

const shift = (iso: string, n: number) => new Date(Date.parse(iso + 'T12:00:00Z') + n * 86_400_000).toISOString().slice(0, 10)
/** The weekday asked for, six to twelve days ahead: inside the two-week plan (which starts a day early) whatever the hour of the run. */
function ahead(today: string, weekday: number): string {
  for (let i = 6; i < 13; i++) {
    const date = shift(today, i)
    if (new Date(date + 'T12:00:00Z').getUTCDay() === weekday) return date
  }
  throw new Error('no such weekday ahead')
}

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
  // every date relative to today: a fixed one would leave the 400 days the days trained are read from
  const today = new Date().toISOString().slice(0, 10)
  const garminDay = shift(today, -3)
  const ogDay = shift(today, -2)
  const planDay = shift(today, -1)
  const restDay = today
  /** Before the plan's two weeks and without a Garmin activity: a rest day. */
  const outside = shift(today, -30)
  const conf = { enabled: true, source: 'opengym' as const, weekdays: [1], extraKcal: 200 }
  const plan = { [planDay]: 'Legs', [restDay]: 'rest' }
  const ogWorkouts: OpenGymWorkout[] = [{ d: ogDay, name: 'Pull', minutes: 45, sets: 10, prs: 0 }]

  const trainingOn = async (u: typeof users.$inferSelect, date: string) => (await dayTargetsResolver(db, u))({ energy: 2500 }, date).training

  it('follows the days Garmin recorded while a Garmin account is linked', async () => {
    const u = await account({ dayTargets: conf })
    await garminLinked(u.id)
    await db.insert(garminActivities).values({ userId: u.id, activityId: '1001', date: garminDay, type: 'running', name: 'Run', minutes: 30 })
    await openGymLinked(u.id, ogWorkouts, plan)

    expect(await trainingOn(u, garminDay)).toBe(true) // Garmin's activity
    expect(await trainingOn(u, ogDay)).toBe(false) // openGym's workout is ignored
    expect(await trainingOn(u, planDay)).toBe(true) // the plan still comes from openGym
    expect(await trainingOn(u, restDay)).toBe(false)
  })

  it('follows Garmin without an openGym account, and openGym without a Garmin one', async () => {
    const garminOnly = await account({ dayTargets: conf })
    await garminLinked(garminOnly.id)
    await db.insert(garminActivities).values({ userId: garminOnly.id, activityId: '1001', date: garminDay, type: 'running', name: 'Run', minutes: 30 })
    expect(await trainingOn(garminOnly, garminDay)).toBe(true)
    expect(await trainingOn(garminOnly, outside)).toBe(false) // a day Garmin did not record

    const openGymOnly = await account({ dayTargets: conf })
    await openGymLinked(openGymOnly.id, ogWorkouts, plan)
    expect(await trainingOn(openGymOnly, ogDay)).toBe(true)
    expect(await trainingOn(openGymOnly, garminDay)).toBe(false)
  })

  it('answers for a client a day behind: the server\'s yesterday is inside the plan and the read', async () => {
    const yesterday = shift(today, -1)
    const weekday = new Date(yesterday + 'T12:00:00Z').getUTCDay()
    // an activity of the person's own today, which west of UTC the server still calls yesterday
    const withActivity = await account({ dayTargets: conf })
    await garminLinked(withActivity.id)
    await db.insert(garminActivities).values({ userId: withActivity.id, activityId: '1', date: yesterday, type: 'running', name: 'Run', minutes: 30 })
    expect(await trainingOn(withActivity, yesterday)).toBe(true)
    // and the schedule reaches that day as well, with nothing recorded on it
    const withPlan = await account({ dayTargets: { ...conf, weekdays: [weekday] } })
    await garminLinked(withPlan.id)
    expect(await trainingOn(withPlan, yesterday)).toBe(true)
  })

  it('reads the days trained from the last 400 days only', async () => {
    const u = await account({ dayTargets: conf })
    await garminLinked(u.id)
    const older = shift(today, -500)
    const recent = shift(today, -30)
    await db.insert(garminActivities).values([
      { userId: u.id, activityId: '1', date: older, type: 'running', name: 'Run', minutes: 30 },
      { userId: u.id, activityId: '2', date: recent, type: 'running', name: 'Run', minutes: 30 },
      { userId: u.id, activityId: '3', date: recent, type: 'strength_training', name: 'Push', minutes: 60 },
    ])
    expect(await trainingOn(u, older)).toBe(false) // before the history a sync keeps
    expect(await trainingOn(u, recent)).toBe(true) // two activities on one day are that one day
  })

  it('keeps the fixed weekdays for the days ahead when there is no openGym account to plan them', async () => {
    const u = await account({ dayTargets: { enabled: true, source: 'opengym', weekdays: [1, 3, 5], extraKcal: 200 } })
    await garminLinked(u.id)
    const past = shift(today, -7)
    await db.insert(garminActivities).values({ userId: u.id, activityId: '1001', date: past, type: 'running', name: 'Run', minutes: 30 })

    const resolve = await dayTargetsResolver(db, u)
    const base = { energy: 2500, protein: 170, carbohydrate: 280, fat: 80 }
    const train = { targets: { energy: 2700, protein: 170, carbohydrate: 330, fat: 80 }, delta: 200, training: true, swapped: false }
    // a day Garmin recorded is a training day, whatever the weekday says
    expect(resolve(base, past)).toEqual(train)
    // the days ahead follow the fixed weekdays: three a week, so a rest day gives 150 back
    expect(resolve(base, ahead(today, 1))).toEqual(train)
    expect(resolve(base, ahead(today, 2))).toEqual({ targets: { energy: 2350, protein: 170, carbohydrate: 243, fat: 80 }, delta: -150, training: false, swapped: false })
  })
})

describe('what a screen shows of the training view', () => {
  const empty = { linked: false, source: null, workouts: [], plan: {} }
  const state = (over: Partial<ApiState<TrainingView>> = {}): ApiState<TrainingView> => ({ data: undefined, error: null, loading: false, reload: async () => {}, setData: () => {}, ...over })

  it('shows no training when the route is not there: the on-phone build answers 404', () => {
    expect(trainingOf(state({ error: new ApiError(404, 'not_found', 'No such route') }))).toEqual(empty)
    // while the answer is on its way, and after any other failure, there is nothing to show either
    expect(trainingOf(state({ loading: true }))).toEqual(empty)
    expect(trainingOf(state({ error: new ApiError(0, 'offline', 'offline') }))).toEqual(empty)
  })

  it('shows what came back when the route answered', () => {
    const view: TrainingView = { linked: true, source: 'garmin', workouts: [{ d: '2026-12-20', name: 'Push', minutes: 60, sets: 12, prs: 0 }], plan: {} }
    expect(trainingOf(state({ data: view }))).toBe(view)
  })

  it('names a day with several activities by the first and how many more, always as a string', () => {
    expect(trainingLabel([])).toBe('')
    expect(trainingLabel([{ name: 'Push' }])).toBe('Push')
    expect(trainingLabel([{ name: 'Push' }, { name: 'Morning run' }])).toBe('Push +1')
    expect(trainingLabel([{ name: 'Push' }, { name: 'Morning run' }, { name: 'Ride' }])).toBe('Push +2')
  })
})
