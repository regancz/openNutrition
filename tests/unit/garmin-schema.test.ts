// The Garmin tables exist after the migrations and keep one row per (user, date) and per (user, activity).
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb } from '@/db'
import { bodyWeights, garminActivities, garminDays, garminLinks, users } from '@/db/schema'

let h: Awaited<ReturnType<typeof createDb>>
let userId: string

beforeAll(async () => {
  h = await createDb('pglite:memory')
  const [u] = await h.db
    .insert(users)
    .values({ email: 'garmin@example.test', displayName: 'G', settings: { mealSlots: [], photoRetentionDays: 0, aiPhotoConsent: false, showMicronutrients: [] } })
    .returning()
  userId = u.id
})
afterAll(() => h.close())

describe('garmin schema', () => {
  it('keeps a link, a day and an activity', async () => {
    const [link] = await h.db.insert(garminLinks).values({ userId, sessionCipher: 'sealed' }).returning()
    expect(link.region).toBe('intl')
    expect(link.imported).toBe(0)
    expect(link.needsReauth).toBe(false)
    expect(link.lastSyncAt).toBeNull()

    const [day] = await h.db
      .insert(garminDays)
      .values({ userId, date: '2026-12-24', weightKg: 81.4, bodyFat: 15.2, rhr: 52, steps: 9204, sleep: { score: 82, qualifier: 'GOOD', durationSec: 27_000, deepSec: 5_400, lightSec: 15_000, remSec: 6_000, awakeSec: 600, avgHr: 55, avgSpO2: 96, avgRespiration: 14.5, restingHr: 52, avgOvernightHrv: 48, hrvStatus: 'BALANCED', bodyBatteryChange: 18 }, hrv: { status: 'BALANCED', lastNightMs: 48, weeklyAvgMs: 45, lastNight5MinHighMs: 80, baseline: { lowUpper: 30, balancedLow: 38, balancedUpper: 60 } } })
      .returning()
    expect(day.weightKg).toBe(81.4)
    expect(day.sleep?.qualifier).toBe('GOOD')
    expect(day.hrv?.baseline).toEqual({ lowUpper: 30, balancedLow: 38, balancedUpper: 60 })
    expect(day.bodyBattery).toBeNull()

    const [activity] = await h.db
      .insert(garminActivities)
      .values({ userId, activityId: '1234567890', date: '2026-12-24', type: 'strength_training', name: 'Push', minutes: 55, kcal: 420, avgHr: 118, maxHr: 151, sets: 14, volumeKg: 5_420, lifts: [{ exercise: 'Bench Press', category: 'BENCH_PRESS', e1rm: 100 }] })
      .returning()
    expect(activity.activityId).toBe('1234567890')
    expect(activity.lifts).toEqual([{ exercise: 'Bench Press', category: 'BENCH_PRESS', e1rm: 100 }])

    const [weight] = await h.db.insert(bodyWeights).values({ userId, date: '2026-12-24', weightKg: 81.4, source: 'garmin' }).returning()
    expect(weight.source).toBe('garmin')
  })

  it('has one day per user and date', async () => {
    await expect(h.db.insert(garminDays).values({ userId, date: '2026-12-24', steps: 1 })).rejects.toThrow()
  })
})
