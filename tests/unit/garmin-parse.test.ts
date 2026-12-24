// What Garmin's consumer API sends, read into the rows the sync service writes: weight and body
// composition, the daily summary, sleep, HRV, stress and Body Battery, training status, activities
// and the sets of a strength session. Every fixture below is a payload as Garmin sends it, handed
// to the parsers as `unknown`; nothing here touches a database or the network.
import { describe, expect, it } from 'vitest'
import { GARMIN_LIFT_KEYS, liftKeyFor } from '@/modules/integration/garmin/lifts'
import { parseActivities, parseDailySummary, parseExerciseSets, parseHrv, parseSleep, parseStress, parseTrainingStatus, parseWeightRange } from '@/modules/integration/garmin/parse'
import { LIFTS, e1rm } from '@/lib/training'

const WEIGHT_RANGE = {
  dailyWeightSummaries: [
    { summaryDate: '2026-12-18', latestWeight: { calendarDate: '2026-12-18', weight: 64500, bodyFat: 15.2, muscleMass: 30399, boneMass: 3210, bodyWater: 58.1, visceralFat: 7 } },
    { summaryDate: '2026-12-19' },
    { summaryDate: '2026-12-20', latestWeight: { calendarDate: '2026-12-20', weight: 64400 } },
    { summaryDate: '2026-12-21', latestWeight: { calendarDate: '2026-12-21', weight: 19500 } },
    { summaryDate: '2026-12-22', latestWeight: { calendarDate: '2026-12-22', weight: 400500 } },
    { summaryDate: '2026-12-23', latestWeight: { calendarDate: '2026-12-23', weight: '64500' } },
  ],
}

const DAILY_SUMMARY = {
  totalSteps: 9204,
  totalDistanceMeters: 7420.5,
  activeKilocalories: 512,
  bmrKilocalories: 1520,
  restingHeartRate: 52,
  moderateIntensityMinutes: 30,
  vigorousIntensityMinutes: 12,
  consumedKilocalories: 2100,
}

const SLEEP = {
  dailySleepDTO: {
    sleepScores: { overall: { value: 82, qualifierKey: 'GOOD' } },
    sleepTimeSeconds: 27000,
    deepSleepSeconds: 5400,
    lightSleepSeconds: 15000,
    remSleepSeconds: 6000,
    awakeSleepSeconds: 600,
    avgHeartRate: 55,
    averageSpO2Value: 96,
    averageRespirationValue: 14.5,
  },
  restingHeartRate: 52,
  avgOvernightHrv: 48,
  hrvStatus: 'BALANCED',
  bodyBatteryChange: 18,
}

const HRV = {
  hrvSummary: {
    status: 'BALANCED',
    lastNightAvg: 48,
    weeklyAvg: 45,
    lastNight5MinHigh: 80,
    baseline: { lowUpper: 30, balancedLow: 38, balancedUpper: 60 },
  },
}

const STRESS = {
  avgStressLevel: 28,
  maxStressLevel: 74,
  bodyBatteryValueDescriptorsDTOList: [
    { key: 'timestamp', index: 0 },
    { key: 'bodyBatteryStatus', index: 1 },
    { key: 'bodyBatteryLevel', index: 2 },
    { key: 'bodyBatteryVersion', index: 3 },
  ],
  bodyBatteryValuesArray: [
    [1766544000000, 1, 62, 2],
    [1766547600000, 1, 41, 2],
    [1766551200000, 2, 87, 2],
    [1766554800000, 1, 55, 2],
  ],
}

const TRAINING = {
  mostRecentVO2Max: { generic: { vo2MaxPreciseValue: 52.3 } },
  mostRecentTrainingStatus: { latestTrainingStatusData: { '3000000000': { trainingStatus: 'PRODUCTIVE' } } },
  mostRecentTrainingLoadBalance: { metricsTrainingLoadBalanceDTOMap: { '3000000000': { trainingLoadBalance: 'OPTIMAL' } } },
}

const ACTIVITIES = [
  {
    activityId: 12345678,
    activityName: 'Morning Run',
    startTimeLocal: '2026-12-24 06:09:18',
    duration: 2712.4,
    distance: 8043.2,
    calories: 512,
    averageHR: 142,
    maxHR: 171,
    activityType: { typeId: 1, typeKey: 'running' },
  },
  { activityId: 12345679, activityName: 'Strength Training', startTimeLocal: '2026-12-23 18:02:41', activityType: { typeKey: 'strength_training' } },
  { activityName: 'No id', startTimeLocal: '2026-12-22 07:00:00', activityType: { typeKey: 'running' } },
  { activityId: 12345681, activityName: 'No start time', activityType: { typeKey: 'running' } },
]

const bench = (reps: number, grams: number) => ({ setType: 'ACTIVE', repetitionCount: reps, weight: grams, exercises: [{ name: 'BARBELL_BENCH_PRESS', category: 'BENCH_PRESS' }] })

const EXERCISE_SETS = {
  activityId: 12345679,
  exerciseSets: [
    bench(10, 60000),
    bench(10, 60000),
    bench(10, 60000),
    { setType: 'REST', repetitionCount: 0, weight: 0, exercises: [] },
  ],
}

describe('parseWeightRange', () => {
  it('reads grams as kilograms and keeps one row per day Garmin weighed', () => {
    expect(parseWeightRange(WEIGHT_RANGE)).toEqual([
      { date: '2026-12-18', weightKg: 64.5, bodyFat: 15.2, muscleMassKg: 30.4, boneMassKg: 3.2, bodyWater: 58.1, visceralFat: 7 },
      { date: '2026-12-20', weightKg: 64.4, bodyFat: null, muscleMassKg: null, boneMassKg: null, bodyWater: null, visceralFat: null },
    ])
  })

  it('has no day for a payload it cannot read, and never throws', () => {
    expect(parseWeightRange(null)).toEqual([])
    expect(parseWeightRange({})).toEqual([])
    expect(parseWeightRange({ dailyWeightSummaries: 'none' })).toEqual([])
    expect(parseWeightRange({ dailyWeightSummaries: [null, 7, { latestWeight: { calendarDate: '2026-12-18' } }, { latestWeight: { calendarDate: 'yesterday', weight: 64500 } }] })).toEqual([])
  })

  it('keeps a weight of exactly 20 and of exactly 400 kg', () => {
    const raw = { dailyWeightSummaries: [{ latestWeight: { calendarDate: '2026-12-18', weight: 20000 } }, { latestWeight: { calendarDate: '2026-12-19', weight: 400000 } }] }
    expect(parseWeightRange(raw).map((d) => d.weightKg)).toEqual([20, 400])
  })

  it('weighs in grams before it rounds, so 19 960 g and 400 040 g are no weights', () => {
    const raw = { dailyWeightSummaries: [{ latestWeight: { calendarDate: '2026-12-18', weight: 19960 } }, { latestWeight: { calendarDate: '2026-12-19', weight: 400040 } }] }
    expect(parseWeightRange(raw)).toEqual([])
  })

  it('has no day for a date the calendar does not have', () => {
    const raw = { dailyWeightSummaries: [{ latestWeight: { calendarDate: '2026-02-30', weight: 64500 } }, { latestWeight: { calendarDate: '2026-13-45', weight: 64500 } }] }
    expect(parseWeightRange(raw)).toEqual([])
  })
})

describe('parseDailySummary', () => {
  it('reads the day, adds the two intensity minutes and never looks at the food log', () => {
    const out = parseDailySummary(DAILY_SUMMARY)
    expect(out).toEqual({ steps: 9204, distanceM: 7420.5, activeKcal: 512, bmrKcal: 1520, intensityMinutes: 42, rhr: 52 })
    expect(out).not.toHaveProperty('consumedKilocalories')
  })

  it('answers with nulls for a payload that is missing or malformed', () => {
    const empty = { steps: null, distanceM: null, activeKcal: null, bmrKcal: null, intensityMinutes: null, rhr: null }
    expect(parseDailySummary(null)).toEqual(empty)
    expect(parseDailySummary({})).toEqual(empty)
    expect(parseDailySummary({ totalSteps: '9204', activeKilocalories: NaN, moderateIntensityMinutes: 30 })).toEqual({ ...empty, intensityMinutes: 30 })
  })
})

describe('parseSleep', () => {
  it('reads the night from the sleep DTO and the overnight numbers beside it', () => {
    expect(parseSleep(SLEEP)).toEqual({
      score: 82,
      qualifier: 'GOOD',
      durationSec: 27000,
      deepSec: 5400,
      lightSec: 15000,
      remSec: 6000,
      awakeSec: 600,
      avgHr: 55,
      avgSpO2: 96,
      avgRespiration: 14.5,
      restingHr: 52,
      avgOvernightHrv: 48,
      hrvStatus: 'BALANCED',
      bodyBatteryChange: 18,
    })
  })

  it('keeps a negative Body Battery change: it is a delta, not a reading', () => {
    // a night that drained the Body Battery is a real, negative change
    expect(parseSleep({ ...SLEEP, bodyBatteryChange: -12 })?.bodyBatteryChange).toBe(-12)
    // and one Garmin never sent is still nothing
    expect(parseSleep({ dailySleepDTO: SLEEP.dailySleepDTO })?.bodyBatteryChange).toBeNull()
  })

  it('has no night without a sleep DTO, and none when every field of one is unreadable', () => {
    expect(parseSleep(null)).toBeNull()
    expect(parseSleep({})).toBeNull()
    expect(parseSleep({ dailySleepDTO: null, restingHeartRate: 52 })).toBeNull()
    expect(parseSleep({ dailySleepDTO: { sleepScores: { overall: { value: '82' } }, sleepTimeSeconds: '27000' }, hrvStatus: 7 })).toBeNull()
  })

  it('nulls a field of the wrong type and keeps the rest of the night', () => {
    expect(parseSleep({ dailySleepDTO: { sleepScores: { overall: { value: '82', qualifierKey: 'GOOD' } }, sleepTimeSeconds: 27000, deepSleepSeconds: '5400' }, hrvStatus: 7 })).toEqual({
      score: null,
      qualifier: 'GOOD',
      durationSec: 27000,
      deepSec: null,
      lightSec: null,
      remSec: null,
      awakeSec: null,
      avgHr: null,
      avgSpO2: null,
      avgRespiration: null,
      restingHr: null,
      avgOvernightHrv: null,
      hrvStatus: null,
      bodyBatteryChange: null,
    })
  })
})

describe('parseHrv', () => {
  it('reads the summary and keeps the baseline as Garmin sent it', () => {
    const out = parseHrv(HRV)
    expect(out).toEqual({ status: 'BALANCED', lastNightMs: 48, weeklyAvgMs: 45, lastNight5MinHighMs: 80, baseline: { lowUpper: 30, balancedLow: 38, balancedUpper: 60 } })
    expect(out?.baseline).toBe(HRV.hrvSummary.baseline)
  })

  it('has no summary without one, and none when every field of one is unreadable', () => {
    expect(parseHrv(null)).toBeNull()
    expect(parseHrv({})).toBeNull()
    expect(parseHrv({ hrvSummary: { status: 1, lastNightAvg: '48' } })).toBeNull()
  })

  it('nulls a field of the wrong type and keeps the rest of the summary', () => {
    expect(parseHrv({ hrvSummary: { status: 'BALANCED', lastNightAvg: '48' } })).toEqual({ status: 'BALANCED', lastNightMs: null, weeklyAvgMs: null, lastNight5MinHighMs: null, baseline: null })
  })
})

describe('parseStress', () => {
  it('reads the stress of the day and the Body Battery from the level column', () => {
    expect(parseStress(STRESS)).toEqual({ stress: { avg: 28, max: 74 }, bodyBattery: { min: 41, max: 87, current: 55 } })
  })

  it('takes the level column from the descriptors, not from a fixed place', () => {
    const raw = {
      bodyBatteryValueDescriptorsDTOList: [
        { key: 'timestamp', index: 0 },
        { key: 'bodyBatteryLevel', index: 1 },
        { key: 'bodyBatteryStatus', index: 2 },
      ],
      bodyBatteryValuesArray: [
        [1766544000000, 40, 1],
        [1766547600000, 90, 2],
      ],
    }
    expect(parseStress(raw).bodyBattery).toEqual({ min: 40, max: 90, current: 90 })
  })

  it('has no stress and no Body Battery for a payload it cannot read', () => {
    expect(parseStress(null)).toEqual({ stress: null, bodyBattery: null })
    expect(parseStress({})).toEqual({ stress: null, bodyBattery: null })
    expect(parseStress({ avgStressLevel: 28 })).toEqual({ stress: { avg: 28, max: null }, bodyBattery: null })
    expect(parseStress({ bodyBatteryValueDescriptorsDTOList: [{ key: 'timestamp', index: 0 }], bodyBatteryValuesArray: [[1766544000000]] }).bodyBattery).toBeNull()
    expect(parseStress({ bodyBatteryValueDescriptorsDTOList: [{ key: 'bodyBatteryLevel', index: 1 }], bodyBatteryValuesArray: [[1766544000000, 'high']] }).bodyBattery).toBeNull()
  })

  it('reads a negative stress level as not measured, and keeps a level of zero', () => {
    expect(parseStress({ avgStressLevel: -1, maxStressLevel: -2 })).toEqual({ stress: null, bodyBattery: null })
    expect(parseStress({ avgStressLevel: 0, maxStressLevel: 0 })).toEqual({ stress: { avg: 0, max: 0 }, bodyBattery: null })
  })

  it('leaves Garmin\'s not-measured rows out of the Body Battery', () => {
    const descriptors = STRESS.bodyBatteryValueDescriptorsDTOList
    expect(
      parseStress({
        bodyBatteryValueDescriptorsDTOList: descriptors,
        bodyBatteryValuesArray: [
          [1766544000000, 1, -1, 2],
          [1766547600000, 1, 62, 2],
          [1766551200000, 2, 41, 2],
          [1766554800000, 1, -1, 2],
          [1766558400000, 1, 55, 2],
          [1766562000000, 1, -2, 2],
        ],
      }),
    ).toEqual({ stress: null, bodyBattery: { min: 41, max: 62, current: 55 } })

    expect(
      parseStress({
        bodyBatteryValueDescriptorsDTOList: descriptors,
        bodyBatteryValuesArray: [
          [1766544000000, 1, -1, 2],
          [1766547600000, 1, -2, 2],
        ],
      }),
    ).toEqual({ stress: null, bodyBattery: null })
  })

  it('reads a series far longer than a day of readings has, without throwing', () => {
    const rows = Array.from({ length: 150_000 }, (_, i) => [1766544000000 + i * 1000, 1, i % 100, 2])
    const out = parseStress({ bodyBatteryValueDescriptorsDTOList: STRESS.bodyBatteryValueDescriptorsDTOList, bodyBatteryValuesArray: rows })
    expect(out.bodyBattery).toEqual({ min: 0, max: 99, current: 99 })
  })
})

describe('parseTrainingStatus', () => {
  it('reads VO2 max and keeps the status and the load balance as Garmin sent them', () => {
    const out = parseTrainingStatus(TRAINING)
    expect(out).toEqual({
      vo2Max: 52.3,
      status: { '3000000000': { trainingStatus: 'PRODUCTIVE' } },
      loadBalance: { '3000000000': { trainingLoadBalance: 'OPTIMAL' } },
    })
    expect(out?.status).toBe(TRAINING.mostRecentTrainingStatus.latestTrainingStatusData)
    expect(out?.loadBalance).toBe(TRAINING.mostRecentTrainingLoadBalance.metricsTrainingLoadBalanceDTOMap)
  })

  it('has nothing to store when Garmin sent none of it', () => {
    expect(parseTrainingStatus(null)).toBeNull()
    expect(parseTrainingStatus({})).toBeNull()
    expect(parseTrainingStatus({ mostRecentVO2Max: {}, mostRecentTrainingStatus: {} })).toBeNull()
    expect(parseTrainingStatus({ mostRecentVO2Max: { generic: { vo2MaxPreciseValue: '52.3' } }, mostRecentTrainingStatus: { latestTrainingStatusData: {} } })).toBeNull()
  })

  it('keeps an empty map beside a number, and nulls a field of the wrong type', () => {
    expect(parseTrainingStatus({ mostRecentVO2Max: { generic: { vo2MaxPreciseValue: 52.3 } }, mostRecentTrainingStatus: { latestTrainingStatusData: {} } })).toEqual({ vo2Max: 52.3, status: {}, loadBalance: null })
  })
})

describe('parseActivities', () => {
  it('reads the local date, the minutes and the type of each activity', () => {
    expect(parseActivities(ACTIVITIES)).toEqual([
      { activityId: '12345678', date: '2026-12-24', type: 'running', name: 'Morning Run', minutes: 45, distanceM: 8043.2, kcal: 512, avgHr: 142, maxHr: 171 },
      { activityId: '12345679', date: '2026-12-23', type: 'strength_training', name: 'Strength Training', minutes: null, distanceM: null, kcal: null, avgHr: null, maxHr: null },
    ])
  })

  it('has no row for a payload it cannot read, and never throws', () => {
    expect(parseActivities(null)).toEqual([])
    expect(parseActivities({})).toEqual([])
    expect(parseActivities([null, 'run', { activityId: 1, startTimeLocal: '2026-12-24 06:09:18', activityType: {} }])).toEqual([])
  })

  it('has no row for a start time that is no day of the calendar', () => {
    const raw = [
      { activityId: 1, activityName: 'Yesterday', startTimeLocal: 'yesterday 06:09:18', activityType: { typeKey: 'running' } },
      { activityId: 2, activityName: 'No such day', startTimeLocal: '2026-02-30 06:09:18', activityType: { typeKey: 'running' } },
      { activityId: 3, activityName: 'Month thirteen', startTimeLocal: '2026-13-45 06:09:18', activityType: { typeKey: 'running' } },
    ]
    expect(parseActivities(raw)).toEqual([])
  })
})

describe('parseExerciseSets', () => {
  it('counts the working sets, adds up their volume and keeps the raw payload', () => {
    const out = parseExerciseSets(EXERCISE_SETS)
    expect(out.sets).toBe(3)
    expect(out.volumeKg).toBe(1800)
    expect(out.raw).toBe(EXERCISE_SETS)
    expect(out.lifts).toEqual([{ exercise: 'BARBELL_BENCH_PRESS', category: 'BENCH_PRESS', e1rm: e1rm(60, 10) }])
    expect(out.lifts[0].e1rm).toBeCloseTo(80, 6)
  })

  it('keeps the best estimate of each exercise, whatever its own name', () => {
    const out = parseExerciseSets({
      activityId: 12345679,
      exerciseSets: [
        bench(10, 60000),
        bench(5, 70000),
        { setType: 'ACTIVE', repetitionCount: 5, weight: 140000, exercises: [{ name: 'BARBELL_BACK_SQUAT', category: 'SQUAT' }] },
        // a name openGym does not track keeps its estimate too: the training view decides what it is
        { setType: 'ACTIVE', repetitionCount: 8, weight: 40000, exercises: [{ name: 'LEG_CURL' }] },
        { setType: 'ACTIVE', repetitionCount: 10, weight: 30000, exercises: [] },
      ],
    })
    expect(out.sets).toBe(5)
    expect(out.volumeKg).toBe(600 + 350 + 700 + 320 + 300)
    expect(out.lifts).toEqual([
      { exercise: 'BARBELL_BENCH_PRESS', category: 'BENCH_PRESS', e1rm: e1rm(70, 5) },
      { exercise: 'BARBELL_BACK_SQUAT', category: 'SQUAT', e1rm: e1rm(140, 5) },
      { exercise: 'LEG_CURL', category: null, e1rm: e1rm(40, 8) },
    ])
  })

  it('estimates nothing above twelve reps, and reads a set without a number as no work', () => {
    const out = parseExerciseSets({
      exerciseSets: [
        bench(15, 60000),
        { setType: 'ACTIVE', repetitionCount: 10, exercises: [{ name: 'BARBELL_BENCH_PRESS' }] },
        { setType: 'ACTIVE', repetitionCount: '10', weight: 60000, exercises: [{ name: 'BARBELL_BENCH_PRESS' }] },
      ],
    })
    expect(out.sets).toBe(3)
    expect(out.volumeKg).toBe(900)
    expect(out.lifts).toEqual([])
  })

  it('keeps the volume and the estimate unrounded', () => {
    const out = parseExerciseSets({ exerciseSets: [bench(3, 60050)] })
    expect(out.volumeKg).toBe((60050 / 1000) * 3)
    expect(out.volumeKg).toBeCloseTo(180.15, 10)
    expect(out.lifts[0].e1rm).toBe(e1rm(60050 / 1000, 3))
    expect(out.lifts[0].e1rm).toBeCloseTo(66.055, 10)
  })

  it('reads a payload that is nothing but the list of sets', () => {
    expect(parseExerciseSets(EXERCISE_SETS.exerciseSets)).toEqual({ sets: 3, volumeKg: 1800, lifts: [{ exercise: 'BARBELL_BENCH_PRESS', category: 'BENCH_PRESS', e1rm: e1rm(60, 10) }], raw: EXERCISE_SETS.exerciseSets })
  })

  it('answers with an empty session for a payload it cannot read, and never throws', () => {
    const empty = { sets: 0, volumeKg: 0, lifts: [] }
    expect(parseExerciseSets(null)).toEqual({ ...empty, raw: null })
    expect(parseExerciseSets({ activityId: 1 })).toEqual({ ...empty, raw: { activityId: 1 } })
    expect(parseExerciseSets({ exerciseSets: [null, 'set', { setType: 'REST' }] })).toEqual({ ...empty, raw: { exerciseSets: [null, 'set', { setType: 'REST' }] } })
  })
})

describe('Garmin\'s not-measured numbers', () => {
  it('reads a negative number as nothing measured in every number the card and the scale row show', () => {
    // the scale row: a day with a weight and nothing measured beside it
    expect(parseWeightRange({ dailyWeightSummaries: [{ latestWeight: { calendarDate: '2026-12-18', weight: 64500, bodyFat: -1, bodyWater: -2, visceralFat: -1 } }] })).toEqual([
      { date: '2026-12-18', weightKg: 64.5, bodyFat: null, muscleMassKg: null, boneMassKg: null, bodyWater: null, visceralFat: null },
    ])
    // the day's resting heart rate, where zero is a reading
    expect(parseDailySummary({ restingHeartRate: -1 }).rhr).toBeNull()
    expect(parseDailySummary({ restingHeartRate: 0 }).rhr).toBe(0)
    // last night: what was measured stays, what was not is gone (the Body Battery change is a delta,
    // so it is not filtered: it has a test of its own above)
    expect(parseSleep({ dailySleepDTO: { sleepScores: { overall: { value: 82, qualifierKey: 'GOOD' } }, sleepTimeSeconds: -1, deepSleepSeconds: -1, lightSleepSeconds: -1, remSleepSeconds: -1, awakeSleepSeconds: -1, avgHeartRate: 55, averageSpO2Value: -1, averageRespirationValue: -1 }, restingHeartRate: -1, avgOvernightHrv: -1, hrvStatus: 'BALANCED' })).toEqual({
      score: 82,
      qualifier: 'GOOD',
      durationSec: null,
      deepSec: null,
      lightSec: null,
      remSec: null,
      awakeSec: null,
      avgHr: 55,
      avgSpO2: null,
      avgRespiration: null,
      restingHr: null,
      avgOvernightHrv: null,
      hrvStatus: 'BALANCED',
      bodyBatteryChange: null,
    })
    // a night with nothing measured in it at all is no night
    expect(parseSleep({ dailySleepDTO: { sleepScores: { overall: { value: -1 } }, sleepTimeSeconds: -1, avgHeartRate: -1 }, avgOvernightHrv: -1 })).toBeNull()
    // and the HRV summary
    expect(parseHrv({ hrvSummary: { status: 'BALANCED', lastNightAvg: -1, weeklyAvg: -2, lastNight5MinHigh: -1, baseline: { lowUpper: 30 } } })).toEqual({ status: 'BALANCED', lastNightMs: null, weeklyAvgMs: null, lastNight5MinHighMs: null, baseline: { lowUpper: 30 } })
  })

  it('reads a not-measured muscle mass and bone mass as nothing, not as zero kilograms', () => {
    // Garmin writes its -1 in grams: turned into kilograms without the filter it would be a real 0 kg
    expect(parseWeightRange({ dailyWeightSummaries: [{ latestWeight: { calendarDate: '2026-12-18', weight: 64500, muscleMass: -1, boneMass: -2 } }] })).toEqual([
      { date: '2026-12-18', weightKg: 64.5, bodyFat: null, muscleMassKg: null, boneMassKg: null, bodyWater: null, visceralFat: null },
    ])
    // and what it did measure is still grams turned into kilograms
    expect(parseWeightRange({ dailyWeightSummaries: [{ latestWeight: { calendarDate: '2026-12-18', weight: 64500, muscleMass: 30399, boneMass: 3210 } }] })[0]).toMatchObject({ muscleMassKg: 30.4, boneMassKg: 3.2 })
  })
})

describe('GARMIN_LIFT_KEYS', () => {
  it('maps the names of Garmin\'s own taxonomy to the lifts openGym tracks', () => {
    expect(GARMIN_LIFT_KEYS).toEqual({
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
    })
  })

  it('only ever names a lift openGym knows', () => {
    for (const key of Object.values(GARMIN_LIFT_KEYS)) expect(Object.values(LIFTS)).toContain(key)
  })
})

describe('liftKeyFor', () => {
  it('finds the key of an exercise openGym tracks, and none for one it does not', () => {
    expect(liftKeyFor('BARBELL_BENCH_PRESS')).toBe('bench')
    expect(liftKeyFor('LEG_PRESS')).toBe('legPress')
    expect(liftKeyFor('BARBELL_HIP_THRUST_ON_FLOOR')).toBe('hipThrust')
    expect(liftKeyFor('LEG_CURL')).toBeNull()
    expect(liftKeyFor('')).toBeNull()
  })

  it('answers null for a name that is only a member of the object prototype', () => {
    // the map is a plain object literal, so an inherited member must never be read as a lift key
    for (const inherited of ['toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf']) {
      expect(liftKeyFor(inherited), inherited).toBeNull()
    }
  })
})
