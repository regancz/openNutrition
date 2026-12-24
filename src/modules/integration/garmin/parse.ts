// What Garmin's consumer API sends, read into the rows the sync service writes. Pure: no database,
// no network, and nothing here throws on a payload it cannot read. A field that is missing or of
// the wrong type becomes null, a day or an activity that cannot be read is left out.
import { e1rm } from '@/lib/training'
import type { GarminBodyBattery, GarminHrv, GarminLift, GarminSleep, GarminStress, GarminTraining } from '@/db/schema'

/** One day Garmin weighed the person: weight in kilograms, the rest as Garmin measures it. */
export interface GarminWeightDay {
  date: string
  weightKg: number
  bodyFat: number | null
  muscleMassKg: number | null
  boneMassKg: number | null
  bodyWater: number | null
  visceralFat: number | null
}

/** The day's movement. Garmin's own food log (`consumedKilocalories`) is never read. */
export interface GarminDailySummary {
  steps: number | null
  distanceM: number | null
  activeKcal: number | null
  bmrKcal: number | null
  intensityMinutes: number | null
  rhr: number | null
}

export interface GarminActivityRow {
  activityId: string
  date: string
  type: string
  name: string
  minutes: number | null
  distanceM: number | null
  kcal: number | null
  avgHr: number | null
  maxHr: number | null
}

export interface GarminExerciseSets {
  sets: number
  volumeKg: number
  lifts: GarminLift[]
  /** the sets as Garmin sent them, kept so a later parser can read them again */
  raw: unknown
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

/** A day the calendar has: `2026-02-30` and `2026-13-45` have the shape of a day and are none. */
function isDay(date: string): boolean {
  if (!ISO_DATE.test(date)) return false
  const parsed = new Date(date + 'T00:00:00Z')
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date
}

/** A plain object, or null for anything else (an array is not one). */
function obj(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

/** A finite number, or null. */
function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** A string, or null. */
function str(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

/** Grams as kilograms, to a tenth: Garmin's 30399 g of muscle is 30.4 kg. */
function toKg(grams: number): number {
  return Math.round((grams / 1000) * 10) / 10
}

/** A reading Garmin measured: it writes a negative number (-1, -2) where it measured nothing, and zero is a reading. */
function measured(value: number | null): number | null {
  return value !== null && value >= 0 ? value : null
}

/** A reading of a field Garmin may not have measured: the number, or null where it measured nothing. */
const reading = (value: unknown): number | null => measured(num(value))

/**
 * Grams as kilograms, for a field Garmin may not have measured: its -1 is nothing measured, which
 * must not become a real zero kilograms, so the reading is taken before the grams are turned.
 */
function measuredKg(grams: unknown): number | null {
  const g = reading(grams)
  return g === null ? null : toKg(g)
}

/** An object with no field in it: Garmin sends one where it has nothing to say. */
function isEmptyObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).length === 0
}

/** Nothing to store: every field of the row is null, or an object Garmin left empty. */
function isNothing(row: object): boolean {
  return Object.values(row).every((value: unknown) => value === null || isEmptyObject(value))
}

/** One row per day Garmin weighed the person; a day without a weight, or with one no body has, is left out. */
export function parseWeightRange(raw: unknown): GarminWeightDay[] {
  const summaries = obj(raw)?.dailyWeightSummaries
  if (!Array.isArray(summaries)) return []
  const days: GarminWeightDay[] = []
  for (const summary of summaries) {
    const w = obj(obj(summary)?.latestWeight)
    if (!w) continue
    const date = str(w.calendarDate)
    const grams = num(w.weight)
    // weighed in grams, before the tenth of a kilogram: 19 960 g is under 20 kg whatever it rounds to
    if (!date || !isDay(date) || grams === null || grams < 20_000 || grams > 400_000) continue
    days.push({ date, weightKg: toKg(grams), bodyFat: reading(w.bodyFat), muscleMassKg: measuredKg(w.muscleMass), boneMassKg: measuredKg(w.boneMass), bodyWater: reading(w.bodyWater), visceralFat: reading(w.visceralFat) })
  }
  return days
}

export function parseDailySummary(raw: unknown): GarminDailySummary {
  const d = obj(raw) ?? {}
  const moderate = num(d.moderateIntensityMinutes)
  const vigorous = num(d.vigorousIntensityMinutes)
  return {
    steps: num(d.totalSteps),
    distanceM: num(d.totalDistanceMeters),
    activeKcal: num(d.activeKilocalories),
    bmrKcal: num(d.bmrKilocalories),
    intensityMinutes: moderate === null && vigorous === null ? null : (moderate ?? 0) + (vigorous ?? 0),
    rhr: reading(d.restingHeartRate),
  }
}

/** The night as Garmin scored it, or null when the day carries no sleep, or none that could be read. */
export function parseSleep(raw: unknown): GarminSleep | null {
  const top = obj(raw)
  const dto = obj(top?.dailySleepDTO)
  if (!top || !dto) return null
  const overall = obj(obj(dto.sleepScores)?.overall)
  const night: GarminSleep = {
    score: reading(overall?.value),
    qualifier: str(overall?.qualifierKey),
    durationSec: reading(dto.sleepTimeSeconds),
    deepSec: reading(dto.deepSleepSeconds),
    lightSec: reading(dto.lightSleepSeconds),
    remSec: reading(dto.remSleepSeconds),
    awakeSec: reading(dto.awakeSleepSeconds),
    avgHr: reading(dto.avgHeartRate),
    avgSpO2: reading(dto.averageSpO2Value),
    avgRespiration: reading(dto.averageRespirationValue),
    restingHr: reading(top.restingHeartRate),
    avgOvernightHrv: reading(top.avgOvernightHrv),
    hrvStatus: str(top.hrvStatus),
    // a delta, not a reading: a night that drained the Body Battery is a negative number
    bodyBatteryChange: num(top.bodyBatteryChange),
  }
  return isNothing(night) ? null : night
}

/** The overnight HRV summary, with Garmin's baseline kept as it came; null when there is none to store. */
export function parseHrv(raw: unknown): GarminHrv | null {
  const summary = obj(obj(raw)?.hrvSummary)
  if (!summary) return null
  const hrv: GarminHrv = {
    status: str(summary.status),
    lastNightMs: reading(summary.lastNightAvg),
    weeklyAvgMs: reading(summary.weeklyAvg),
    lastNight5MinHighMs: reading(summary.lastNight5MinHigh),
    baseline: summary.baseline ?? null,
  }
  return isNothing(hrv) ? null : hrv
}

/** Body Battery over the day: the level column, wherever the descriptors say it is. */
function parseBodyBattery(d: Record<string, unknown> | null): GarminBodyBattery | null {
  const rows = d?.bodyBatteryValuesArray
  const descriptors = d?.bodyBatteryValueDescriptorsDTOList
  if (!Array.isArray(rows) || !Array.isArray(descriptors)) return null
  const level = descriptors.findIndex((x) => obj(x)?.key === 'bodyBatteryLevel')
  if (level < 0) return null
  const column = num(obj(descriptors[level])?.index) ?? level
  const readings = rows.map((row) => (Array.isArray(row) ? num(row[column]) : null)).filter((n): n is number => n !== null)
  const levels = readings.map(measured).filter((n): n is number => n !== null)
  if (!levels.length) return null
  // a reduce, not a spread: a series long enough to overflow the argument list must not throw
  const { min, max } = levels.reduce((acc, n) => ({ min: Math.min(acc.min, n), max: Math.max(acc.max, n) }), { min: levels[0], max: levels[0] })
  return { min, max, current: levels[levels.length - 1] }
}

/** Stress and Body Battery for the day; either is null when the day has none to give. */
export function parseStress(raw: unknown): { stress: GarminStress | null; bodyBattery: GarminBodyBattery | null } {
  const d = obj(raw)
  const stress: GarminStress = { avg: measured(num(d?.avgStressLevel)), max: measured(num(d?.maxStressLevel)) }
  return { stress: isNothing(stress) ? null : stress, bodyBattery: parseBodyBattery(d) }
}

/** VO2 max, training status and load balance; the two maps are kept as Garmin sent them, and null stands for none of it. */
export function parseTrainingStatus(raw: unknown): GarminTraining | null {
  const d = obj(raw)
  if (!d) return null
  const training: GarminTraining = {
    vo2Max: num(obj(obj(d.mostRecentVO2Max)?.generic)?.vo2MaxPreciseValue),
    status: obj(d.mostRecentTrainingStatus)?.latestTrainingStatusData ?? null,
    loadBalance: obj(d.mostRecentTrainingLoadBalance)?.metricsTrainingLoadBalanceDTOMap ?? null,
  }
  return isNothing(training) ? null : training
}

/** One row per activity Garmin listed; a row that has no id, date, name or type is left out. */
export function parseActivities(raw: unknown): GarminActivityRow[] {
  if (!Array.isArray(raw)) return []
  const rows: GarminActivityRow[] = []
  for (const entry of raw) {
    const a = obj(entry)
    if (!a) continue
    const activityId = typeof a.activityId === 'number' ? String(a.activityId) : str(a.activityId)
    const start = str(a.startTimeLocal)
    const date = start ? start.slice(0, 10) : null
    const name = str(a.activityName)
    const type = str(obj(a.activityType)?.typeKey)
    if (!activityId || !date || !isDay(date) || name === null || type === null) continue
    const duration = num(a.duration)
    rows.push({
      activityId,
      date,
      type,
      name,
      minutes: duration !== null && duration > 0 ? Math.round(duration / 60) : null,
      distanceM: num(a.distance),
      kcal: num(a.calories),
      avgHr: num(a.averageHR),
      maxHr: num(a.maxHR),
    })
  }
  return rows
}

/**
 * The working sets of a strength activity: how many, how much they add up to, and the best estimated
 * one-rep max of each exercise. Garmin's weight is in grams. `e1rm()` refuses to guess above twelve
 * reps, so a set of fifteen counts as work but gives no lift.
 */
export function parseExerciseSets(raw: unknown): GarminExerciseSets {
  const entries = Array.isArray(raw) ? raw : obj(raw)?.exerciseSets
  const best = new Map<string, GarminLift>()
  let sets = 0
  let volumeKg = 0
  if (Array.isArray(entries)) {
    for (const entry of entries) {
      const s = obj(entry)
      if (!s || s.setType !== 'ACTIVE') continue
      sets++
      const reps = num(s.repetitionCount)
      const grams = num(s.weight)
      if (reps === null || grams === null || reps <= 0 || grams <= 0) continue
      const weightKg = grams / 1000
      volumeKg += reps * weightKg
      const exercise = Array.isArray(s.exercises) ? obj(s.exercises[0]) : null
      const name = str(exercise?.name)
      const estimate = name ? e1rm(weightKg, reps) : null
      if (!name || estimate === null) continue
      if (estimate > (best.get(name)?.e1rm ?? 0)) best.set(name, { exercise: name, category: str(exercise?.category), e1rm: estimate })
    }
  }
  return { sets, volumeKg, lifts: [...best.values()], raw }
}
