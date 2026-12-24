// Server side of training-day targets: one resolver per request that knows which days are training
// days (weekdays, or the linked training app's done workouts and the plan, then any day swapped by
// hand) and adjusts that day's targets.
import { and, eq, gte } from 'drizzle-orm'
import { z } from 'zod'
import type { Db } from '@/db'
import { garminActivities, garminLinks, opengymLinks, users, type MacroTargets } from '@/db/schema'
import { adjustForDay, isTrainingDay, PLAN_DAYS, setDaySwap, swappedDay, trainingPerWeek, type DayTargetsConf } from '@/lib/dayTargets'
import { HttpError } from '@/server/http'
import type { User } from '@/server/session'

export type DayResolver = (t: MacroTargets | null, date: string) => { targets: MacroTargets | null; delta: number; training: boolean | null; swapped: boolean }

type TrainingDays = { done: Set<string>; plan: Record<string, string> } | null

const DAY_MS = 86_400_000
/** How far back the days trained are read: the history a sync keeps. */
const HISTORY_DAYS = 400

const shift = (date: string, days: number) => new Date(Date.parse(`${date}T12:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)

/**
 * PLAN_DAYS days from `from` on as the fixed weekdays say, the way a schedule without openGym
 * answers: openGym's plan is the only plan there is, so with Garmin alone the weekdays stand in for
 * it. `from` is the server's yesterday, so the person's own today (a day behind west of UTC) is in it.
 */
function weekdayPlan(conf: DayTargetsConf, from: string): Record<string, string> {
  const plan: Record<string, string> = {}
  for (let i = 0; i < PLAN_DAYS; i++) {
    const day = new Date(Date.parse(from + 'T12:00:00Z') + i * DAY_MS)
    plan[day.toISOString().slice(0, 10)] = conf.weekdays.includes(day.getUTCDay()) ? 'training' : 'rest'
  }
  return plan
}

/**
 * The days trained and the plan, when the training days follow the linked training app. Garmin's
 * activities are the days trained while a Garmin account is linked (openGym's own workouts are then
 * left out); the plan is openGym's, or the fixed weekdays when there is no openGym account.
 */
async function trainingDays(db: Db, userId: string, conf: DayTargetsConf): Promise<TrainingDays> {
  if (conf.source !== 'opengym') return null
  const today = new Date().toISOString().slice(0, 10)
  const [og] = await db.select({ workouts: opengymLinks.workouts, plan: opengymLinks.plan }).from(opengymLinks).where(eq(opengymLinks.userId, userId))
  const [garmin] = await db.select({ userId: garminLinks.userId }).from(garminLinks).where(eq(garminLinks.userId, userId))
  if (!garmin) return og ? { done: new Set(og.workouts.map((w) => w.d)), plan: og.plan } : null
  // distinct dates of the history a sync keeps, not every activity row: this runs on each request.
  // Both this and the plan start a day early: the person asks about their own day, which west of UTC
  // is the server's yesterday.
  const since = shift(today, -HISTORY_DAYS - 1)
  const days = await db
    .selectDistinct({ date: garminActivities.date })
    .from(garminActivities)
    .where(and(eq(garminActivities.userId, userId), gte(garminActivities.date, since)))
  return { done: new Set(days.map((d) => d.date)), plan: og ? og.plan : weekdayPlan(conf, shift(today, -1)) }
}

export async function dayTargetsResolver(db: Db, user: User): Promise<DayResolver> {
  const conf = user.settings.dayTargets
  if (!conf?.enabled) return (t) => ({ targets: t, delta: 0, training: null, swapped: false })
  const days = await trainingDays(db, user.id, conf)
  // per week stays the schedule's, swaps or not (see swappedDay in lib/dayTargets.ts)
  const perWeek = trainingPerWeek(conf, days, user.settings.profile?.trainingDays ?? 3)
  const swaps = user.settings.daySwaps ?? {}
  return (t, date) => {
    const scheduled = isTrainingDay(conf, date, days)
    const training = swappedDay(scheduled, swaps[date])
    return { ...adjustForDay(t, conf, training, perWeek, date), training, swapped: training !== scheduled }
  }
}

export const daySwapSchema = z.object({ date: z.iso.date(), kind: z.enum(['train', 'rest']).nullable() })

/** Swap one day to a training or rest day, or back to the schedule (kind null). */
export async function swapDay(db: Db, user: User, input: z.infer<typeof daySwapSchema>): Promise<{ training: boolean; swapped: boolean }> {
  const conf = user.settings.dayTargets
  if (!conf?.enabled || conf.source === 'custom') throw new HttpError(409, 'no_schedule', 'Training days are off or follow your own week')
  const scheduled = isTrainingDay(conf, input.date, await trainingDays(db, user.id, conf)) === true
  const daySwaps = setDaySwap(user.settings.daySwaps, input.date, input.kind, scheduled)
  await db.update(users).set({ settings: { ...user.settings, daySwaps }, updatedAt: new Date() }).where(eq(users.id, user.id))
  const training = swappedDay(scheduled, daySwaps[input.date]) === true
  return { training, swapped: training !== scheduled }
}
