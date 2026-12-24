// What the Today card shows: the day's own numbers out of garmin_days and the activities Garmin
// recorded for it. Read-only, and nothing here starts a sync.
import { and, asc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { garminActivities, garminDays, garminLinks } from '@/db/schema'
import { withUser } from '@/server/api'
import { json, query, route } from '@/server/http'
import { clientToday } from '@/server/today'

// a date that is not a date is refused, rather than quietly answered with another day
const day = z.object({ date: z.iso.date().optional() })

export const GET = route(async (req) => {
  const { db, user } = await withUser(req)
  const { date } = query(req, day)
  // no date asked for: the server's own today, which is what the card falls back to
  const today = date ?? clientToday(null)
  const [link] = await db.select({ userId: garminLinks.userId }).from(garminLinks).where(eq(garminLinks.userId, user.id))
  if (!link) return json({ linked: false, date: today, day: null, activities: [] })
  const [row] = await db
    .select({
      weightKg: garminDays.weightKg,
      bodyFat: garminDays.bodyFat,
      muscleMassKg: garminDays.muscleMassKg,
      boneMassKg: garminDays.boneMassKg,
      bodyWater: garminDays.bodyWater,
      visceralFat: garminDays.visceralFat,
      rhr: garminDays.rhr,
      steps: garminDays.steps,
      distanceM: garminDays.distanceM,
      activeKcal: garminDays.activeKcal,
      bmrKcal: garminDays.bmrKcal,
      intensityMinutes: garminDays.intensityMinutes,
      vo2Max: garminDays.vo2Max,
      sleep: garminDays.sleep,
      hrv: garminDays.hrv,
      bodyBattery: garminDays.bodyBattery,
      stress: garminDays.stress,
      training: garminDays.training,
    })
    .from(garminDays)
    .where(and(eq(garminDays.userId, user.id), eq(garminDays.date, today)))
  // the sets as Garmin sent them stay here: the card reads the parsed totals, not the raw payload
  const activities = await db
    .select({
      activityId: garminActivities.activityId,
      type: garminActivities.type,
      name: garminActivities.name,
      minutes: garminActivities.minutes,
      distanceM: garminActivities.distanceM,
      kcal: garminActivities.kcal,
      avgHr: garminActivities.avgHr,
      maxHr: garminActivities.maxHr,
      sets: garminActivities.sets,
      volumeKg: garminActivities.volumeKg,
      lifts: garminActivities.lifts,
    })
    .from(garminActivities)
    .where(and(eq(garminActivities.userId, user.id), eq(garminActivities.date, today)))
    .orderBy(asc(garminActivities.activityId))
  // Garmin's ids are numbers that grow with time, so read as numbers they order the day the way it
  // happened; read as text a 9-digit id would come after an 11-digit one. Ids that are not all digits
  // keep the order the database gave.
  if (activities.every((activity) => /^\d+$/.test(activity.activityId)))
    activities.sort((a, b) => {
      const x = BigInt(a.activityId)
      const y = BigInt(b.activityId)
      return x < y ? -1 : x > y ? 1 : 0
    })
  return json({ linked: true, date: today, day: row ?? null, activities })
})
