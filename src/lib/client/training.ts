// What a screen shows of the training view. A request that failed is no training data, never an
// error to draw: the on-phone build has no training route (scripts/local/gen.mjs skips it, it only
// makes sense with accounts and a server), so there every screen's answer is a 404.
import type { ApiState } from './api'
import type { TrainingView } from '@/modules/integration/training'

/** No training to show: no account linked, or no answer at all. */
export const NO_TRAINING: TrainingView = { linked: false, source: null, workouts: [], plan: {} }

/** The training a screen shows: what came back, or nothing at all. */
export function trainingOf(state: ApiState<TrainingView>): TrainingView {
  return state.data ?? NO_TRAINING
}

/**
 * A day's activities in one line: the first name, and how many more there were. Always a string, so
 * it can label an icon as well as be read.
 */
export function trainingLabel(workouts: { name: string }[]): string {
  const [first, ...more] = workouts
  if (!first) return ''
  return more.length ? `${first.name} +${more.length}` : first.name
}
