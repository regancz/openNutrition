'use client'
// Tape measurements and body fat on the Stats screen: the latest of each, what changed, the waist to
// height ratio and a tape estimate of body fat when nothing measured it. The scale says what you weigh;
// the tape says what it is made of.
import { useMemo, useState } from 'react'
import { useApp } from '@/components/AppProvider'
import Icon from '@/components/Icon'
import { LineChart } from '@/components/LineChart'
import { SwipeRow } from '@/components/SwipeRow'
import { DatePill, NumberInput, Sheet, Skeleton, errorText, toast } from '@/components/ui'
import { api, invalidate, useApi } from '@/lib/client/api'
import { addDays, localISO, relDay } from '@/lib/client/format'
import { newestBodyFatDay } from '@/lib/garmin'
import { CM_PER_IN, MEASURE_KINDS, navyBodyFat, waistToHeight, type MeasureKind } from '@/lib/measurements'
import type { MessageKey } from '@/i18n'

interface Row {
  id: string
  date: string
  kind: MeasureKind
  value: number
}

const ms = (iso: string) => Date.parse(iso + 'T12:00:00Z')

export function MeasurementsCard({ short, monthName }: { short: (d: string) => string; monthName: (m: number) => string }) {
  const { t, fmt, user } = useApp()
  const today = localISO()
  const data = useApi<{ items: Row[] }>(`/api/v1/measurements?from=${addDays(today, -365)}&to=${today}`)
  // the scale's own body fat, beside the tape: a request that failed (the app on the phone alone has
  // no Garmin route) or an account that is not linked reads as no scale
  const body = useApi<{ linked: boolean; days: { date: string; bodyFat: number | null }[] }>(`/api/v1/integration/garmin/body?from=${addDays(today, -365)}&to=${today}`)
  const [log, setLog] = useState(false)
  const [open, setOpen] = useState<MeasureKind | null>(null)
  const [date, setDate] = useState(today)
  const [vals, setVals] = useState<Partial<Record<MeasureKind, number | null>>>({})
  const imperial = user.unitSystem === 'imperial'
  const profile = user.settings.profile

  const unitOf = (k: MeasureKind) => (k === 'bodyFat' ? '%' : imperial ? 'in' : 'cm')
  const show = (k: MeasureKind, cm: number) => (k === 'bodyFat' || !imperial ? cm : cm / CM_PER_IN)
  const store = (k: MeasureKind, v: number) => (k === 'bodyFat' || !imperial ? v : v * CM_PER_IN)
  const label = (k: MeasureKind) => t(`measure.${k}` as MessageKey)

  const byKind = useMemo(() => {
    const m = new Map<MeasureKind, Row[]>()
    for (const r of data.data?.items ?? []) m.set(r.kind, [...(m.get(r.kind) ?? []), r])
    return m
  }, [data.data])
  const latest = (k: MeasureKind) => byKind.get(k)?.at(-1)
  const kinds = MEASURE_KINDS.filter((k) => byKind.has(k))

  const whtr = waistToHeight(latest('waist')?.value, profile?.heightCm)
  // the tape estimate (#11): shown unless a measured body fat is at least as recent as the tape
  const tapeDate = [latest('neck')?.date, latest('waist')?.date].filter(Boolean).sort().at(-1)
  const measuredNewer = !!latest('bodyFat') && !!tapeDate && latest('bodyFat')!.date >= tapeDate
  const navy = measuredNewer ? null : navyBodyFat(profile?.sex, profile?.heightCm, { neck: latest('neck')?.value, waist: latest('waist')?.value, hips: latest('hips')?.value })
  // the newest day the scale sent a body fat for, read-only, and never one of the measurements above,
  // so the tape estimate and its "measured is newer" test stay as they were. A day the scale weighed
  // without measuring a body fat must not hide the last day that has one.
  const scaleFat = !body.error && body.data?.linked ? newestBodyFatDay(body.data.days) : null
  // started on the tape but the estimate cannot be made yet: say what is missing
  const navyMissing = navy !== null || measuredNewer || (!latest('neck') && !latest('waist'))
    ? []
    : [
        !latest('neck') && label('neck'),
        !latest('waist') && label('waist'),
        profile?.sex === 'female' && !latest('hips') && label('hips'),
        (profile?.sex !== 'male' && profile?.sex !== 'female') && t('measure.navyNeedsSex'),
        !profile?.heightCm && t('welcome.height'),
      ].filter((x): x is string => !!x)

  function startLog() {
    setDate(today)
    setVals({})
    setLog(true)
  }
  async function save() {
    const todo = MEASURE_KINDS.filter((k) => vals[k])
    try {
      for (const k of todo) await api('/api/v1/measurements', { body: { date, kind: k, value: Math.round(store(k, vals[k]!) * 10) / 10 } })
      invalidate('/api/v1/measurements')
      setLog(false)
      toast(t('common.saved'))
    } catch (e) {
      toast(errorText(e, t), true)
    }
  }
  async function remove(r: Row) {
    try {
      await api(`/api/v1/measurements/${r.id}`, { method: 'DELETE' })
      toast(t('common.deleted'), false, {
        label: t('common.undo'),
        run: () =>
          void api('/api/v1/measurements', { body: { date: r.date, kind: r.kind, value: r.value } })
            .then(() => invalidate('/api/v1/measurements'))
            .catch((e) => toast(errorText(e, t), true)),
      })
      invalidate('/api/v1/measurements')
    } catch (e) {
      toast(errorText(e, t), true)
    }
  }

  const change = (k: MeasureKind) => {
    const rows = byKind.get(k)!
    if (rows.length < 2) return null
    const first = rows[0]
    const d = show(k, rows.at(-1)!.value) - show(k, first.value)
    if (Math.abs(d) < 0.05) return t('measure.same', { date: fmt.date(first.date, { day: 'numeric', month: 'short' }) })
    return t('measure.since', { v: `${d > 0 ? '+' : '−'}${fmt.num(Math.abs(d), 1)} ${unitOf(k)}`, date: fmt.date(first.date, { day: 'numeric', month: 'short' }) })
  }

  const openRows = open ? byKind.get(open) ?? [] : []
  return (
    <section className="card" aria-labelledby="m-h">
      <div className="row-between flex-wrap mb-2">
        <h2 id="m-h" className="h-ic !m-0"><Icon name="target" />{t('measure.title')}</h2>
        <button className="btn sm" onClick={startLog}><Icon name="plus" /> {t('measure.log')}</button>
      </div>
      {!data.data && <Skeleton h={60} />}
      {data.data && !kinds.length && <p className="small muted">{t('measure.empty')}</p>}
      {kinds.length > 0 && (
        <div className="sect-b">
          {kinds.map((k) => (
            <button key={k} className="lrow tap w-full text-left" onClick={() => setOpen(k)}>
              <span className="lrow-m">
                <span className="lrow-t">{label(k)}</span>
                <span className="lrow-s">{change(k) ?? fmt.date(latest(k)!.date, { day: 'numeric', month: 'short' })}</span>
              </span>
              <span className="lrow-v num">{fmt.num(show(k, latest(k)!.value), 1)} <small className="dim">{unitOf(k)}</small></span>
              <span className="lrow-c"><Icon name="chevronRight" /></span>
            </button>
          ))}
          {whtr !== null && (
            <div className="lrow">
              <span className="lrow-m">
                <span className="lrow-t">{t('measure.whtr')}</span>
                <span className="lrow-s">{t('measure.whtrHint')}</span>
              </span>
              <span className="lrow-v num" style={{ color: whtr < 0.5 ? 'var(--green-t)' : whtr < 0.6 ? 'var(--yellow-t)' : 'var(--orange-t)' }}>{fmt.num(whtr, 2)}</span>
            </div>
          )}
          {navy !== null && (
            <div className="lrow">
              <span className="lrow-m">
                <span className="lrow-t">{t('measure.navy')}</span>
                <span className="lrow-s">{t('measure.navyHint')}</span>
              </span>
              <span className="lrow-v num">≈ {fmt.num(navy, 1)} <small className="dim">%</small></span>
            </div>
          )}
          {navyMissing.length > 0 && (
            <div className="lrow">
              <span className="lrow-m">
                <span className="lrow-t">{t('measure.navy')}</span>
                <span className="lrow-s">{t('measure.navyMissing', { list: navyMissing.join(', ') })}</span>
              </span>
            </div>
          )}
        </div>
      )}
      {/* the scale's row stands on its own: someone who only steps on a scale has no tape rows */}
      {scaleFat && (
        <div className="sect-b mt-2">
          <div className="lrow">
            <span className="lrow-m">
              <span className="lrow-t">{t('measure.garminBodyFat')}</span>
              <span className="lrow-s">{fmt.date(scaleFat.date, { day: 'numeric', month: 'short' })}</span>
            </span>
            <span className="lrow-v num">{fmt.num(scaleFat.bodyFat, 1)} <small className="dim">%</small></span>
          </div>
        </div>
      )}

      <Sheet open={log} onClose={() => setLog(false)} title={t('measure.log')}>
        <p className="small muted mb-3">{t('measure.hint')}</p>
        <div className="sect-b mb-3">
          <div className="lrow">
            <span className="lrow-m"><span className="lrow-t">{t('common.date')}</span></span>
            <DatePill value={date} onChange={setDate} label={t('common.date')} max={today} format={(d) => relDay(d, t, fmt.date)} />
          </div>
          {MEASURE_KINDS.map((k) => (
            <label key={k} className="lrow" htmlFor={`m-${k}`}>
              <span className="lrow-m"><span className="lrow-t">{label(k)}</span></span>
              <span className="flex items-center gap-2">
                <NumberInput
                  id={`m-${k}`}
                  className="field on2 !w-24 text-right"
                  value={vals[k] ?? null}
                  onChange={(v) => setVals((s) => ({ ...s, [k]: v }))}
                  placeholder={latest(k) ? fmt.num(show(k, latest(k)!.value), 1) : ''}
                  ariaLabel={label(k)}
                />
                <span className="small dim w-6">{unitOf(k)}</span>
              </span>
            </label>
          ))}
        </div>
        <button className="btn primary" disabled={!MEASURE_KINDS.some((k) => vals[k])} onClick={save}>{t('common.save')}</button>
      </Sheet>

      <Sheet open={open !== null} onClose={() => setOpen(null)} title={open ? label(open) : ''} full>
        {open && (
          <>
            <LineChart
              points={openRows.map((r) => ({ t: ms(r.date), y: show(open, r.value), d: r.date }))}
              h={160}
              unit={unitOf(open)}
              formatValue={(v) => fmt.num(v, 1)}
              formatDate={short}
              monthName={monthName}
              empty={t('measure.empty')}
              label={label(open)}
            />
            <div className="sect-b mt-3">
              {[...openRows].reverse().map((r) => (
                <SwipeRow key={r.id} onDelete={() => remove(r)} deleteLabel={t('common.delete')}>
                  <div className="lrow">
                    <span className="lrow-m">
                      <span className="lrow-t num">{fmt.num(show(r.kind, r.value), 1)} {unitOf(r.kind)}</span>
                      <span className="lrow-s">{fmt.date(r.date)}</span>
                    </span>
                    <button className="iconbtn" aria-label={t('common.delete')} onClick={() => remove(r)}><Icon name="trash" /></button>
                  </div>
                </SwipeRow>
              ))}
            </div>
          </>
        )}
      </Sheet>
    </section>
  )
}
