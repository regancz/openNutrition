// The training every surface reads. While a Garmin account is linked, Garmin's activities are the
// training: openGym's workouts fill in only the days Garmin recorded nothing for, and openGym's plan
// stays the plan. Without a Garmin link the view is openGym's own, unchanged. One lift is one entry
// however the two sources name it: a lift either of them recognises is tracked under its LIFTS key,
// any other under the name the person gave it. Nothing here changes a target or starts a sync.
import { and, asc, eq, gte, lte } from 'drizzle-orm'
import type { Db } from '@/db'
import { garminActivities, garminLinks, type GarminLift, type OpenGymWorkout } from '@/db/schema'
import { LIFTS, type LiftBest } from '@/lib/training'
import { liftKeyFor } from './garmin/lifts'
import { training as openGymTraining } from './opengym'

export interface TrainingView {
  /** a Garmin or an openGym account is linked */
  linked: boolean
  /** whose workouts these are: Garmin while it is linked, else openGym, else nobody */
  source: 'garmin' | 'opengym' | null
  workouts: OpenGymWorkout[]
  /** openGym's plan for the coming days; empty without an openGym link */
  plan: Record<string, string>
}

type ActivityRow = Pick<typeof garminActivities.$inferSelect, 'activityId' | 'date' | 'name' | 'minutes' | 'sets' | 'volumeKg' | 'lifts'>

/** One of Garmin's lifts under the id every source shares: its LIFTS key, or Garmin's own name for it. */
function garminLift(lift: GarminLift): LiftBest {
  const key = liftKeyFor(lift.exercise)
  if (key) return { id: key, key, name: null, e1rm: lift.e1rm }
  return { id: 'name:' + lift.exercise.toLowerCase(), key: null, name: lift.exercise, e1rm: lift.e1rm }
}

/**
 * One of openGym's lifts under that same id. A lift it recognises is keyed by LIFTS; any other by the
 * name the person gave the exercise (an openGym sync only keeps a lift that has one or the other).
 */
function openGymLift(lift: LiftBest): LiftBest {
  // LIFTS is a plain object literal, so `toString` and `__proto__` are ids it inherits, not lifts it maps
  const key = Object.hasOwn(LIFTS, lift.id) ? LIFTS[lift.id] : null
  if (key) return { id: key, key, name: null, e1rm: lift.e1rm }
  const name = lift.name
  return { id: name ? 'name:' + name.toLowerCase() : lift.id, key: null, name, e1rm: lift.e1rm }
}

function withUnifiedLifts(workout: OpenGymWorkout): OpenGymWorkout {
  return workout.lifts ? { ...workout, lifts: workout.lifts.map(openGymLift) } : workout
}

/** A Garmin activity as a workout: no end time, no records, and no sets unless it is a strength session. */
function garminWorkout(row: ActivityRow): OpenGymWorkout {
  return {
    d: row.date,
    name: row.name ?? 'Workout',
    minutes: row.minutes,
    sets: row.sets ?? 0,
    prs: 0,
    ...(row.volumeKg !== null ? { volumeKg: row.volumeKg } : {}),
    ...(row.lifts?.length ? { lifts: row.lifts.map(garminLift) } : {}),
  }
}

/**
 * Garmin's ids are numbers that grow with time, so within a day they order it the way it happened;
 * read as text a 9-digit id would come after an 11-digit one. Ids that are not all digits keep the
 * order the database gave.
 */
function byTime(a: ActivityRow, b: ActivityRow): number {
  if (a.date !== b.date || !/^\d+$/.test(a.activityId) || !/^\d+$/.test(b.activityId)) return 0
  return BigInt(a.activityId) < BigInt(b.activityId) ? -1 : 1
}

/** The workouts in a range and the plan, Garmin's activities first while a Garmin account is linked. */
export async function trainingView(db: Db, userId: string, from: string, to: string): Promise<TrainingView> {
  const og = await openGymTraining(db, userId, from, to)
  const [link] = await db.select({ userId: garminLinks.userId }).from(garminLinks).where(eq(garminLinks.userId, userId))
  if (!link) return { linked: og.linked, source: og.linked ? 'opengym' : null, workouts: og.workouts, plan: og.plan }

  const rows = await db
    .select({
      activityId: garminActivities.activityId,
      date: garminActivities.date,
      name: garminActivities.name,
      minutes: garminActivities.minutes,
      sets: garminActivities.sets,
      volumeKg: garminActivities.volumeKg,
      lifts: garminActivities.lifts,
    })
    .from(garminActivities)
    .where(and(eq(garminActivities.userId, userId), gte(garminActivities.date, from), lte(garminActivities.date, to)))
    .orderBy(asc(garminActivities.date), asc(garminActivities.activityId))
  rows.sort(byTime)
  const recorded = new Set(rows.map((row) => row.date))
  // openGym fills the gaps only, and its lifts then answer to the same ids Garmin's do
  const workouts = [...rows.map(garminWorkout), ...og.workouts.filter((w) => !recorded.has(w.d)).map(withUnifiedLifts)].sort((a, b) => a.d.localeCompare(b.d))
  return { linked: true, source: 'garmin', workouts, plan: og.plan }
}
