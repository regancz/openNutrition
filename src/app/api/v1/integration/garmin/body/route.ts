// The scale's body composition over a range, for the row that sits beside the tape measurements:
// the weigh-in columns garmin_days holds for those days, newest last. Read-only.
import { and, asc, eq, gte, isNotNull, lte, or } from 'drizzle-orm'
import { garminDays, garminLinks } from '@/db/schema'
import { parseRange } from '@/modules/analytics/service'
import { withUser } from '@/server/api'
import { json, route } from '@/server/http'

// a day Garmin filled in with steps and nothing from the scale is not body composition: it stays out
const weighed = or(
  isNotNull(garminDays.weightKg),
  isNotNull(garminDays.bodyFat),
  isNotNull(garminDays.muscleMassKg),
  isNotNull(garminDays.boneMassKg),
  isNotNull(garminDays.bodyWater),
  isNotNull(garminDays.visceralFat),
)

export const GET = route(async (req) => {
  const { db, user } = await withUser(req)
  const { from, to } = parseRange(new URL(req.url).searchParams)
  const [link] = await db.select({ userId: garminLinks.userId }).from(garminLinks).where(eq(garminLinks.userId, user.id))
  if (!link) return json({ linked: false, days: [] })
  const days = await db
    .select({
      date: garminDays.date,
      weightKg: garminDays.weightKg,
      bodyFat: garminDays.bodyFat,
      muscleMassKg: garminDays.muscleMassKg,
      boneMassKg: garminDays.boneMassKg,
      bodyWater: garminDays.bodyWater,
      visceralFat: garminDays.visceralFat,
    })
    .from(garminDays)
    .where(and(eq(garminDays.userId, user.id), gte(garminDays.date, from), lte(garminDays.date, to), weighed))
    .orderBy(asc(garminDays.date))
  return json({ linked: true, days })
})
