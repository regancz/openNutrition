// What the screens read out of the Garmin rows a sync stored: the day the scale row beside the tape
// measurements shows, and the training status line of the Today card. Both are pure, so they are
// checked here without a browser; the copy they use is checked by the translations test.
import { describe, expect, it } from 'vitest'
import { newestBodyFatDay, trainingStatusOf } from '@/lib/garmin'

describe('newestBodyFatDay', () => {
  it('takes the newest day that has a body fat, not the newest day the scale sent', () => {
    const days = [
      { date: '2026-12-10', bodyFat: 18.2 },
      { date: '2026-12-20', bodyFat: 18.6 },
      { date: '2026-12-24', bodyFat: null }, // weighed, nothing measured beside it
    ]
    expect(newestBodyFatDay(days)).toEqual({ date: '2026-12-20', bodyFat: 18.6 })
  })

  it('has no day when no day carries one, and for an empty range', () => {
    expect(newestBodyFatDay([{ date: '2026-12-24', bodyFat: null }])).toBeNull()
    expect(newestBodyFatDay([])).toBeNull()
  })
})

describe('trainingStatusOf', () => {
  it('reads the status out of the map Garmin sends, whatever its keys are', () => {
    expect(trainingStatusOf({ vo2Max: 51.5, status: { '2026-12-24': { trainingStatus: 'PRODUCTIVE' } }, loadBalance: null })).toBe('PRODUCTIVE')
    expect(trainingStatusOf({ vo2Max: null, status: { '3000000000': { trainingStatus: 'RECOVERY', trainingStatusFeedbackPhrase: 'RECOVERY_1' } }, loadBalance: null })).toBe('RECOVERY')
    // one entry per device: the first that names a status is the one shown
    expect(trainingStatusOf({ vo2Max: null, status: { a: { deviceId: 1 }, b: { trainingStatus: 'UNPRODUCTIVE' } }, loadBalance: null })).toBe('UNPRODUCTIVE')
  })

  it('has no status when the map carries none, so the card draws no line', () => {
    expect(trainingStatusOf(null)).toBeNull()
    expect(trainingStatusOf(undefined)).toBeNull()
    expect(trainingStatusOf({ vo2Max: 51.5, status: null, loadBalance: null })).toBeNull()
    expect(trainingStatusOf({ vo2Max: null, status: {}, loadBalance: null })).toBeNull()
    expect(trainingStatusOf({ vo2Max: null, status: { '2026-12-24': { trainingStatus: 7 } }, loadBalance: null })).toBeNull()
    expect(trainingStatusOf({ vo2Max: null, status: 'PRODUCTIVE', loadBalance: null })).toBeNull()
    expect(trainingStatusOf({ vo2Max: null, status: [{ trainingStatus: 'PRODUCTIVE' }], loadBalance: null })).toBeNull()
    // an own field that happens to be named like a member of the object prototype is still a status,
    // and one that is only inherited is not read
    expect(trainingStatusOf({ vo2Max: null, status: { trainingStatus: 'toString' }, loadBalance: null })).toBe('toString')
    expect(trainingStatusOf({ vo2Max: null, status: Object.create({ trainingStatus: 'INHERITED' }), loadBalance: null })).toBeNull()
  })
})
