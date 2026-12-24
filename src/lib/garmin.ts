// What the screens read out of the Garmin rows a sync stored: two small readers, so the Today card
// and the scale row beside the tape measurements show what Garmin has without either of them
// re-implementing the shapes Garmin sends. Pure, and nothing here reads a session or starts a sync.
import type { GarminTraining } from '@/db/schema'

/** A plain object, or null for anything else (an array is not one). */
function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

/**
 * The newest day in a range that carries a body fat, for the row beside the tape measurements. The
 * range comes oldest first, as the body route answers it; a day the scale weighed without measuring a
 * body fat says nothing here, so it must not hide the last day that does.
 */
export function newestBodyFatDay<T extends { date: string; bodyFat: number | null }>(days: T[]): (T & { bodyFat: number }) | null {
  for (let i = days.length - 1; i >= 0; i--) {
    const day = days[i]
    if (day.bodyFat !== null) return day as T & { bodyFat: number }
  }
  return null
}

/**
 * The training status Garmin carries, out of the map it sends: keyed by day or by millisecond, one
 * entry per device, each with its own `trainingStatus`. Null when there is no map, the map is empty,
 * or nothing in it names a status, so a card with nothing to say draws no line.
 */
export function trainingStatusOf(training: GarminTraining | null | undefined): string | null {
  const status = record(training?.status)
  if (!status) return null
  // a member of the object prototype is not a status Garmin sent
  const named = (entry: Record<string, unknown>) => (Object.hasOwn(entry, 'trainingStatus') && typeof entry.trainingStatus === 'string' && entry.trainingStatus ? entry.trainingStatus : null)
  const own = named(status)
  if (own) return own
  for (const value of Object.values(status)) {
    const entry = record(value)
    const found = entry ? named(entry) : null
    if (found) return found
  }
  return null
}
