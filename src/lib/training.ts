// What openGym's training means for eating: strength trends next to the diet, the rough cost of a
// session, and protein spread over the day. Pure functions, used by the server (check-in) and the
// client (Today). Nothing here changes a target by itself.

/** The compound lifts openGym's catalogue knows by id, with our own short names (i18n keys). Only these
 *  and the person's own named exercises are tracked: a strength trend needs a lift people recognise. */
export const LIFTS: Record<string, string> = {
  '0025': 'bench',
  '0043': 'squat',
  '0032': 'deadlift',
  '1162': 'ohp',
  '0027': 'row',
  '0085': 'rdl',
  '0047': 'incline',
  '0042': 'frontSquat',
  '0289': 'dbBench',
  '0314': 'dbIncline',
  '0739': 'legPress',
  '2267': 'legPress',
  '1060': 'hipThrust',
}

export interface LiftBest {
  /**
   * What the lift is tracked under: its key in LIFTS when either source recognises it, otherwise
   * `'name:' + name.toLowerCase()`. openGym's own sync still stores its exercise id here; the merged
   * training view (modules/integration/training.ts) unifies both sources on the way out.
   */
  id: string
  /** a key of LIFTS, or null for the person's own exercise (then `name` is theirs) */
  key: string | null
  name: string | null
  /** best estimated one-rep max of the session, kg */
  e1rm: number
}

/** Epley, as openGym's default; refuses to guess above 12 reps (openGym's REP_CAP). */
export function e1rm(kg: number, reps: number): number | null {
  if (!(kg > 0) || !(reps >= 1) || reps > 12) return null
  return reps === 1 ? kg : kg * (1 + reps / 30)
}

/**
 * Rough energy of a lifting session: MET 5 (between the Compendium's moderate 3.5 and vigorous 6.0
 * resistance training) × body weight × hours, to the nearest 10 kcal. Shown as context, never
 * added to the day's target: the weekly check-in already measures what you burn, training included.
 */
export function sessionKcal(minutes: number | null, weightKg: number | null): number | null {
  if (!minutes || minutes < 10 || !weightKg) return null
  return Math.round((5 * weightKg * Math.min(minutes, 180)) / 60 / 10) * 10
}

export interface WorkoutLike {
  d: string
  lifts?: LiftBest[]
}

export interface LiftTrend {
  id: string
  key: string | null
  name: string | null
  before: number
  now: number
  /** change in percent, one decimal */
  pct: number
}

const dayMs = 86_400_000
const shift = (iso: string, n: number) => new Date(Date.parse(iso + 'T12:00:00Z') + n * dayMs).toISOString().slice(0, 10)

/**
 * Strength next to the diet: each lift's best estimate in the last 14 days against the three weeks
 * before that. Only lifts trained in both windows count; the three trained most often come first.
 */
export function liftTrends(workouts: WorkoutLike[], today: string): LiftTrend[] {
  const nowFrom = shift(today, -13)
  const beforeFrom = shift(today, -34)
  const by = new Map<string, { key: string | null; name: string | null; before: number; now: number; n: number }>()
  for (const w of workouts) {
    if (w.d < beforeFrom || w.d > today) continue
    for (const l of w.lifts ?? []) {
      const cur = by.get(l.id) ?? { key: l.key, name: l.name, before: 0, now: 0, n: 0 }
      if (w.d >= nowFrom) cur.now = Math.max(cur.now, l.e1rm)
      else cur.before = Math.max(cur.before, l.e1rm)
      cur.n++
      by.set(l.id, cur)
    }
  }
  return [...by.entries()]
    .filter(([, v]) => v.before > 0 && v.now > 0)
    .sort((a, b) => b[1].n - a[1].n)
    .slice(0, 3)
    .map(([id, v]) => ({ id, key: v.key, name: v.name, before: Math.round(v.before * 10) / 10, now: Math.round(v.now * 10) / 10, pct: Math.round(((v.now - v.before) / v.before) * 1000) / 10 }))
}

export type StrengthVerdict = 'slipping' | 'holding' | 'climbing' | null

/** One word for the check-in: lifts slipping (average 3 % or more down), holding, or climbing. */
export function strengthVerdict(trends: LiftTrend[]): StrengthVerdict {
  if (!trends.length) return null
  const avg = trends.reduce((a, t) => a + t.pct, 0) / trends.length
  if (avg <= -3) return 'slipping'
  if (avg >= 3) return 'climbing'
  return 'holding'
}

/**
 * Protein feedings: a meal counts when it brings at least 0.4 g per kg of body weight (Schoenfeld &
 * Aragon 2018), at least 20 g. Without a weight, a quarter of the day's protein target stands in.
 * Four is the goal (fewer if the diary has fewer meals); it is a nudge, there is no hard ceiling per meal (Trommelen 2023).
 */
export function proteinFeedings(mealProtein: number[], weightKg: number | null, proteinTarget?: number, slots = 4) {
  const per = weightKg ? Math.max(20, Math.round(weightKg * 0.4)) : proteinTarget ? Math.max(20, Math.round(proteinTarget / 4)) : 25
  return { per, count: mealProtein.filter((g) => g >= per).length, goal: Math.max(1, Math.min(4, slots)) }
}

/**
 * When this person usually starts training, in minutes after local midnight: the median start of the
 * timed sessions given (start = end minus duration), to the quarter hour. Null with fewer than three,
 * or when the middle half spreads over three hours (no habit to plan a snack around).
 */
export function usualStartMinutes(workouts: { endMs?: number; minutes: number | null }[]): number | null {
  const mins = workouts
    .filter((w) => w.endMs && w.minutes)
    .map((w) => {
      const d = new Date(w.endMs! - w.minutes! * 60_000)
      return d.getHours() * 60 + d.getMinutes()
    })
    .sort((a, b) => a - b)
  if (mins.length < 3) return null
  const q = (p: number) => mins[Math.floor(p * (mins.length - 1))]
  if (q(0.75) - q(0.25) > 180) return null
  return Math.round(q(0.5) / 15) * 15
}
