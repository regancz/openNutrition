'use client'
// Calendar in the Apple Calendar manner: week, month and year, swipe sideways to move, tap a
// month in the year to open it. Every day carries its three rings (energy, protein, carbs)
// against that day's targets, so closed rings show at a glance which days hit the goals.
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useRef } from 'react'
import { ActivityRings, ringProgress } from '@/components/ActivityRings'
import { ringColor, ringSpecs, userRings, type RingConf, type RingValues } from '@/lib/client/rings'
import { useApp } from '@/components/AppProvider'
import Icon from '@/components/Icon'
import { Segmented } from '@/components/ui'
import { useApi } from '@/lib/client/api'
import { addDays, localISO } from '@/lib/client/format'
import { useSwipeNav } from '@/lib/client/useSwipeNav'
import type { MessageKey } from '@/i18n'
import { intlLocale } from '@/i18n/locales'
import type { TrainingView } from '@/modules/integration/training'
import { trainingLabel, trainingOf } from '@/lib/client/training'

type View = 'week' | 'month' | 'year'
type RingDay = RingValues & { date: string; logged: boolean; partial: string[] }

const dow = (iso: string) => (new Date(iso + 'T12:00:00Z').getUTCDay() + 6) % 7 // Monday = 0
const weekStart = (iso: string) => addDays(iso, -dow(iso))
const monthStart = (iso: string) => iso.slice(0, 8) + '01'
const addMonths = (iso: string, n: number) => {
  const d = new Date(monthStart(iso) + 'T12:00:00Z')
  d.setUTCMonth(d.getUTCMonth() + n)
  return d.toISOString().slice(0, 10)
}
const monthEnd = (iso: string) => addDays(addMonths(iso, 1), -1)

function range(view: View, anchor: string): [string, string] {
  if (view === 'week') return [weekStart(anchor), addDays(weekStart(anchor), 6)]
  if (view === 'month') return [weekStart(monthStart(anchor)), addDays(weekStart(monthEnd(anchor)), 6)]
  return [anchor.slice(0, 4) + '-01-01', anchor.slice(0, 4) + '-12-31']
}

export default function CalendarPage() {
  const { t, fmt, user } = useApp()
  const params = useSearchParams()
  const router = useRouter()
  const today = localISO()
  const view = (['week', 'month', 'year'].includes(params.get('view') ?? '') ? params.get('view') : 'month') as View
  const anchor = /^\d{4}-\d{2}-\d{2}$/.test(params.get('d') ?? '') ? params.get('d')! : today
  const selected = params.get('sel')
  const [from, to] = range(view, anchor)
  const data = useApi<{ days: RingDay[] }>(`/api/v1/analytics/rings?from=${from}&to=${to}`)
  const training = useApi<TrainingView>(`/api/v1/integration/training?from=${from}&to=${to}`)
  // a request that failed is no training data (the on-phone build has no training route); every activity of a day is kept
  const trained = new Map<string, TrainingView['workouts']>()
  for (const w of trainingOf(training).workouts) trained.set(w.d, [...(trained.get(w.d) ?? []), w])
  const conf = userRings(user)
  const ringsFor = (d: RingDay | undefined) => ringSpecs(conf, d)
  const byDate = new Map((data.data?.days ?? []).map((d) => [d.date, d]))
  const pager = useRef<HTMLDivElement>(null)
  const locale = intlLocale(user.locale)

  // view state lives in the URL, changed in place (no server round trip per tap)
  const go = (v: View, d: string, sel?: string | null) => window.history.replaceState(null, '', `/calendar?view=${v}&d=${d}${sel ? `&sel=${sel}` : ''}`)
  const step = (n: number) => go(view, view === 'week' ? addDays(anchor, 7 * n) : view === 'month' ? addMonths(anchor, n) : `${Number(anchor.slice(0, 4)) + n}-01-01`, null)
  const nextStart = view === 'week' ? addDays(weekStart(anchor), 7) : view === 'month' ? addMonths(anchor, 1) : `${Number(anchor.slice(0, 4)) + 1}-01-01`
  useSwipeNav(pager, { onPrev: () => step(-1), onNext: () => step(1), canNext: nextStart <= today })

  const monthName = (iso: string, long = true) => new Intl.DateTimeFormat(locale, { month: long ? 'long' : 'short', timeZone: 'UTC' }).format(new Date(iso + 'T12:00:00Z'))
  const title = view === 'year' ? anchor.slice(0, 4) : view === 'month' ? `${monthName(anchor)} ${anchor.slice(0, 4)}` : `${monthName(weekStart(anchor))} ${weekStart(anchor).slice(0, 4)}`
  const weekdays = Array.from({ length: 7 }, (_, i) => new Intl.DateTimeFormat(locale, { weekday: 'narrow', timeZone: 'UTC' }).format(new Date(addDays('2026-10-05', i) + 'T12:00:00Z')))
  const inCurrent = today >= from && today <= to && (view !== 'month' || today.slice(0, 7) === anchor.slice(0, 7))
  const sel = selected ? byDate.get(selected) : undefined

  return (
    <>
      <header className="cal-hdr">
        <Link href="/" className="btn plain sm !px-0" aria-label={t('common.back')}>
          <Icon name="chevronLeft" /> {t('common.today')}
        </Link>
        {!inCurrent && (
          <button className="btn tinted xs" onClick={() => go(view, today, view === 'year' ? null : today)}>
            {t('cal.jumpToday')}
          </button>
        )}
      </header>
      <div className="cal-titlebar">
        <h1 className="cal-title" aria-live="polite">
          {title}
        </h1>
        <span className="flex gap-1">
          <button className="iconbtn" onClick={() => step(-1)} aria-label={t('cal.prev')}><Icon name="chevronLeft" /></button>
          <button className="iconbtn" onClick={() => step(1)} disabled={nextStart > today} aria-label={t('cal.next')}><Icon name="chevronRight" /></button>
        </span>
      </div>
      <div className="mb-4">
        <Segmented
          label={t('cal.view')}
          value={view}
          onChange={(v) => go(v, view === 'year' && v !== 'year' ? (anchor.slice(0, 4) === today.slice(0, 4) ? today : anchor) : anchor, selected)}
          options={(['week', 'month', 'year'] as const).map((v) => ({ value: v, label: t(`cal.${v}` as MessageKey) }))}
        />
      </div>

      <div ref={pager} className="cal-pager">
        {view === 'month' && (
          <div className="cal-month" role="grid" aria-label={title}>
            <div className="cal-wk" role="row">
              {weekdays.map((w, i) => (
                <span key={i} role="columnheader" className="cal-wd">{w}</span>
              ))}
            </div>
            {Array.from({ length: (Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1) / 7 }, (_, w) => w).map((w) => (
              <div key={w} className="cal-wk" role="row">
                {Array.from({ length: 7 }, (_, i) => addDays(from, w * 7 + i)).map((d) => {
                  const out = d.slice(0, 7) !== anchor.slice(0, 7)
                  return (
                    <button
                      key={d}
                      role="gridcell"
                      aria-selected={d === selected}
                      aria-label={dayLabel(d, byDate.get(d))}
                      className={'cal-day' + (out ? ' out' : '') + (d === today ? ' today' : '') + (d === selected ? ' sel' : '') + (d > today ? ' future' : '')}
                      // first tap selects and shows the day's rings, a second tap opens it
                      onClick={() => (d === selected ? router.push(d === today ? '/' : `/?date=${d}`) : go('month', anchor, d))}
                    >
                      <span className="cal-n">{Number(d.slice(8))}</span>
                      {trained.has(d) && <span className="cal-train" aria-label={trainingLabel(trained.get(d)!)}><Icon name="dumbbell" /></span>}
                      {!out && <ActivityRings rings={ringsFor(byDate.get(d))} size={34} animate={false} />}
                    </button>
                  )
                })}
              </div>
            ))}
          </div>
        )}

        {view === 'week' && (
          <section className="sect-b" aria-label={title}>
            {Array.from({ length: 7 }, (_, i) => addDays(from, i)).map((d) => {
              const day = byDate.get(d)
              return (
                <Link key={d} href={`/?date=${d}`} className={'lrow tap cal-row' + (d === today ? ' today' : '') + (d > today ? ' future' : '')} aria-label={dayLabel(d, day)}>
                  <span className="cal-row-d">
                    <span className="cal-row-w">{fmt.date(d, { weekday: 'short' })}</span>
                    <span className="cal-row-n">{Number(d.slice(8))}</span>
                  </span>
                  <ActivityRings rings={ringsFor(day)} size={46} />
                  <span className="lrow-m">
                    <RingValues day={day} compact />
                    {trained.has(d) && <span className="small text-acc-ink inline-flex items-center gap-1 mt-0.5"><Icon name="dumbbell" /> {trainingLabel(trained.get(d)!)}</span>}
                  </span>
                  <span className="lrow-c"><Icon name="chevronRight" /></span>
                </Link>
              )
            })}
          </section>
        )}

        {view === 'year' && (
          <div className="cal-year">
            {Array.from({ length: 12 }, (_, m) => `${anchor.slice(0, 4)}-${String(m + 1).padStart(2, '0')}-01`).map((ms) => {
              const start = weekStart(ms)
              const end = monthEnd(ms)
              const cells = Math.round((Date.parse(addDays(weekStart(end), 6)) - Date.parse(start)) / 86_400_000) + 1
              const isNow = ms.slice(0, 7) === today.slice(0, 7)
              return (
                <button key={ms} className="cal-ym" onClick={() => go('month', ms)} aria-label={`${monthName(ms)} ${ms.slice(0, 4)}`}>
                  <span className={'cal-ym-t' + (isNow ? ' now' : '')}>{monthName(ms, false)}</span>
                  <span className="cal-ym-g">
                    {Array.from({ length: cells }, (_, i) => addDays(start, i)).map((d) =>
                      d.slice(0, 7) !== ms.slice(0, 7) ? <i key={d} /> : <ActivityRings key={d} rings={ringsFor(byDate.get(d))} size={13} stroke={1.7} gap={0.5} animate={false} />,
                    )}
                  </span>
                </button>
              )
            })}
          </div>
        )}
      </div>

      {view === 'month' && selected && (
        <section className="card cal-detail vfade" aria-live="polite">
          <div className="flex items-center gap-4">
            <ActivityRings rings={ringsFor(sel)} size={92} label={dayLabel(selected, sel)} />
            <div className="flex-1 min-w-0">
              <div className="font-semibold text-[1.0625rem] mb-1">{fmt.date(selected, { weekday: 'long', day: 'numeric', month: 'long' })}</div>
              <RingValues day={sel} />
            </div>
          </div>
          <Link href={`/?date=${selected}`} className="btn tinted sm !w-full mt-3">
            {t('cal.openDay')} <Icon name="chevronRight" />
          </Link>
        </section>
      )}

      <div className="cal-legend small muted">
        {conf.map((r) => (
          <span key={r.metric}><i style={{ background: ringColor(r.color) }} />{metricLabel(r.metric)}</span>
        ))}
      </div>
      {data.data && !data.data.days.some((d) => Object.keys(d.targets).length) && (
        <p className="small muted text-center mt-2">
          {t('cal.noTargets')} <Link href="/settings/targets" className="text-acc-ink">{t('dash.setGoals')}</Link>
        </p>
      )}
    </>
  )

  function metricLabel(m: RingConf['metric']) {
    return m === 'supplements' ? t('tab.supplements') : t(`nutrient.${m}` as MessageKey)
  }
  function dayLabel(d: string, day: RingDay | undefined) {
    const parts = [fmt.date(d, { weekday: 'long', day: 'numeric', month: 'long' })]
    if (!hasData(day)) parts.push(t('cal.nothingLogged'))
    else
      conf.forEach((r) => {
        const g = day.targets[r.metric]
        if (g) parts.push(`${metricLabel(r.metric)} ${Math.round(ringProgress(day.values[r.metric], g) * 100)} %`)
      })
    return parts.join(', ')
  }
}

/** Something was logged: food, or at least one supplement dose taken (due doses alone are not data). */
function hasData(day: RingDay | undefined): day is RingDay {
  if (!day) return false
  return day.logged || Object.entries(day.values).some(([k, v]) => (k === 'supplements' ? (v ?? 0) > 0 : v !== undefined))
}

function RingValues({ day, compact }: { day: RingDay | undefined; compact?: boolean }) {
  const { t, fmt, user } = useApp()
  const conf = userRings(user)
  if (!hasData(day)) return <span className="small muted">{t('cal.nothingLogged')}</span>
  const row = (r: RingConf) => {
    const c = r.metric
    const v = day.values[c]
    const goal = day.targets[c]
    const n = (x: number) => (c === 'energy' ? fmt.energyNum(x) : c === 'water' ? fmt.num(x / 1000, 1) : fmt.num(x, 0))
    const unit = c === 'energy' ? fmt.energyUnit : c === 'supplements' ? '' : c === 'water' ? 'l' : 'g'
    if (c === 'supplements' && !goal) return null
    return (
      <span key={c} className="cal-val" style={{ '--c': ringColor(r.color) } as React.CSSProperties}>
        {!compact && <span className="muted truncate">{c === 'supplements' ? t('tab.supplements') : c === 'water' ? t('drinks.water') : t(`nutrient.${c}` as MessageKey)}</span>}
        <span className="num whitespace-nowrap">
          {day.partial.includes(c) && <span className="miss">≥ </span>}
          {v === undefined ? '?' : n(v)}
          {goal ? <span className="muted">/{n(goal)}</span> : null} {unit}
        </span>
      </span>
    )
  }
  return <span className={compact ? 'cal-vals compact' : 'cal-vals'}>{conf.map(row)}</span>
}
