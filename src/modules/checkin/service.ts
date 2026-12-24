// The weekly check-in around the adaptive expenditure estimate: what you really burn (from what you
// ate and how your trend weight moved), what that means for your targets, and a record of what you
// decided. Nothing changes on its own: the person accepts, edits or skips.
import { and, desc, eq, gte, lte, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Db } from '@/db'
import { bodyWeights, checkIns, diaryEntries, type MacroTargets } from '@/db/schema'
import { consecutiveDays, estimateExpenditure, KCAL_PER_KG, proposeTargets } from '@/lib/expenditure'
import { paceKgPerWeek, suggestTargets } from '@/lib/targets'
import { liftTrends, sessionKcal, strengthVerdict } from '@/lib/training'
import { HttpError } from '@/server/http'
import { trainingView } from '../integration/training'
import type { User } from '@/server/session'
import { setTargets, targetHistory, targetsOn } from '../account/service'

const LOOKBACK = 120 // days of history the estimate walks through
const DAY = 86_400_000
const addDays = (iso: string, n: number) => new Date(Date.parse(iso + 'T12:00:00Z') + n * DAY).toISOString().slice(0, 10)
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b + 'T12:00:00Z') - Date.parse(a + 'T12:00:00Z')) / DAY)

/**
 * The soft landing: over the last stretch before the goal weight the pace fades, so the diet does
 * not end on a cliff. The stretch is four weeks at the full pace (at least 1 kg); inside it the pace
 * shrinks with the distance left, never below a quarter of the full pace.
 */
export function taperFactor(kgPerWeek: number, trendKg: number | null, goalKg: number | null | undefined): number {
  if (!kgPerWeek || trendKg === null || !goalKg) return 1
  const left = kgPerWeek < 0 ? trendKg - goalKg : goalKg - trendKg
  if (left <= 0) return 1
  const stretch = Math.max(1, 4 * Math.abs(kgPerWeek))
  return left >= stretch ? 1 : Math.max(0.25, Math.round((left / stretch) * 100) / 100)
}

/** kg per week the person is aiming for: their own setting, else the survey goal and pace. */
export function wantedPace(user: User, trendKg: number | null): { kgPerWeek: number; reached: boolean; pctPerWeek?: number; /** share of the full pace left near the goal, only when it is easing off */ taper?: number; fullKgPerWeek?: number } {
  const s = user.settings
  const pct = s.checkIn?.pctPerWeek
  const bodyKg = trendKg
  // a pace in % of body weight slows down by itself as the weight comes off
  let kg = pct !== undefined && bodyKg ? Math.round(pct * bodyKg) / 100 : s.checkIn?.kgPerWeek
  if (kg === undefined) {
    const p = s.profile
    // the setup's pace is a share of body weight too; without a weigh-in yet, of a 75 kg reference
    kg = !p || p.goal === 'maintain' ? 0 : p.goal === 'recomp' ? -0.1 : paceKgPerWeek(p.goal, p.pace ?? 'normal', bodyKg ?? 75)
  }
  // past the goal weight the maths aims to hold it
  const goal = s.targetWeightKg
  const reached = !!goal && trendKg !== null && ((kg < 0 && trendKg <= goal) || (kg > 0 && trendKg >= goal))
  const pctOut = pct !== undefined && bodyKg ? { pctPerWeek: pct } : {}
  if (reached) return { kgPerWeek: 0, reached, ...pctOut }
  const f = s.checkIn?.taper === false ? 1 : taperFactor(kg, trendKg, goal)
  if (f < 1) return { kgPerWeek: Math.round(kg * f * 100) / 100, reached, ...pctOut, taper: f, fullKgPerWeek: kg }
  return { kgPerWeek: kg, reached, ...pctOut }
}

/** Daily kcal for days that look completely logged, and every weigh-in, over the look-back window. */
async function dailyData(db: Db, userId: string, from: string, to: string, targets: Awaited<ReturnType<typeof targetHistory>>) {
  const rows = (await db
    .select({
      date: diaryEntries.date,
      kcal: sql<number>`coalesce(sum((${diaryEntries.nutrients}->>'energy')::float), 0)`,
      entries: sql<number>`count(*)::int`,
      unknown: sql<number>`count(*) filter (where not (${diaryEntries.nutrients} ? 'energy'))::int`,
    })
    .from(diaryEntries)
    .where(and(eq(diaryEntries.userId, userId), gte(diaryEntries.date, from), lte(diaryEntries.date, to)))
    .groupBy(diaryEntries.date)) as { date: string; kcal: number; entries: number; unknown: number }[]
  const weights = await db
    .select({ date: bodyWeights.date, kg: bodyWeights.weightKg })
    .from(bodyWeights)
    .where(and(eq(bodyWeights.userId, userId), gte(bodyWeights.date, from), lte(bodyWeights.date, to)))
  const by = new Map<string, { intake?: number; weightKg?: number }>()
  for (const r of rows) {
    // a day counts when nothing in it is unknown and it is not obviously half logged
    const goal = targetsOn(targets, r.date)?.energy
    const kcal = Number(r.kcal)
    if (r.unknown === 0 && kcal >= Math.max(800, goal ? 0.4 * goal : 0)) by.set(r.date, { intake: kcal })
  }
  for (const w of weights) by.set(w.date, { ...by.get(w.date), weightKg: w.kg })
  return { by, firstWeight: weights.sort((a, b) => a.date.localeCompare(b.date))[0]?.kg ?? null }
}

/** The starting guess before there is data: the survey's estimate, else the first target, else 31 kcal/kg. */
function priorFor(user: User, weightKg: number | null, firstTarget: number | undefined): number {
  const p = user.settings.profile
  if (p && weightKg) return suggestTargets({ ...p, weightKg }).tdee
  if (firstTarget) return firstTarget
  return weightKg ? Math.round(31 * weightKg) : 2200
}

const floorFor = (user: User) => {
  const p = user.settings.profile
  const sex = p?.sex === 'other' && p.calcAs ? p.calcAs : p?.sex
  return sex === 'female' ? 1200 : sex === 'male' ? 1500 : 1350
}

export async function checkInState(db: Db, user: User, today: string) {
  // today is not over: the estimate runs up to yesterday
  const to = addDays(today, -1)
  const from = addDays(to, -(LOOKBACK - 1))
  const targets = await targetHistory(db, user.id)
  const { by, firstWeight } = await dailyData(db, user.id, from, to, targets)
  const days = consecutiveDays(from, to, by)
  const prior = priorFor(user, firstWeight, targets[0]?.targets.energy)
  const est = estimateExpenditure(days, prior)
  const trendKg = [...est.points].reverse().find((p) => p.trendKg !== null)?.trendKg ?? null
  const current = targetsOn(targets, today) ?? {}
  const pace = wantedPace(user, trendKg)
  const [last] = await db.select().from(checkIns).where(eq(checkIns.userId, user.id)).orderBy(desc(checkIns.date)).limit(1)
  const history = await db.select().from(checkIns).where(eq(checkIns.userId, user.id)).orderBy(desc(checkIns.date)).limit(12)
  const ready = est.basis !== null && est.confidence >= 0.25 && trendKg !== null
  const due = ready && !user.settings.checkIn?.paused && (!last || daysBetween(last.date, today) >= 7)
  const proposal = ready ? proposeTargets({ tdee: est.tdee, trendKg: trendKg!, kgPerWeek: pace.kgPerWeek, current, floor: floorFor(user), perKg: user.settings.macroPerKg }) : null
  // what is still missing before the first estimate, in plain numbers
  const recent = days.slice(-21)
  // training, Garmin first: strength next to the diet, and what the sessions roughly cost (already inside the estimate)
  const view = await trainingView(db, user.id, addDays(today, -34), today)
  const recentSessions = view.workouts.filter((w) => w.d >= addDays(today, -20) && w.d <= to)
  const trends = view.linked ? liftTrends(view.workouts, today) : []
  const trainingInfo = view.linked
    ? {
        sessions: recentSessions.length,
        kcal: recentSessions.reduce((a, w) => a + (sessionKcal(w.minutes, trendKg) ?? 0), 0),
        trends,
        verdict: strengthVerdict(trends),
      }
    : null
  const missing = ready ? null : { completeDays: Math.max(0, 7 - recent.filter((d) => d.intake !== undefined).length), weighIns: Math.max(0, 3 - recent.filter((d) => d.weightKg !== undefined).length) }
  return {
    today,
    ready,
    due,
    paused: !!user.settings.checkIn?.paused,
    estimate: { tdee: est.tdee, prior, confidence: est.confidence, basis: est.basis, points: est.points.slice(-56).map((p) => ({ date: p.date, tdee: p.tdee, trendKg: p.trendKg })) },
    trendKg,
    pace,
    current,
    proposal,
    missing,
    training: trainingInfo,
    last: last ?? null,
    history,
  }
}

export const decideSchema = z.object({
  action: z.enum(['accept', 'edit', 'skip']),
  /** only for "edit": the targets as the person changed them */
  targets: z
    .object({ energy: z.number().min(800).max(10000), protein: z.number().min(0).max(1000), carbohydrate: z.number().min(0).max(2000), fat: z.number().min(0).max(1000) })
    .optional(),
})

export async function decideCheckIn(db: Db, user: User, today: string, input: z.infer<typeof decideSchema>) {
  const state = await checkInState(db, user, today)
  if (!state.ready || !state.proposal) throw new HttpError(409, 'not_ready', 'Not enough data for a check-in yet')
  if (input.action === 'edit' && !input.targets) throw new HttpError(400, 'targets_required', 'Send the edited targets')
  // once a day: accepting twice would move the targets halfway again on the same data
  if (input.action !== 'skip' && state.last?.date === today && state.last.status !== 'skipped') throw new HttpError(409, 'already_checked_in', 'You already checked in today')
  const { energy, protein, carbohydrate, fat } = state.proposal
  const proposed: MacroTargets = { energy, protein, carbohydrate, fat }
  const applied: MacroTargets | null = input.action === 'accept' ? proposed : input.action === 'edit' ? input.targets! : null
  const b = state.estimate.basis!
  const explanation = {
    meanIntake: b.meanIntake,
    completeDays: b.completeDays,
    windowDays: b.days,
    weighIns: b.weighIns,
    trendChangeKg: b.trendChangeKg,
    kgPerWeek: state.pace.kgPerWeek,
    goalReached: state.pace.reached,
    rawTarget: state.proposal.raw,
    confidence: state.estimate.confidence,
    kcalPerKg: KCAL_PER_KG,
  }
  const values = { userId: user.id, date: today, tdee: state.estimate.tdee, trendKg: state.trendKg, previous: state.current, proposed, applied, explanation, status: (input.action === 'accept' ? 'accepted' : input.action === 'edit' ? 'edited' : 'skipped') as 'accepted' | 'edited' | 'skipped' }
  const [row] = await db.insert(checkIns).values(values).onConflictDoUpdate({ target: [checkIns.userId, checkIns.date], set: values }).returning()
  // accepted targets are ordinary targets from today on; fibre, water and the rest stay as they were
  if (applied) await setTargets(db, user.id, { effectiveFrom: today, targets: { ...state.current, ...applied } })
  return row
}
