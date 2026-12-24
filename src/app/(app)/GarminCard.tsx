'use client'
// Today, as Garmin recorded it: last night's sleep and HRV, the day's Body Battery, resting heart
// rate, steps and active energy, and the activities of the day. Read-only: nothing here starts a
// sync, and no number on this card feeds a target. No linked account, no answer at all (the app on
// the phone alone has no Garmin route) or no day for today: the card is not drawn.
import { useApp } from '@/components/AppProvider'
import Icon from '@/components/Icon'
import { useApi } from '@/lib/client/api'
import { localISO } from '@/lib/client/format'
// the shapes the day is stored in; type imports, erased at compile time, so no server module reaches the client bundle
import type { GarminBodyBattery, GarminHrv, GarminSleep } from '@/db/schema'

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
    sleep: GarminSleep | null
    hrv: GarminHrv | null
    bodyBattery: GarminBodyBattery | null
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
  const { sleep, hrv, bodyBattery } = day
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
  // a day Garmin filled in with something this card does not show (a weigh-in, stress) draws nothing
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
