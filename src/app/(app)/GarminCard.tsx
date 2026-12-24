'use client'
// Today, as Garmin recorded it: last night's sleep and HRV, the day's Body Battery, stress, resting
// heart rate, steps, active energy, VO2 max, the training status, and the activities of the day.
// Read-only: nothing here starts a sync, and no number on this card feeds a target. No linked
// account, no answer at all (the app on the phone alone has no Garmin route) or no day for today:
// the card is not drawn.
import { useApp } from '@/components/AppProvider'
import Icon from '@/components/Icon'
import { useApi } from '@/lib/client/api'
import { localISO } from '@/lib/client/format'
import { trainingStatusOf } from '@/lib/garmin'
// the shapes the day is stored in; type imports, erased at compile time, so no server module reaches the client bundle
import type { GarminBodyBattery, GarminHrv, GarminSleep, GarminStress, GarminTraining } from '@/db/schema'

interface GarminActivity {
  activityId: string
  type: string | null
  name: string | null
  minutes: number | null
  kcal: number | null
  avgHr: number | null
  sets: number | null
}

interface GarminToday {
  linked: boolean
  date: string
  day: {
    rhr: number | null
    steps: number | null
    activeKcal: number | null
    vo2Max: number | null
    sleep: GarminSleep | null
    hrv: GarminHrv | null
    bodyBattery: GarminBodyBattery | null
    stress: GarminStress | null
    training: GarminTraining | null
  } | null
  activities: GarminActivity[]
}

/** One row of the card: what it is, what it adds up to, and the line under it. */
interface Line {
  key: string
  title: string
  sub?: string
  value?: string
}

export function GarminCard() {
  const { t, fmt } = useApp()
  // the person's own today, not the server's: a phone in New Zealand asks for its own day
  const r = useApi<GarminToday>(`/api/v1/integration/garmin/today?date=${localISO()}`)
  // a request that failed is no Garmin data, never an error to draw
  const answer = r.error ? null : (r.data ?? null)
  if (!answer?.linked || !answer.day) return null
  const { day, activities } = answer

  const lines: Line[] = []
  const { sleep, hrv, bodyBattery, stress } = day
  if (sleep && (sleep.score !== null || sleep.durationSec !== null)) {
    const minutes = sleep.durationSec !== null ? Math.round(sleep.durationSec / 60) : null
    lines.push({
      key: 'sleep',
      title: t('gm.card.sleep'),
      sub: minutes !== null ? t('gm.card.sleepHours', { h: Math.floor(minutes / 60), m: minutes % 60 }) : undefined,
      value: sleep.score !== null ? fmt.num(sleep.score, 0) : undefined,
    })
  }
  if (hrv && (hrv.status !== null || hrv.lastNightMs !== null))
    lines.push({ key: 'hrv', title: t('gm.card.hrv'), sub: hrv.status ?? undefined, value: hrv.lastNightMs !== null ? `${fmt.num(hrv.lastNightMs, 0)} ms` : undefined })
  if (bodyBattery && (bodyBattery.min !== null || bodyBattery.max !== null || bodyBattery.current !== null))
    lines.push({
      key: 'battery',
      title: t('gm.card.bodyBattery'),
      sub: bodyBattery.min !== null && bodyBattery.max !== null ? t('gm.card.bodyBatteryRange', { min: fmt.num(bodyBattery.min, 0), max: fmt.num(bodyBattery.max, 0) }) : undefined,
      value: bodyBattery.current !== null ? fmt.num(bodyBattery.current, 0) : undefined,
    })
  if (day.rhr !== null) lines.push({ key: 'rhr', title: t('gm.card.rhr'), value: `${fmt.num(day.rhr, 0)} bpm` })
  if (day.steps !== null) lines.push({ key: 'steps', title: t('gm.card.steps'), value: fmt.num(day.steps, 0) })
  if (day.activeKcal !== null) lines.push({ key: 'kcal', title: t('gm.card.activeKcal'), value: fmt.energy(day.activeKcal) })
  // stress: the average is the number, and both ends are named when Garmin sent both
  if (stress && (stress.avg !== null || stress.max !== null)) {
    const shown = stress.avg ?? stress.max
    lines.push({
      key: 'stress',
      title: t('gm.card.stress'),
      sub: stress.avg !== null && stress.max !== null ? t('gm.card.stressRange', { avg: fmt.num(stress.avg, 0), max: fmt.num(stress.max, 0) }) : undefined,
      value: shown !== null ? fmt.num(shown, 0) : undefined,
    })
  }
  if (day.vo2Max !== null) lines.push({ key: 'vo2max', title: t('gm.card.vo2Max'), value: fmt.num(day.vo2Max, 1) })
  // Garmin's own word for the day, when its status map carries one
  const status = trainingStatusOf(day.training)
  if (status) lines.push({ key: 'status', title: t('gm.card.trainingStatus'), value: status })
  // a day Garmin filled in with something this card does not show (a weigh-in, the load balance) draws nothing
  if (!lines.length && !activities.length) return null

  return (
    <section className="card" aria-labelledby="gm-h">
      <h2 id="gm-h" className="h-ic"><Icon name="heart" />{t('gm.card.title')}</h2>
      {lines.length > 0 && (
        <div className="sect-b">
          {lines.map((line) => (
            <div key={line.key} className="lrow">
              <span className="lrow-m">
                <span className="lrow-t">{line.title}</span>
                {line.sub && <span className="lrow-s">{line.sub}</span>}
              </span>
              {line.value && <span className="lrow-v num">{line.value}</span>}
            </div>
          ))}
        </div>
      )}
      {activities.length > 0 && (
        <>
          <div className="sec-t"><span className="h-ic"><Icon name="dumbbell" />{t('gm.card.activities')}</span></div>
          <div className="sect-b">
            {activities.map((a) => {
              const detail = [a.minutes !== null ? `${a.minutes} min` : null, a.kcal !== null ? fmt.energy(a.kcal) : null, a.sets !== null ? t('gm.card.sets', { n: a.sets }) : null].filter(Boolean).join(' · ')
              return (
                <div key={a.activityId} className="lrow">
                  <span className="lrow-m">
                    <span className="lrow-t clamp2">{a.name ?? a.type}</span>
                    {detail && <span className="lrow-s num">{detail}</span>}
                  </span>
                  {a.avgHr !== null && <span className="lrow-v num">{fmt.num(a.avgHr, 0)} bpm</span>}
                </div>
              )
            })}
          </div>
        </>
      )}
    </section>
  )
}
