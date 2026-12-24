// The merged training route: what it answers for an openGym account and for a Garmin one, the range
// it refuses, and that it never waits for a sync. Every request goes through a mocked `withUser`
// that hands the handler a real in-memory Postgres; both `syncIfStale`s are fakes, so nothing here
// talks to openGym or to Garmin.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Db } from '@/db'
import { garminActivities, garminLinks, opengymLinks, users } from '@/db/schema'
import * as opengym from '@/modules/integration/opengym'
import * as garminSync from '@/modules/integration/garmin/sync'
import { GET } from '@/app/api/v1/integration/training/route'
import { call, freshDb } from '../helpers'

const ctx = vi.hoisted(() => ({ db: null as unknown as Db, user: { id: '' } }))
vi.mock('@/server/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/api')>()
  return { ...actual, withUser: async () => ({ db: ctx.db, user: ctx.user }) }
})
vi.mock('@/modules/integration/opengym', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/modules/integration/opengym')>()
  return { ...actual, syncIfStale: vi.fn(actual.syncIfStale) }
})
vi.mock('@/modules/integration/garmin/sync', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/modules/integration/garmin/sync')>()
  return { ...actual, syncIfStale: vi.fn(actual.syncIfStale) }
})

const RANGE = '/api/v1/integration/training?from=2026-12-01&to=2026-12-31'
const PULL = { d: '2026-12-21', name: 'Pull', minutes: 45, sets: 10, prs: 1 }

let h: Awaited<ReturnType<typeof freshDb>>
let db: Db

beforeAll(async () => {
  h = await freshDb()
  db = h.db
  ctx.db = db
})
afterAll(() => h.close())
// no test starts a real sync: a link with no last sync would send one, and the answer must not depend on it
beforeEach(() => {
  vi.mocked(opengym.syncIfStale).mockResolvedValue(undefined)
  vi.mocked(garminSync.syncIfStale).mockResolvedValue(undefined)
})
afterEach(() => {
  vi.mocked(opengym.syncIfStale).mockReset()
  vi.mocked(garminSync.syncIfStale).mockReset()
})

/** A fresh account per test, and the one the mocked `withUser` answers for: no test sees another's rows. */
async function account(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({ email: `garmin-training-route-${crypto.randomUUID()}@example.test`, displayName: 'G', settings: { mealSlots: [], photoRetentionDays: 0, aiPhotoConsent: false, showMicronutrients: [] } })
    .returning()
  ctx.user = { id: u.id }
  return u.id
}

async function openGymLinked(userId: string, workouts: typeof PULL[], plan: Record<string, string> = {}) {
  await db.insert(opengymLinks).values({ userId, baseUrl: 'https://gym.example.test', token: 'tok', workouts, plan })
}

/** The route's answer, or a failure when it takes longer than two seconds: a route that waits for a sync must not pass. */
async function answerWithin(path: string) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      call(GET, 'GET', path),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('the route waited for a sync')), 2000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

describe('GET /api/v1/integration/training', () => {
  it('answers openGym\'s own view while no Garmin account is linked', async () => {
    const id = await account()
    await openGymLinked(id, [PULL], { '2026-12-22': 'Legs' })

    const r = await call(GET, 'GET', RANGE)
    expect(r.status).toBe(200)
    expect(r.json).toEqual({ linked: true, source: 'opengym', workouts: [PULL], plan: { '2026-12-22': 'Legs' } })
  })

  it('answers Garmin\'s activities while a Garmin account is linked', async () => {
    const id = await account()
    await db.insert(garminLinks).values({ userId: id, sessionCipher: 'sealed', displayName: 'a1b2c3d4-e5f6-7890' })
    await db.insert(garminActivities).values({
      userId: id,
      activityId: '1001',
      date: '2026-12-20',
      type: 'strength_training',
      name: 'Push',
      minutes: 60,
      sets: 12,
      volumeKg: 4321.5,
      lifts: [{ exercise: 'BARBELL_BENCH_PRESS', category: 'BENCH_PRESS', e1rm: 100 }],
    })
    await openGymLinked(id, [PULL], { '2026-12-22': 'Legs' })

    const r = await call(GET, 'GET', RANGE)
    expect(r.status).toBe(200)
    expect(r.json.linked).toBe(true)
    expect(r.json.source).toBe('garmin')
    expect(r.json.workouts).toEqual([
      { d: '2026-12-20', name: 'Push', minutes: 60, sets: 12, prs: 0, volumeKg: 4321.5, lifts: [{ id: 'bench', key: 'bench', name: null, e1rm: 100 }] },
      PULL,
    ])
    expect(r.json.plan).toEqual({ '2026-12-22': 'Legs' })
  })

  it('refuses a range that runs backwards', async () => {
    await account()
    const r = await call(GET, 'GET', '/api/v1/integration/training?from=2026-12-31&to=2026-12-01')
    expect(r.status).toBe(400)
    expect(r.json.error.code).toBe('invalid_range')
  })

  it('does not wait for a sync that never finishes', async () => {
    const id = await account()
    await openGymLinked(id, [PULL])
    const never = () => new Promise<void>(() => {})
    vi.mocked(opengym.syncIfStale).mockImplementation(never)
    vi.mocked(garminSync.syncIfStale).mockImplementation(never)

    const r = await answerWithin(RANGE)
    expect(r.status).toBe(200)
    expect(r.json.workouts).toEqual([PULL])
    // both were started, and the answer came without either of them finishing
    expect(vi.mocked(opengym.syncIfStale)).toHaveBeenCalledWith(db, id)
    expect(vi.mocked(garminSync.syncIfStale)).toHaveBeenCalledWith(db, id)
  })
})
