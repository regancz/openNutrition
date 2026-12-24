// Garmin's own exercise names for the lifts openGym tracks, mapped to openGym's short keys (`LIFTS`
// in @/lib/training). An activity keeps the name Garmin sent; whoever reads the lifts asks here for
// the key, so one lift is one entry however the two sources name it.

/** The short names openGym gives the lifts it tracks. `LIFTS` is typed `Record<string, string>`, so it lends no union of its own. */
export type LiftKey = 'bench' | 'squat' | 'deadlift' | 'ohp' | 'row' | 'rdl' | 'incline' | 'frontSquat' | 'dbBench' | 'dbIncline' | 'legPress' | 'hipThrust'

/** Garmin's exercise-name enum to a key of LIFTS. A name that is not here is not a lift we track. */
export const GARMIN_LIFT_KEYS = {
  BARBELL_BENCH_PRESS: 'bench',
  BENCH_PRESS: 'bench',
  SMITH_MACHINE_BENCH_PRESS: 'bench',
  WIDE_GRIP_BARBELL_BENCH_PRESS: 'bench',
  BARBELL_BACK_SQUAT: 'squat',
  BACK_SQUAT: 'squat',
  WEIGHTED_BACK_SQUATS: 'squat',
  WIDE_STANCE_BARBELL_SQUAT: 'squat',
  BARBELL_DEADLIFT: 'deadlift',
  DEADLIFT: 'deadlift',
  TRAP_BAR_DEADLIFT: 'deadlift',
  BARBELL_SHOULDER_PRESS: 'ohp',
  OVERHEAD_PRESS: 'ohp',
  SMITH_MACHINE_OVERHEAD_PRESS: 'ohp',
  BARBELL_ROW: 'row',
  BENT_OVER_ROW_WITH_BARBELL: 'row',
  SEATED_CABLE_ROW: 'row',
  T_BAR_ROW: 'row',
  ROMANIAN_DEADLIFT: 'rdl',
  BARBELL_STRAIGHT_LEG_DEADLIFT: 'rdl',
  INCLINE_BARBELL_BENCH_PRESS: 'incline',
  INCLINE_SMITH_MACHINE_BENCH_PRESS: 'incline',
  BARBELL_FRONT_SQUAT: 'frontSquat',
  DUMBBELL_FRONT_SQUAT: 'frontSquat',
  DUMBBELL_BENCH_PRESS: 'dbBench',
  NEUTRAL_GRIP_DUMBBELL_BENCH_PRESS: 'dbBench',
  INCLINE_DUMBBELL_BENCH_PRESS: 'dbIncline',
  LEG_PRESS: 'legPress',
  BARBELL_HIP_THRUST_WITH_BENCH: 'hipThrust',
  BARBELL_HIP_THRUST_ON_FLOOR: 'hipThrust',
} as const satisfies Record<string, LiftKey>

/** The key openGym tracks this Garmin exercise under, or null when it tracks none. */
export function liftKeyFor(exercise: string): LiftKey | null {
  // the map is a plain object literal, so `toString` and `__proto__` are names it inherits, not lifts it maps
  if (!Object.hasOwn(GARMIN_LIFT_KEYS, exercise)) return null
  return (GARMIN_LIFT_KEYS as Record<string, LiftKey | undefined>)[exercise] ?? null
}
