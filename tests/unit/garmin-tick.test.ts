// The background tick: every linked account whose session still works is offered a sync, one after
// the other, and an account that fails does not keep the others from being read. The sync itself is
// handed in, so nothing here reaches Garmin. Every test runs against a real in-memory Postgres.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { Db } from '@/db'
import { garminLinks, users } from '@/db/schema'
import { garminSecret, sealSession, type GarminSession } from '@/modules/integration/garmin/session'
import { garminTick } from '@/modules/integration/garmin/sync'
import { freshDb } from '../helpers'

const SESSION: GarminSession = { diToken: 'di-access-value', diRefreshToken: 'di-refresh-value', diClientId: 'GARMIN_CONNECT_MOBILE_ANDROID_DI_2025Q2' }

let h: Awaited<ReturnType<typeof freshDb>>
let db: Db

beforeAll(async () => {
  h = await freshDb()
  db = h.db
})
afterAll(() => h.close())

/** A fresh account per test, so no test sees another one's rows. */
async function account(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({ email: `garmin-tick-${crypto.randomUUID()}@example.test`, displayName: 'G', settings: { mealSlots: [], photoRetentionDays: 0, aiPhotoConsent: false, showMicronutrients: [] } })
    .returning()
  return u.id
}

async function linked(id: string, over: Partial<typeof garminLinks.$inferInsert> = {}) {
  await db.insert(garminLinks).values({ userId: id, sessionCipher: sealSession(await garminSecret(db), SESSION, id), ...over })
}

describe('garminTick', () => {
  it('offers a sync to each linked account and goes on when one fails', async () => {
    const first = await account()
    const second = await account()
    const refused = await account()
    await linked(first)
    await linked(second)
    await linked(refused, { needsReauth: true })

    const asked: string[] = []
    // whichever account comes first is the one that fails, so the others are only reached because a
    // failure does not end the tick
    await garminTick(db, async (given, userId) => {
      expect(given).toBe(db)
      asked.push(userId)
      if (asked.length === 1) throw new Error('Garmin did not answer')
    })

    expect(asked).toHaveLength(2)
    expect(asked).toContain(first)
    expect(asked).toContain(second)
    expect(asked).not.toContain(refused)
  })
})
