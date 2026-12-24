'use client'
import { unitWord } from '@/components/units'
// Today: energy and macros against the user's own targets, the meal timeline, quick actions
// and today's supplements. Tracked, estimated and missing values are always told apart.
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { Fragment, useEffect, useRef, useState } from 'react'
import { useApp } from '@/components/AppProvider'
import { FoodSheet, lastPortion, logLast, sheetFoodFromEntry, sheetFoodFromFood } from '@/components/FoodSheet'
import { defaultMeal } from '@/components/AddSheet'
import { whatFits } from '@/lib/client/suggest'
import { nutrientsFor } from '@/lib/nutrients/calc'
import Icon from '@/components/Icon'
import { ActivityRings } from '@/components/ActivityRings'
import { GarminCard } from './GarminCard'
import { DrinkSheet, quickWater } from '@/components/DrinkSheet'
import { PlanDaySheet } from '@/components/PlanDaySheet'
import { dayText } from '@/lib/aiText'
import { copyText } from '@/lib/client/clipboard'
import { DayNote } from '@/components/DayNote'
import { WhatsNew } from '@/components/WhatsNew'
import { UpdateCard } from '@/components/UpdateCard'
import { mondayOf, weekBalance } from '@/lib/weekBalance'
import { FastingCard } from '@/components/FastingCard'
import { GettingStarted } from '@/components/GettingStarted'
import { SwipeRow } from '@/components/SwipeRow'
import { Bar, Empty, ErrorBox, Segmented, Sheet, Skeleton, toast, errorText, Tip } from '@/components/ui'
import { api, invalidate, useApi } from '@/lib/client/api'
import { addDays, localISO, PLAN_DAYS } from '@/lib/client/format'
import { useSwipeNav } from '@/lib/client/useSwipeNav'
import { MEAL_TINT, mealIcon, nutrientIcon } from '@/lib/client/icons'
import { ringColor, ringSpecs, userRings, type RingMetric, type RingValues } from '@/lib/client/rings'
import type { Day, Entry, Food, StackItem, Targets, Totals } from '@/lib/client/types'
import type { MessageKey } from '@/i18n'
import type { NutrientCode } from '@/lib/nutrients/registry'
import type { TrainingView } from '@/modules/integration/training'
import { trainingOf } from '@/lib/client/training'
import { syncDayToHealth } from '@/lib/client/appleHealth'
import { proteinFeedings, sessionKcal, usualStartMinutes } from '@/lib/training'
import { todayHidden, todayVisible, type TodayCard } from '@/lib/todayLayout'
import { moreNutrients, overviewColumns, overviewTiles, type OverviewTile, COMPACT_ROWS, isCompact } from '@/lib/overviewLayout'
import { NUTRIENT_BY_CODE } from '@/lib/nutrients/registry'
import { isLogged, newPlanId, plannedOn, weekdayOf, type MealPlanItem } from '@/lib/mealPlan'
import { usePatchMe } from './settings/usePatchMe'
import { markPeeked, peekDue, tourOpen, useTour } from '@/lib/client/tour'
import { nudgeSideways } from '@/lib/client/peek'

/** Undo a delete: the same food, amount, meal and day again (from the entry's own snapshot). */
async function logAgain(e: Entry) {
  const s = e.snapshot
  await api('/api/v1/diary/entries', {
    hint: { name: e.name, nutrients: e.nutrients },
    body: {
      date: e.date,
      mealSlot: e.mealSlot,
      amount: e.amount,
      unit: e.unit,
      sourceKind: 'copy',
      estimated: e.estimated,
      ...(e.recipeId ? { recipeId: e.recipeId } : e.foodId ? { foodId: e.foodId } : { snapshot: { name: e.name, brand: e.brand, source: s.source, basisUnit: s.basisUnit, nutrients: s.nutrients, servings: s.servings, defaultServingId: s.defaultServingId, license: s.license, attribution: s.attribution } }),
    },
  })
  invalidate('/api/v1/diary/', '/api/v1/analytics/')
}

export default function TodayPage() {
  const { t, fmt, user } = useApp()
  const params = useSearchParams()
  const today = localISO()
  // the past, today and up to a week of planning; anything further in the URL lands on today
  const asked = params.get('date') ?? today
  const date = asked > addDays(today, PLAN_DAYS) ? today : asked
  const day = useApi<Day>(`/api/v1/diary/${date}`)
  const targets = useApi<{ current: Targets | null; day?: DayKind }>(`/api/v1/me/targets?date=${date}`)
  const stack = useApi<{ items: StackItem[] }>(`/api/v1/stack?date=${date}`)
  // the latest weigh-in up to this day: protein per meal (0.4 g/kg) and a session's rough cost
  const weights = useApi<{ items: { date: string; weightKg: number }[] }>(`/api/v1/body-weights?from=${addDays(date, -90)}&to=${date}`)
  const lastKg = weights.data?.items.length ? weights.data.items[weights.data.items.length - 1].weightKg : null
  // the home-screen shortcut "Glass of water" opens /?water=250: log it once, then drop the query
  const shortcutMl = Number(params.get('water')) || 0
  const shortcutDone = useRef(false)
  useEffect(() => {
    if (!shortcutMl || shortcutMl > 2000 || shortcutDone.current) return
    shortcutDone.current = true
    window.history.replaceState(null, '', '/')
    quickWater(shortcutMl, localISO(), t).then(
      () => toast(t('drinks.logged', { ml: fmt.volume(shortcutMl), name: t('drinks.kind.water') })),
      (e: Error) => toast(e.message, true),
    )
  }, [shortcutMl, t, fmt])
  // neighbours preloaded, so a swipe lands on a filled card; asked for once the day itself is
  // there, so they never hold up the card on screen
  const prev = useApi<Day>(day.data ? `/api/v1/diary/${addDays(date, -1)}` : null)
  const prevMeals = prev.data?.meals.reduce((a, m) => a + m.entries.length, 0) ?? 0
  // the iPhone app with Apple Health switched on: the day shown (and the one before, often edited
  // the morning after) go there whenever they change; does nothing anywhere else
  useEffect(() => {
    if (day.data) void syncDayToHealth(day.data)
  }, [day.data])
  useEffect(() => {
    if (prev.data) void syncDayToHealth(prev.data)
  }, [prev.data])
  const lastDay = addDays(today, PLAN_DAYS)
  useApi<Day>(day.data && date < lastDay ? `/api/v1/diary/${addDays(date, 1)}` : null)
  const card = useRef<HTMLDivElement>(null)
  const allDoses = (stack.data?.items ?? []).flatMap((i) => i.today.doses)
  const doses = stack.data ? { due: allDoses.length, taken: allDoses.filter((d) => d.taken).length } : undefined
  useSwipeNav(card, { onPrev: () => setDate(addDays(date, -1)), onNext: () => setDate(addDays(date, 1)), canNext: date < lastDay })
  // the first time the overview is on screen it slides a little and back: it can be swiped (the
  // tip above it says so at the same moment). Once per device, never during the tour or its question.
  const tourUp = useTour() !== null
  const hasDay = !!day.data
  useEffect(() => {
    if (!hasDay || tourUp || !peekDue('day')) return
    const id = setTimeout(() => {
      if (!tourOpen() && peekDue('day') && nudgeSideways(card.current)) markPeeked('day')
    }, 900)
    return () => clearTimeout(id)
  }, [hasDay, tourUp])
  // the one entry whose row peeks once to show it can be swiped
  const firstEntry = day.data?.meals.flatMap((m) => m.entries).find((e) => !e.pending)?.id
  const [scope, setScope] = useState<'combined' | 'food'>('combined')
  const [editing, setEditing] = useState<Entry | null>(null)
  const [mealMenu, setMealMenu] = useState<string | null>(null)

  const setDate = (d: string) => window.history.replaceState(null, '', d === today ? '/' : `/?date=${d}`)
  const relative = date === today || date === addDays(today, -1) || date === addDays(today, 1)
  const planned = date > today
  const [planOpen, setPlanOpen] = useState(false)
  // "usually with": the coffee that always comes with the toast, one tap away
  const hasFood = !!day.data?.meals.some((m) => m.entries.some((e) => e.foodId))
  const comp = useApi<{ meals: Record<string, { foodId: string; name: string; amount: number; unit: string; energy: number | null; with: string }[]> }>(hasFood ? `/api/v1/diary/companions?date=${date}` : null)
  async function addCompanion(slot: string, c: { foodId: string; name: string; amount: number; unit: string }) {
    try {
      await api('/api/v1/diary/entries', { body: { date, mealSlot: slot, foodId: c.foodId, amount: c.amount, unit: c.unit, sourceKind: 'recent' } })
      invalidate('/api/v1/diary', '/api/v1/analytics/')
      toast(t('meal.added', { name: c.name }))
    } catch (e) {
      toast(errorText(e, t), true)
    }
  }
  // with a meal split, each meal shows its share of the day's energy
  const split = user.settings.mealSplit
  const mealGoal = (id: string) => (split?.enabled && split.pct[id] && tg?.energy ? Math.round((tg.energy * split.pct[id]) / 100) : null)
  // a day still (nearly) empty, today or ahead: offer a day from your own meals. One meal already in
  // (the breakfast you prepped) is fine; once the planner has filled the day, the offer goes away.
  const filledMeals = day.data?.meals.filter((m) => m.entries.length).length ?? 0
  const canPlan = !!targets.data?.current?.energy && !!day.data && (planned ? filledMeals <= 1 : date === today && filledMeals === 0)
  // "Heute" over the full date; an older day shows its weekday over the date, not the date twice
  const label = date === today ? t('common.today') : date === addDays(today, -1) ? t('common.yesterday') : date === addDays(today, 1) ? t('common.tomorrow') : fmt.date(date, { weekday: 'long' })
  const tg = targets.data?.current ?? null
  const totals: Totals | undefined = day.data ? (scope === 'combined' ? day.data.totals.combined : day.data.totals.food) : undefined
  const hasSupplements = !!day.data && day.data.totals.supplements.count > 0
  // the meal plan: saved meals set to this weekday, each in its meal until eaten
  const onPlan = plannedOn(user.settings.mealPlan, date)
  const savedMeals = useApi<{ items: { id: string; name: string; items: { name: string }[]; totals: Totals }[] }>(onPlan.length ? '/api/v1/saved-meals' : null)
  const [ticking, setTicking] = useState<string | null>(null)
  const openPlan = (slot: string) =>
    onPlan.flatMap((p) => {
      const m = p.slot === slot && day.data && !isLogged(p, day.data.meals.flatMap((x) => x.entries)) ? savedMeals.data?.items.find((x) => x.id === p.mealId) : undefined
      return m ? [{ p, m }] : []
    })
  async function logPlanned(p: MealPlanItem, name: string) {
    setTicking(p.id)
    try {
      const r = await api<{ entries: { id: string }[] }>(`/api/v1/saved-meals/${p.mealId}/log`, { body: { date, mealSlot: p.slot } })
      invalidate('/api/v1/diary', '/api/v1/analytics/')
      toast(t('mplan.logged', { name }), false, {
        label: t('common.undo'),
        run: () =>
          void Promise.all(r.entries.map((e) => api(`/api/v1/diary/entries/${e.id}`, { method: 'DELETE' })))
            .then(() => invalidate('/api/v1/diary', '/api/v1/analytics/'))
            .catch((e) => toast(errorText(e, t), true)),
      })
    } catch (e) {
      toast(errorText(e, t), true)
    } finally {
      setTicking(null)
    }
  }

  async function removeEntry(e: Entry) {
    try {
      await api(`/api/v1/diary/entries/${e.id}`, { method: 'DELETE' })
      // an entry that never reached the server is simply gone (its placeholder cannot be re-logged)
      toast(t('common.deleted'), false, e.pending ? undefined : { label: t('common.undo'), run: () => void restoreEntry(e) })
      invalidate('/api/v1/diary/', '/api/v1/analytics/')
    } catch (err) {
      toast(errorText(err, t), true)
    }
  }
  async function restoreEntry(e: Entry) {
    try {
      await logAgain(e)
    } catch (err) {
      toast(errorText(err, t), true)
    }
  }
  async function duplicateEntry(e: Entry) {
    try {
      await api(`/api/v1/diary/entries/${e.id}/duplicate`, { body: {} })
      invalidate('/api/v1/diary/', '/api/v1/analytics/')
      toast(t('common.saved'))
    } catch (err) {
      toast(errorText(err, t), true)
    }
  }

  async function copyFrom(fromDate: string, fromMeal?: string, toMeal?: string) {
    try {
      const r = await api<{ entries?: { id: string }[]; queued?: boolean }>('/api/v1/diary/copy', { body: { fromDate, toDate: date, fromMeal, toMeal } })
      invalidate('/api/v1/diary/', '/api/v1/analytics/')
      const copied = r.entries ?? []
      // a copy landed in the wrong meal or by accident: one tap takes it all back
      const undoCopy = async () => {
        try {
          await Promise.all(copied.map((e) => api(`/api/v1/diary/entries/${e.id}`, { method: 'DELETE' })))
          invalidate('/api/v1/diary/', '/api/v1/analytics/')
        } catch (err) {
          toast(errorText(err, t), true)
        }
      }
      toast(r.queued ? t('sync.pending') : t('meal.copied', { n: copied.length }), false, copied.length ? { label: t('common.undo'), run: () => void undoCopy() } : undefined)
    } catch (e) {
      toast(errorText(e, t), true)
    }
  }

  // Today's cards by id, drawn in the person's own order (Settings, Look & Today; lib/todayLayout.ts).
  // The default order is the one this screen always had. Getting started and What's new are not
  // cards of their own: they stay right under the overview.
  const hiddenToday = todayHidden(user.settings.today)
  const blocks: Record<TodayCard, React.ReactNode> = {
    week: (
      <>
        <WeekStrip date={date} today={today} onPick={setDate} />
      </>
    ),
    overview: (
      <>
        <Tip id="swipe-day" icon="sparkles">{t('tip.swipeDay')}</Tip>

        {day.error && <ErrorBox error={day.error} onRetry={day.reload} t={t} stale={!!day.data} />}

        {/* overview: swipe sideways for the day before or after */}
        <section className="card overview" ref={card} data-tour="overview" aria-labelledby="ov-h" aria-roledescription={t('dash.swipeHint')}>
          <h2 id="ov-h" className="flex justify-between items-center gap-2 min-h-[38px]">
            <span>{t('dash.overview')}</span>
            {hasSupplements && (
              <span style={{ width: '10.625rem', maxWidth: '60%' }} data-noswipe>
                <Segmented
                  value={scope}
                  onChange={setScope}
                  options={[
                    { value: 'combined', label: <span className="text-[0.75rem]">{t('dash.all')}</span> },
                    { value: 'food', label: <span className="text-[0.75rem]">{t('dash.foodOnly')}</span> },
                  ]}
                />
              </span>
            )}
          </h2>
          {!totals ? <Skeleton h={232} /> : <Overview totals={totals} targets={tg} doses={doses} water={day.data?.drinks.ml ?? 0} />}
          {day.data && !hiddenToday.has('pmeals') && <ProteinMeals day={day.data} weightKg={lastKg} target={tg?.protein} date={date} />}
          {!tg && totals && (
            <Link href="/settings/targets" className="btn tinted sm mt-3">
              <Icon name="target" /> {t('dash.setGoals')}
            </Link>
          )}
        </section>

        {/* what Garmin recorded for today, under the rings it sits beside */}
        {date === today && <GarminCard />}
        {date === today && <GettingStarted />}
        {date === today && <UpdateCard />}
        {date === today && <WhatsNew />}
      </>
    ),
    fits: (
      <>
        {date === today && totals && tg && <WhatFits totals={totals} targets={tg} date={date} />}
      </>
    ),
    drinks: (
      <>
        <WaterCard day={day.data} goal={tg?.water} date={date} />
      </>
    ),
    fasting: (
      <>
        {date === today && <FastingCard />}
      </>
    ),
    meals: (
      <>
        {day.data && day.data.possibleDoubleCount.length > 0 && (
          <div className="banner" role="note">
            <Icon name="warning" />
            <span>{t('dash.doubleCount')}</span>
          </div>
        )}

        {/* meals */}
        <div className="sec-t">
          <span className="h-ic"><Icon name="utensils" />{t('dash.meals')}</span>
          {day.data && day.data.meals.every((m) => m.entries.length === 0) && prevMeals > 0 && (
            <button className="btn plain xs" onClick={() => copyFrom(addDays(date, -1))}>
              <Icon name="repeat" /> {t('meal.repeatYesterday')}
            </button>
          )}
        </div>
        {day.data && day.data.meals.some((m) => m.entries.length > 0) && <Tip id="swipe-entry" icon="arrowsCycle">{t('tip.swipeEntry')}</Tip>}
        {day.data && day.data.totals.food.count === 0 && !day.data.meals.some((m) => openPlan(m.id).length) && (
          <Empty icon="bowl" title={t('dash.emptyDay')} action={date === today ? <Link href="/settings/import" className="btn plain sm">{t('welcome.import')}</Link> : undefined}>
            {t('dash.emptyDayHint')}
          </Empty>
        )}
        {!day.data && !day.error && (
          <>
            <Skeleton h={70} />
            <Skeleton h={70} />
          </>
        )}
        {day.data?.meals.map((m) => {
          // an empty meal with nothing to offer is one quiet row; neighbouring ones group into one list
          const plan = openPlan(m.id)
          const bare = !m.entries.length && !plan.length && !prev.data?.meals.find((x) => x.id === m.id)?.entries.length && !comp.data?.meals[m.id]?.length
          return (
          <section key={m.id} className={'card !p-0 overflow-hidden' + (m.entries.length ? '' : ' meal-empty') + (bare ? ' meal-bare' : '')} aria-label={m.name}>
            <div className={'flex items-center gap-3 px-4 ' + (m.entries.length ? 'pt-3 pb-2' : 'py-2.5')}>
              <span className="meal-i" style={{ '--tint': MEAL_TINT[mealIcon(m.id, m.name)] } as React.CSSProperties} aria-hidden="true"><Icon name={mealIcon(m.id, m.name)} /></span>
              <div className="flex-1 min-w-0">
                <div className="font-semibold text-[1.0625rem]">{m.name}</div>
                <div className="small muted num">
                  {mealGoal(m.id) !== null
                    ? m.entries.length
                      ? t('meal.ofGoal', { v: m.subtotal.totals.energy !== undefined ? fmt.energyNum(m.subtotal.totals.energy) : '?', goal: fmt.energy(mealGoal(m.id)!) })
                      : t('meal.budget', { goal: fmt.energy(mealGoal(m.id)!) })
                    : m.entries.length ? (m.subtotal.totals.energy !== undefined ? fmt.energy(m.subtotal.totals.energy) : t('common.unknown')) : bare ? null : t('meal.empty')}
                  {isPartial(m.subtotal, 'energy') && <span className="miss"> · ≥</span>}
                  {m.entries.length > 0 && m.subtotal.totals.protein !== undefined && ` · ${fmt.num(m.subtotal.totals.protein, 0)} g ${t('nutrient.protein')}`}
                </div>
              </div>
              <button className="iconbtn" onClick={() => setMealMenu(m.id)} aria-label={t('common.more')} data-tour="meal-more">
                <Icon name="more" />
              </button>
              <Link href={`/add?date=${date}&meal=${m.id}`} className="iconbtn !bg-acc-soft !text-acc-ink" aria-label={t('dash.addTo', { meal: m.name })}>
                <Icon name="plus" />
              </Link>
            </div>
            {plan.map(({ p, m: sm }) => (
              <button key={p.id} className="lrow tap meal-again plan-row" disabled={ticking === p.id} onClick={() => void logPlanned(p, sm.name)} aria-label={t('mplan.tick', { name: sm.name })}>
                <span className="plan-tick" aria-hidden="true"><Icon name="check" /></span>
                <span className="lrow-m">
                  <span className="lrow-t clamp2">{sm.name}</span>
                  <span className="lrow-s truncate">{t('mplan.planned')} · {sm.items.slice(0, 2).map((i) => i.name.split(',')[0]).join(', ')}{sm.items.length > 2 ? ` +${sm.items.length - 2}` : ''}</span>
                </span>
                {sm.totals.totals.energy !== undefined && <span className="lrow-v num muted">{fmt.energy(sm.totals.totals.energy)}</span>}
              </button>
            ))}
            {m.entries.length === 0 && !plan.length && (() => {
              // an empty meal offers what was eaten there the day before: one tap, done
              const was = prev.data?.meals.find((x) => x.id === m.id)
              if (!was?.entries.length) return null
              const names = was.entries.map((e) => e.name.split(',')[0]).slice(0, 2).join(', ') + (was.entries.length > 2 ? ` +${was.entries.length - 2}` : '')
              return (
                <button className="lrow tap meal-again" onClick={() => copyFrom(addDays(date, -1), m.id, m.id)}>
                  <span className="meal-again-i" aria-hidden="true"><Icon name="repeat" /></span>
                  <span className="lrow-m">
                    <span className="lrow-t">{t(date === today ? 'meal.likeYesterday' : 'meal.likeDayBefore')}</span>
                    <span className="lrow-s truncate">{names}</span>
                  </span>
                  {was.subtotal.totals.energy !== undefined && <span className="lrow-v num muted">{fmt.energy(was.subtotal.totals.energy)}</span>}
                </button>
              )
            })()}
            {m.entries.map((e) => (
              <SwipeRow key={e.id} peek={e.id === firstEntry ? 'entry' : undefined} onDelete={() => removeEntry(e)} onCopy={() => duplicateEntry(e)} deleteLabel={t('common.delete')} copyLabel={t('common.duplicate')}>
              <button className={'lrow tap' + (e.pending ? ' opacity-70' : '')} onClick={() => (e.pending ? toast(t('sync.pending')) : setEditing(e))}>
                <span className="lrow-m">
                  <span className="lrow-t clamp2">{e.pending && <span className="pending-dot me-1" title={t('sync.pending')}><Icon name="clock2" label={t('sync.pending')} /></span>}{e.name}</span>
                  <span className="lrow-s truncate">
                    {formatAmount(e, fmt, t)}
                    {e.brand ? ` · ${e.brand}` : ''}
                    {e.estimated && <span className="est"> · {t('food.estimated')}</span>}
                  </span>
                </span>
                <span className="lrow-v num">{e.nutrients.energy !== undefined ? fmt.energyNum(e.nutrients.energy) : <span className="miss">?</span>}</span>
              </button>
              </SwipeRow>
            ))}
            {comp.data?.meals[m.id]?.map((c) => (
              <button key={c.foodId} className="lrow tap meal-again" onClick={() => void addCompanion(m.id, c)}>
                <span className="meal-again-i" aria-hidden="true"><Icon name="plus" /></span>
                <span className="lrow-m">
                  <span className="lrow-t clamp2">{c.name}</span>
                  <span className="lrow-s truncate">{t('meal.usuallyWith', { name: c.with.split(',')[0], amount: c.unit === 'g' || c.unit === 'ml' ? fmt.grams(c.amount, c.unit) : `${fmt.num(c.amount)} ×` })}</span>
                </span>
                {c.energy !== null && <span className="lrow-v num muted">{fmt.energy(c.energy)}</span>}
              </button>
            ))}
          </section>
          )
        })}
      </>
    ),
    supplements: (
      <>
        <SupplementsToday items={stack.data?.items} date={date} />
      </>
    ),
    note: (
      <>
        {day.data && <DayNote key={date} date={date} note={day.data.note} />}
      </>
    ),
  }
  // the day as text for the person's own AI chat (Discord); the same lines paste back in through Describe
  async function copyDay() {
    if (!day.data) return
    const d = day.data
    const entries = (list: Entry[]) => list.map((e) => ({ name: e.name, amount: e.snapshot.source === 'custom' ? `1 × ${t('common.serving')}` : formatAmount(e, fmt, t), nutrients: e.nutrients }))
    const text = dayText({
      title: fmt.date(date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }),
      meals: [...d.meals.map((m) => ({ name: m.name, entries: entries(m.entries) })), { name: t('drinks.title'), entries: entries(d.drinks.entries) }],
      totals: d.totals.combined.totals,
      targets: targets.data?.current ?? null,
      waterMl: d.drinks.ml,
      note: d.note,
    })
    const ok = await copyText(text)
    toast(ok ? t('day.copied') : t('common.copyFailed'), !ok)
  }
  return (
    <>
      <header className="hdr">
        <div>
          <h1>{label}</h1>
          <div className="sub">{relative ? fmt.date(date, { weekday: 'long', day: 'numeric', month: 'long' }) : fmt.date(date, { day: 'numeric', month: 'long', year: 'numeric' })}</div>
        </div>
        {/* never squeezed: at the largest text a long title ("Yesterday") pushed the gear off the screen */}
        <div className="flex gap-2 items-center shrink-0">
          {date !== today && (
            <button className="btn tinted xs" onClick={() => setDate(today)}>
              {t('common.today')}
            </button>
          )}
          <Link href={`/calendar?view=month&d=${date}&sel=${date}`} className="iconbtn" aria-label={t('cal.title')}>
            <Icon name="calendar" />
          </Link>
          <Link href="/settings" className="iconbtn" aria-label={t('tab.settings')}>
            <Icon name="gear" />
          </Link>
        </div>
      </header>

      {date === today && <CheckInPill today={today} />}
      {/* one wrapping row of day chips instead of a stack of rows (design-taste app-screens §12) */}
      <div className="train-chips">
        {planned && <span className="train-chip"><Icon name="calendar" /> {t('plan.chip')}</span>}
        {canPlan && <button className="train-chip" onClick={() => setPlanOpen(true)}><Icon name="sparkles" /> {t('autoplan.chip')}</button>}
        {planned && <Link href="/shopping" className="train-chip done"><Icon name="bag" /> {t('plan.shopping')}</Link>}
        {!hiddenToday.has('training') && <TrainingChip date={date} weightKg={lastKg} />}
        {date === today && <WeekPill today={today} />}
        {targets.data?.day && (targets.data.day.delta !== 0 || targets.data.day.swapped) && <DayKindChip date={date} day={targets.data.day} />}
      </div>
      <PlanDaySheet key={date} open={planOpen} onClose={() => setPlanOpen(false)} date={date} />
      {todayVisible(user.settings.today).map((id) => (
        <Fragment key={id}>{blocks[id]}</Fragment>
      ))}

      <p className="small dim mt-4 flex flex-wrap gap-x-4 gap-y-1">
        <span><span className="est">●</span> {t('dash.legend.estimated')}</span>
        <span><span className="miss">≥</span> {t('dash.legend.missing')}</span>
      </p>
      {day.data && (day.data.meals.some((m) => m.entries.length) || day.data.drinks.entries.length > 0) && (
        <button type="button" className="btn plain dim small !w-auto mt-2 inline-flex items-center gap-1.5" onClick={() => void copyDay()}>
          <Icon name="copy" /> {t('day.copyText')}
        </button>
      )}

      <FoodSheet
        open={!!editing}
        onClose={() => setEditing(null)}
        food={editing ? sheetFoodFromEntry(editing) : null}
        entry={editing ?? undefined}
        date={date}
        meal={editing?.mealSlot ?? 'breakfast'}
        footer={
          editing && (
            <div className="grid grid-cols-2 gap-2 mt-2">
              <button
                className="btn"
                onClick={async () => {
                  try {
                    await api(`/api/v1/diary/entries/${editing.id}/duplicate`, { body: {} })
                    invalidate('/api/v1/diary/', '/api/v1/analytics/')
                    setEditing(null)
                    toast(t('common.saved'))
                  } catch (e) {
                    toast(errorText(e, t), true)
                  }
                }}
              >
                <Icon name="copy" /> {t('common.duplicate')}
              </button>
              <button
                className="btn danger"
                onClick={async () => {
                  try {
                    const e = editing
                    setEditing(null)
                    await removeEntry(e)
                  } catch (e) {
                    toast(errorText(e, t), true)
                  }
                }}
              >
                <Icon name="trash" /> {t('common.delete')}
              </button>
            </div>
          )
        }
      />
      <MealMenu
        mealId={mealMenu}
        day={day.data}
        date={date}
        onClose={() => setMealMenu(null)}
        onCopyYesterday={(id) => copyFrom(addDays(date, -1), id, id)}
      />
    </>
  )
}

function formatAmount(e: Entry, fmt: ReturnType<typeof useApp>['fmt'], t: ReturnType<typeof useApp>['t']): string {
  if (e.snapshot.source === 'custom') return t('source.custom')
  if (e.unit.startsWith('serving')) {
    const s = e.snapshot.servings.find((x) => `serving:${x.id}` === e.unit) ?? e.snapshot.servings.find((x) => x.id === e.snapshot.defaultServingId)
    const what = s ? unitWord(s.label, t) : t('common.serving')
    const eq = e.equivalentQuantity && e.equivalentUnit ? ` (${fmt.grams(e.equivalentQuantity, e.equivalentUnit)})` : ''
    return `${fmt.num(e.amount)} × ${what}${eq}`
  }
  if (e.unit === 'g' || e.unit === 'ml') return fmt.grams(e.amount, e.unit)
  return `${fmt.num(e.amount)} ${e.unit.replace('_', ' ')}`
}

/** What each ring stands for, how far it is today, and the way to change them. */
function RingsExplained({ open, onClose, day }: { open: boolean; onClose: () => void; day: RingValues }) {
  const { t, fmt, user } = useApp()
  const conf = userRings(user)
  const fmtV = (m: RingMetric, v: number | undefined) =>
    v === undefined ? '?' : m === 'energy' ? fmt.energy(v) : m === 'water' ? fmt.litres(v) : m === 'supplements' ? String(v) : `${fmt.num(v, 0)} g`
  return (
    <Sheet open={open} onClose={onClose} title={t('rings.explainTitle')}>
      <p className="small muted mb-3">{t('rings.explainIntro')}</p>
      <section className="sect-b mb-3">
        {conf.map((r, i) => {
          const v = day.values[r.metric]
          const g = day.targets[r.metric]
          const pct = v !== undefined && g ? Math.round((v / g) * 100) : null
          return (
            <div key={r.metric} className="lrow">
              <span className="meal-i" style={{ '--tint': ringColor(r.color) } as React.CSSProperties}><Icon name={nutrientIcon(r.metric)} /></span>
              <span className="lrow-m">
                <span className="lrow-t">{t(i === 0 ? 'rings.outer' : i === conf.length - 1 ? 'rings.inner' : 'rings.middle')} · {r.metric === 'supplements' ? t('tab.supplements') : t(`nutrient.${r.metric}` as MessageKey)}</span>
                <span className="lrow-s num">{fmtV(r.metric, v)}{g ? ` / ${fmtV(r.metric, g)}` : ` · ${t('rings.noGoal')}`}</span>
              </span>
              {pct !== null && <span className="lrow-v num">{pct} %</span>}
            </div>
          )
        })}
      </section>
      <p className="small muted mb-4">{t('rings.explainFull')}</p>
      <Link href="/settings/rings" className="btn tinted" onClick={onClose}><Icon name="pencil" /> {t('rings.customise')}</Link>
    </Sheet>
  )
}

/** Limits rather than goals: going well past them is worth a colour. */
const CEILING = new Set<NutrientCode>(['energy', 'carbohydrate', 'fat', 'saturated_fat', 'sugars', 'sodium'])

/** the colour of an extra overview tile (Settings, Today screen): its own, apart from the ring swatches people pick */
const TILE_COLOR: Record<OverviewTile, string> = {
  fat: 'var(--fat)',
  fibre: ringColor('jade'),
  water: ringColor('sky'),
  sugars: ringColor('rose'),
  saturated_fat: ringColor('amber'),
  sodium: ringColor('slate'),
  supplements: ringColor('violet'),
}

/**
 * Show "≥" only when a real share of the entries does not state the nutrient: one food without
 * fibre among twelve should not mark the whole day as incomplete.
 */
function isPartial(totals: Totals, c: NutrientCode): boolean {
  if (totals.flags[c] !== 'partial') return false
  return (totals.missing[c] ?? 0) / Math.max(1, totals.count) >= 0.2
}

function Overview({ totals, targets, doses, water }: { totals: Totals; targets: Targets | null; doses?: { due: number; taken: number }; water: number }) {
  const { t, fmt, user } = useApp()
  const conf = userRings(user)
  // an empty day is a real zero; "unknown" only when entries exist but none states the value
  const val = (c: NutrientCode) => (totals.count === 0 ? 0 : totals.totals[c])
  const eaten = val('energy')
  const goal = targets?.energy
  const remaining = goal && eaten !== undefined ? goal - eaten : null
  const day = {
    values: { energy: val('energy'), protein: val('protein'), carbohydrate: val('carbohydrate'), fat: val('fat'), fibre: val('fibre'), water, supplements: doses?.due ? doses.taken : undefined },
    targets: { energy: targets?.energy, protein: targets?.protein, carbohydrate: targets?.carbohydrate, fat: targets?.fat, fibre: targets?.fibre, water: targets?.water, supplements: doses?.due || undefined },
  }
  const [explain, setExplain] = useState(false)
  const stat = (c: RingMetric | OverviewTile, color: string) => {
    const v = c in day.values ? day.values[c as RingMetric] : val(c as NutrientCode)
    const g = c in day.targets ? day.targets[c as RingMetric] : (targets as Partial<Record<string, number>> | null)?.[c]
    if (c === 'supplements')
      return (
        <div key={c} className="ov-stat" style={{ '--c': color } as React.CSSProperties}>
          <dt><Icon name="pill" /><span>{t('tab.supplements')}</span></dt>
          <dd className="ov-v num">{doses?.due ? <><b>{doses.taken}</b><span>/{doses.due}</span></> : <span>{t('rings.noneDue')}</span>}</dd>
        </div>
      )
    if (c === 'water')
      return (
        <div key={c} className="ov-stat" style={{ '--c': color } as React.CSSProperties}>
          <dt><Icon name="glass" /><span>{t('drinks.water')}</span></dt>
          <dd className="ov-v num"><b>{fmt.fromMl(water) === water ? fmt.num(water / 1000, 1) : fmt.num(fmt.fromMl(water), 0)}</b><span>{g ? `/${fmt.fromMl(g) === g ? fmt.num(g / 1000, 1) : fmt.num(fmt.fromMl(g), 0)}` : ''} {fmt.volumeUnit === 'ml' ? 'l' : 'fl oz'}</span></dd>
        </div>
      )
    const partial = isPartial(totals, c as NutrientCode)
    const over = !!g && v !== undefined && v > g * 1.1 && CEILING.has(c as NutrientCode)
    const n = (x: number) => (c === 'energy' ? fmt.energyNum(x) : fmt.num(x, 0))
    const unit = c === 'energy' ? fmt.energyUnit : (NUTRIENT_BY_CODE[c as NutrientCode]?.unit ?? 'g')
    return (
      <div key={c} className="ov-stat" style={{ '--c': color } as React.CSSProperties}>
        <dt><Icon name={nutrientIcon(c)} /><span>{c === 'carbohydrate' ? <abbr title={t('nutrient.carbohydrate')} className="no-underline">{t('nutrient.carbohydrateShort')}</abbr> : t(`nutrient.${c}` as MessageKey)}</span></dt>
        <dd className="ov-v num">
          <b className={over ? 'over' : undefined}>{v === undefined ? <span className="miss">?</span> : <>{partial && <span className="miss">≥</span>}{n(v)}</>}</b>
          <span>{g ? `/${n(g)}` : ''}{c === 'energy' ? '' : ` ${unit}`}</span>
        </dd>
      </div>
    )
  }
  // the person's extra tiles after the ring goals, and their own "More nutrients" list (#100); nothing chosen = as always
  const tiles = overviewTiles(user.settings.overview, conf.map((r) => r.metric))
  const grid = [...conf.map((r) => ({ metric: r.metric as RingMetric | OverviewTile, color: ringColor(r.color) })), ...tiles.map((m) => ({ metric: m, color: TILE_COLOR[m] }))]
  const minor = moreNutrients(user.settings.overview, user.settings.showMicronutrients)
  // compact (drakwen): the goals sit next to the rings, fat with them, the rest in the grid below
  const compact = isCompact(user.settings.overview)
  const all = compact && !grid.some((x) => x.metric === 'fat') ? [...grid, { metric: 'fat' as const, color: 'var(--fat)' }] : grid
  const side = compact ? all.slice(0, COMPACT_ROWS) : []
  const below = compact ? all.slice(COMPACT_ROWS) : grid
  return (
    <>
      <div className={compact ? 'flex items-center gap-4' : 'flex items-center gap-6'}>
        <button type="button" onClick={() => setExplain(true)} aria-label={t('rings.explainTitle')} className="flex-none press rounded-full" data-tour="ov-rings">
          <ActivityRings
            size={128}
            rings={ringSpecs(conf, day)}
            label={`${eaten !== undefined ? fmt.energy(eaten) : t('common.unknown')} ${t('dash.consumed')}${goal ? `, ${t('dash.goal')} ${fmt.energy(goal)}` : ''}`}
          />
        </button>
        <div className="flex-1 min-w-0">
          <div className="ov-big num">{remaining !== null ? fmt.energyNum(Math.abs(remaining)) : eaten !== undefined ? fmt.energyNum(eaten) : '?'}</div>
          <div className="small muted">{remaining !== null ? `${fmt.energyUnit} ${remaining >= 0 ? t('dash.remaining') : t('dash.over')}` : `${fmt.energyUnit} ${t('dash.consumed')}`}</div>
          {totals.flags.energy === 'estimated' && <div className="est small mt-1">{t('food.estimated')}</div>}
          {side.length > 0 && <dl className="ov-side">{side.map((x) => stat(x.metric, x.color))}</dl>}
        </div>
      </div>
      {below.length > 0 && (
        <dl className="ov-stats" style={{ gridTemplateColumns: `repeat(${overviewColumns(below.length)}, 1fr)` }}>
          {below.map((x) => stat(x.metric, x.color))}
        </dl>
      )}
      {isPartial(totals, 'energy') && <p className="small miss mt-2">{t('dash.partial', { value: fmt.energyNum(eaten ?? 0), n: totals.missing.energy ?? 0 })}</p>}
      {!all.some((x) => x.metric === 'fat') && (
      <div className="mt-4">
        <div className="flex justify-between text-[0.9375rem] mb-1.5">
          <span>{t('nutrient.fat')}</span>
          <span className="num">
            {val('fat') === undefined ? <span className="miss">{t('common.unknown')}</span> : <>{isPartial(totals, 'fat') && <span className="miss">≥ </span>}{fmt.num(val('fat')!, 0)}</>}
            <span className="muted">{targets?.fat ? ` / ${fmt.num(targets.fat, 0)} g` : ' g'}</span>
          </span>
        </div>
        <Bar value={val('fat') ?? 0} max={targets?.fat ?? (val('fat') || 1)} color="var(--fat)" label={t('nutrient.fat')} />
      </div>
      )}
      {minor.length > 0 && (
      <details className="mt-3" data-noswipe>
        <summary className="small muted cursor-pointer select-none">{t('dash.details')}</summary>
        <dl className="mt-2 text-[0.9375rem]">
          {minor.map((c) => {
            const v = val(c)
            const g = c === 'fibre' || c === 'sugars' || c === 'sodium' || c === 'protein' || c === 'carbohydrate' || c === 'fat' ? targets?.[c] : undefined
            return (
              <div key={c} className="flex justify-between py-1.5 hair">
                <dt className="flex items-center gap-2"><Icon name={nutrientIcon(c)} className="dim" />{t(`nutrient.${c}` as MessageKey)}</dt>
                <dd className="num">
                  {v === undefined ? (
                    <span className="dim">{t('common.unknown')}</span>
                  ) : (
                    <>
                      {isPartial(totals, c) && <span className="miss" title={t('dash.legend.missing')}>≥ </span>}
                      {fmt.nutrient(c, v)}
                      {g ? <span className="muted"> / {fmt.nutrient(c, g)}</span> : null}
                    </>
                  )}
                </dd>
              </div>
            )
          })}
        </dl>
      </details>
      )}
      <RingsExplained open={explain} onClose={() => setExplain(false)} day={day} />
    </>
  )
}

/** The week around the shown day, each day with its rings; tap to jump. */
function WeekStrip({ date, today, onPick }: { date: string; today: string; onPick: (d: string) => void }) {
  const { fmt } = useApp()
  const start = addDays(date, -((new Date(date + 'T12:00:00Z').getUTCDay() + 6) % 7))
  const r = useApi<{ days: (RingValues & { date: string })[] }>(`/api/v1/analytics/rings?from=${start}&to=${addDays(start, 6)}`)
  const conf = userRings(useApp().user)
  // swipe the strip for the week before or after (never past today)
  const strip = useRef<HTMLDivElement>(null)
  const lastDay = addDays(today, PLAN_DAYS)
  const later = addDays(date, 7) > lastDay ? lastDay : addDays(date, 7)
  useSwipeNav(strip, { onPrev: () => onPick(addDays(date, -7)), onNext: () => onPick(later), canNext: date < lastDay })
  return (
    <div className="wk-strip" role="tablist" ref={strip} data-tour="week">
      {Array.from({ length: 7 }, (_, i) => addDays(start, i)).map((d) => {
        const day = r.data?.days.find((x) => x.date === d)
        return (
          <button
            key={d}
            role="tab"
            aria-selected={d === date}
            aria-label={fmt.date(d, { weekday: 'long', day: 'numeric', month: 'long' })}
            className={'wk-d' + (d === date ? ' on' : '') + (d === today ? ' today' : '')}
            disabled={d > lastDay}
            onClick={() => onPick(d)}
          >
            <span className="wk-w">{fmt.date(d, { weekday: 'narrow' })}</span>
            <ActivityRings
              size={30}
              animate={false}
              rings={ringSpecs(conf, day)}
            />
          </button>
        )
      })}
    </div>
  )
}

function SupplementsToday({ items, date }: { items?: StackItem[]; date: string }) {
  const { t } = useApp()
  // folded to one line on Today (drakwen: the Supplements tab has the full list); remembered on this device
  const [folded, setFolded] = useState(() => typeof window !== 'undefined' && localStorage.getItem('on.suppFolded') === '1')
  const fold = (v: boolean) => {
    setFolded(v)
    try {
      localStorage.setItem('on.suppFolded', v ? '1' : '0')
    } catch {}
  }
  if (!items) return null
  const due = items.filter((i) => i.today.doses.length > 0)
  if (!due.length) return null
  const allTaken = due.every((i) => i.today.doses.every((d) => d.taken))
  const doses = due.flatMap((i) => i.today.doses)
  // doses by time of day, so a morning stack can be taken in one tap
  const groups = [...due.flatMap((i) => i.today.doses.map((d) => ({ i, d }))).reduce((m, x) => m.set(x.d.time, [...(m.get(x.d.time) ?? []), x]), new Map<string, { i: StackItem; d: StackItem['today']['doses'][number] }[]>())].sort((a, b) => a[0].localeCompare(b[0]))
  async function takeAll(list: { i: StackItem; d: StackItem['today']['doses'][number] }[]) {
    try {
      for (const { i, d } of list) await api('/api/v1/intakes', { body: { supplementId: i.supplementId, servings: d.servings, date, scheduledTime: d.time } })
      invalidate('/api/v1/stack', '/api/v1/diary/', '/api/v1/intakes', '/api/v1/analytics/')
      toast(t('supp.takenAll', { n: list.length }))
    } catch (e) {
      toast(errorText(e, t), true)
    }
  }
  async function take(i: StackItem, time: string, servings: number) {
    try {
      await api('/api/v1/intakes', { body: { supplementId: i.supplementId, servings, date, scheduledTime: time } })
      invalidate('/api/v1/stack', '/api/v1/diary/', '/api/v1/intakes', '/api/v1/analytics/')
      toast(t('supp.taken'))
    } catch (e) {
      toast(errorText(e, t), true)
    }
  }
  return (
    <>
      <div className="sec-t" data-tour="today-supps">
        <button type="button" className="h-ic press" aria-expanded={!folded} onClick={() => fold(!folded)}>
          <Icon name="pill" />{t('dash.supplementsToday')}
          <span className="num muted font-normal">{t('dash.suppCount', { taken: doses.filter((d) => d.taken).length, n: doses.length })}</span>
          <Icon name={folded ? 'chevronRight' : 'chevronDown'} className="dim" />
        </button>
        <Link href="/supplements" className="hit text-acc-ink">{t('common.more')}</Link>
      </div>
      {!folded && <section className="sect-b mb-3" data-tour="today-supps-b">
        {groups.map(([time, list]) => {
          const open = list.filter((x) => !x.d.taken)
          return (
            <Fragment key={time}>
              {open.length > 1 && (
                <div className="lrow !min-h-0 !py-2">
                  <span className="lrow-s flex-1 num">{time}</span>
                  <button className="btn plain xs !px-0" onClick={() => takeAll(open)}><Icon name="checkCircle" /> {t('supp.takeAll', { n: open.length })}</button>
                </div>
              )}
              {list.map(({ i, d }) => (
                <SwipeRow key={i.id + d.time} className={d.taken ? 'swrow-off' : undefined} onCopy={d.taken ? undefined : () => take(i, d.time, d.servings)} copyIcon="check" copyLabel={t('supp.take')}>
                <div className="lrow">
                  <span className="lrow-m">
                    <span className="lrow-t clamp2">{i.supplement.name}</span>
                    <span className="lrow-s">{d.time} · {d.servings} × {i.supplement.servingQuantity} {unitWord(i.supplement.servingUnit, t)}</span>
                  </span>
                  {d.taken ? (
                    <span className="tag acc"><Icon name="check" /> {t('supp.taken')}</span>
                  ) : (
                    <button className="btn tinted xs" onClick={() => take(i, d.time, d.servings)}>{t('supp.take')}</button>
                  )}
                </div>
                </SwipeRow>
              ))}
            </Fragment>
          )
        })}
      </section>}
      {allTaken && !folded && <p className="small muted mb-3">{t('dash.allTaken')}</p>}
    </>
  )
}

/** the week from Monday, as the chips show it (0 = Sunday) */
const PLAN_WEEK = [1, 2, 3, 4, 5, 6, 0]

function MealMenu({ mealId, day, date, onClose, onCopyYesterday }: { mealId: string | null; day?: Day; date: string; onClose: () => void; onCopyYesterday: (id: string) => void }) {
  const { t, fmt, user } = useApp()
  const patchMe = usePatchMe()
  const router = useRouter()
  const [name, setName] = useState('')
  const [targets, setTargets] = useState<string[]>([])
  // meal plan: this meal again on these weekdays (today's weekday ticked to start with)
  const [planDays, setPlanDays] = useState<number[]>(() => [weekdayOf(date)])
  const [planning, setPlanning] = useState(false)
  const [copying, setCopying] = useState(false)
  // meal prep: the same meal on the next days (up to the end of the planning window)
  const lastDay = addDays(localISO(), PLAN_DAYS)
  const nextDays = Array.from({ length: 7 }, (_, i) => addDays(date, i + 1)).filter((d) => d <= lastDay)
  const meal = day?.meals.find((m) => m.id === mealId)
  if (!meal) return null
  async function save() {
    if (!meal || !meal.entries.length) return
    try {
      // no name typed: it takes the meal's name, as the placeholder promises
      await api('/api/v1/saved-meals', { body: { name: name.trim() || meal.name, entryIds: meal.entries.filter((e) => !e.pending).map((e) => e.id) } })
      invalidate('/api/v1/saved-meals')
      toast(t('common.saved'))
      setName('')
      onClose()
    } catch (e) {
      toast(errorText(e, t), true)
    }
  }
  async function plan() {
    if (!meal || !meal.entries.length || !planDays.length) return
    setPlanning(true)
    try {
      const r = await api<{ meal: { id: string } }>('/api/v1/saved-meals', { body: { name: name.trim() || meal.name, entryIds: meal.entries.filter((e) => !e.pending).map((e) => e.id) } })
      await patchMe({ settings: { mealPlan: [...(user.settings.mealPlan ?? []), { id: newPlanId(), mealId: r.meal.id, slot: meal.id, days: planDays }] } })
      invalidate('/api/v1/saved-meals', '/api/v1/diary/')
      toast(t('mplan.added', { n: planDays.length }), false, { label: t('mplan.see'), run: () => router.push('/settings/plan') })
      setName('')
      onClose()
    } catch (e) {
      toast(errorText(e, t), true)
    } finally {
      setPlanning(false)
    }
  }
  return (
    <Sheet open={!!mealId} onClose={onClose} title={meal.name}>
      <button className="btn mb-2" onClick={() => { onCopyYesterday(meal.id); onClose() }}>
        <Icon name="copy" /> {t('meal.copyFromYesterday')}
      </button>
      {meal.entries.some((e) => e.foodId) && (
        <button className="btn mb-2" onClick={() => { onClose(); router.push(`/recipes/new?from=${date}&meal=${meal.id}`) }}>
          <Icon name="book" /> {t('meal.makeRecipe')}
        </button>
      )}
      {meal.entries.length > 0 && nextDays.length > 0 && (
        <div className="mt-3">
          <span className="lbl">{t('meal.copyTo')}</span>
          <div className="chips !flex-wrap">
            {nextDays.map((d) => (
              <button key={d} className={'chip' + (targets.includes(d) ? ' on' : '')} aria-pressed={targets.includes(d)} onClick={() => setTargets((s) => (s.includes(d) ? s.filter((x) => x !== d) : [...s, d]))}>
                {fmt.date(d, { weekday: 'short', day: 'numeric' })}
              </button>
            ))}
          </div>
          <button
            className="btn tinted mt-2"
            disabled={!targets.length || copying}
            onClick={async () => {
              setCopying(true)
              try {
                for (const d of targets) await api('/api/v1/diary/copy', { body: { fromDate: date, toDate: d, fromMeal: meal.id, toMeal: meal.id } })
                invalidate('/api/v1/diary/', '/api/v1/analytics/')
                toast(t('meal.copiedTo', { n: targets.length }))
                setTargets([])
                onClose()
              } catch (e) {
                toast(errorText(e, t), true)
              } finally {
                setCopying(false)
              }
            }}
          >
            <Icon name="calendar" /> {t('meal.copyToGo', { n: targets.length })}
          </button>
        </div>
      )}
      {meal.entries.length > 0 && (
        <div className="mt-3">
          <label className="lbl" htmlFor="meal-name">{t('meal.saveName')}</label>
          <div className="flex gap-2">
            <input id="meal-name" className="field on2" value={name} onChange={(e) => setName(e.target.value)} placeholder={meal.name} />
            <button className="btn tinted sm" onClick={save} disabled={!meal.entries.length}>{t('common.save')}</button>
          </div>
          <p className="small muted mt-2">{t('meal.save')} · {t('dash.entries', { n: meal.entries.length })}</p>
        </div>
      )}
      {meal.entries.length > 0 && (
        <div className="mt-3">
          <span className="lbl">{t('mplan.every')}</span>
          <div className="chips !flex-wrap">
            {PLAN_WEEK.map((d) => (
              <button key={d} className={'chip' + (planDays.includes(d) ? ' on' : '')} aria-pressed={planDays.includes(d)} onClick={() => setPlanDays((s) => (s.includes(d) ? s.filter((x) => x !== d) : [...s, d]))}>
                {fmt.date(`2026-10-${18 + d}`, { weekday: 'short' })}
              </button>
            ))}
          </div>
          <button className="btn tinted mt-2" disabled={!planDays.length || planning} onClick={() => void plan()}>
            <Icon name="calendar" /> {t('mplan.go', { n: planDays.length })}
          </button>
          <p className="small muted mt-2">{t('mplan.hint')}</p>
        </div>
      )}
    </Sheet>
  )
}

function groupDrinks(list: Day['drinks']['entries']) {
  const m = new Map<string, { name: string; list: Day['drinks']['entries']; ml: number }>()
  for (const e of list) {
    const g = m.get(e.name) ?? { name: e.name, list: [], ml: 0 }
    g.list.push(e)
    g.ml += e.ml ?? 0
    m.set(e.name, g)
  }
  return [...m.values()]
}

/** Water today: progress toward the goal, a glass or a bottle in one tap, any other drink in the sheet. */
function WaterCard({ day, goal, date }: { day?: Day; goal?: number; date: string }) {
  const { t, fmt } = useApp()
  const [sheet, setSheet] = useState(false)
  const ml = day?.drinks.ml ?? 0
  const add = async (n: number) => {
    try {
      await quickWater(n, date, t)
      toast(t('drinks.logged', { ml: fmt.volume(n), name: t('drinks.kind.water') }))
    } catch (e) {
      toast(errorText(e, t), true)
    }
  }
  const undo = async (e: Entry) => {
    try {
      await api(`/api/v1/diary/entries/${e.id}`, { method: 'DELETE' })
      toast(t('common.deleted'), false, e.pending ? undefined : { label: t('common.undo'), run: () => void logAgain(e).catch((err) => toast(errorText(err, t), true)) })
      invalidate('/api/v1/diary/', '/api/v1/analytics/')
    } catch (e) {
      toast(errorText(e, t), true)
    }
  }
  return (
    <section className="card water-card" aria-labelledby="water-h">
      <h2 id="water-h" className="!mb-1 flex items-center justify-between">
        <span className="h-ic"><Icon name="glass" />{t('drinks.title')}</span>
        <Link href="/settings/notifications" className="hit text-acc-ink text-[0.8125rem] inline-flex items-center gap-1"><Icon name="bell" /> {t('drinks.reminders')}</Link>
      </h2>
      <div className="water-head">
        <b className="num">{fmt.litres(ml, ml % 1000 === 0 ? 0 : 2)}</b>
        <span className="num">{goal ? t('drinks.ofGoal', { goal: fmt.litres(goal) }) : t('drinks.noGoal')}</span>
      </div>
      <div className="wbar" role="progressbar" aria-valuenow={ml} aria-valuemin={0} aria-valuemax={goal ?? undefined} aria-label={t('drinks.water')}>
        <i style={{ width: `${goal ? Math.min(100, (ml / goal) * 100) : ml ? 100 : 0}%` }} />
      </div>
      <div className="water-actions">
        {fmt.glasses.map((g) => <button key={g} className="btn tinted" onClick={() => add(g)}>+{fmt.volume(g)}</button>)}
        <button className="btn" onClick={() => setSheet(true)}><Icon name="plus" /> {t('drinks.other')}</button>
      </div>
      {!!day?.drinks.mealMl && <p className="small muted mt-2">{t('drinks.fromMeals', { ml: fmt.volume(day.drinks.mealMl) })}</p>}
      {day && day.drinks.entries.length > 0 && (
        <div className="drink-chips">
          {/* one chip per kind of drink; × takes back the latest glass of it */}
          {groupDrinks(day.drinks.entries).map(({ name, list, ml }) => (
            <span key={name} className={'drink-chip' + (list.some((e) => e.pending) ? ' opacity-70' : '')}>
              {name}{list.length > 1 ? ` ${list.length}×` : ''}{ml ? ` · ${fmt.volume(ml)}` : ''}
              <button onClick={() => undo(list[list.length - 1])} aria-label={t('drinks.undoOne', { name })}><Icon name="xmark" /></button>
            </span>
          ))}
        </div>
      )}
      <DrinkSheet open={sheet} onClose={() => setSheet(false)} date={date} />
    </section>
  )
}

/** Three foods you often eat that fit what is left of today, one tap each. */
function WhatFits({ totals, targets, date }: { totals: Totals; targets: Targets; date: string }) {
  const { t, fmt, user } = useApp()
  const recent = useApi<{ items: Food[] }>('/api/v1/foods/recent')
  const [hidden, setHidden] = useState(false)
  const eaten = totals.totals
  const left = { energy: targets.energy !== undefined ? targets.energy - (eaten.energy ?? 0) : undefined, protein: targets.protein !== undefined ? targets.protein - (eaten.protein ?? 0) : undefined }
  const imperial = user.unitSystem === 'imperial'
  const cands = (recent.data?.items ?? []).flatMap((f) => {
    if (!f.last) return []
    try {
      const n = nutrientsFor(sheetFoodFromFood(f).basis, { amount: f.last.amount, unit: f.last.unit }).nutrients
      return [{ id: f.id, name: f.name, energy: n.energy, protein: n.protein, food: f }]
    } catch {
      return []
    }
  })
  const picks = totals.count > 0 ? whatFits(cands, left) : []
  if (hidden || !picks.length) return null
  return (
    <section className="card" aria-labelledby="fits-h">
      <div className="row-between">
        <h2 id="fits-h" className="h-ic !m-0"><Icon name="sparkles" />{t('fits.title')}</h2>
        <button className="iconbtn" onClick={() => setHidden(true)} aria-label={t('common.close')}><Icon name="xmark" /></button>
      </div>
      <p className="small muted mt-1">{left.protein !== undefined && left.protein >= 15 ? t('fits.protein', { g: fmt.num(left.protein, 0) }) : t('fits.energy', { kcal: fmt.energyNum(Math.max(0, left.energy ?? 0)) })}</p>
      <div className="sect-b !bg-surface-2 mt-2">
        {picks.map((p) => (
          <div key={p.food.id} className="lrow">
            <span className="lrow-m">
              <span className="lrow-t clamp2">{p.food.name}</span>
              <span className="lrow-s">{lastPortion(p.food.food, t, imperial)?.label}{p.food.protein !== undefined ? ` · ${fmt.num(p.food.protein, 0)} g ${t('nutrient.protein')}` : ''}{p.proteinShare !== null && left.protein! >= 15 ? ` · ${t('fits.closes', { pct: Math.round(p.proteinShare * 100) })}` : ''}</span>
            </span>
            <span className="lrow-v num">{p.food.energy !== undefined ? fmt.energyNum(p.food.energy) : ''}</span>
            <button className="quick-add" onClick={() => void logLast(p.food.food, date, defaultMeal(user.settings.mealSlots), t).catch((e) => toast(errorText(e, t), true))} aria-label={t('add.again', { name: p.food.name, amount: lastPortion(p.food.food, t, imperial)?.label ?? '' })}>
              <Icon name="plus" />
            </button>
          </div>
        ))}
      </div>
    </section>
  )
}

/** A nudge on Today when the weekly check-in is due; nothing otherwise. */
function CheckInPill({ today }: { today: string }) {
  const { t } = useApp()
  const r = useApi<{ due: boolean }>(`/api/v1/checkin?date=${today}`)
  if (!r.data?.due) return null
  return (
    <Link href="/checkin" className="ci-pill press">
      <Icon name="sparkles" />
      <span>{t('checkin.ready')}</span>
      <Icon name="chevronRight" className="chev" />
    </Link>
  )
}

/** What the day's targets are: training, rest, or (my own week) a high or low day. */
type DayKind = { training: boolean | null; delta: number; swapped?: boolean }

/**
 * The training or rest chip. With fixed days or openGym it is a switch for this one day (#91):
 * a tap makes it the other kind, a tap on a swapped day puts it back on the schedule.
 */
function DayKindChip({ date, day }: { date: string; day: DayKind }) {
  const { t, fmt } = useApp()
  const [busy, setBusy] = useState(false)
  const high = day.training ?? day.delta > 0
  const icon = day.training === null ? (high ? 'flame' : 'moon') : day.training ? 'dumbbell' : 'moon'
  const text =
    day.training === null
      ? t(high ? 'dayT.pillHigh' : 'dayT.pillLow', { kcal: fmt.num(Math.abs(day.delta)) })
      : day.training
        ? t('dayT.pillTrain', { kcal: fmt.num(day.delta) })
        : t('dayT.pillRest', { kcal: fmt.num(-day.delta) })
  const cls = 'train-chip' + (high ? ' done' : ' rest')
  if (day.training === null) return <span className={cls}><Icon name={icon} />{text}</span>
  const hint = t(day.swapped ? 'dayT.swapBack' : day.training ? 'dayT.swapToRest' : 'dayT.swapToTrain')
  async function swap() {
    setBusy(true)
    try {
      const kind = day.swapped ? null : day.training ? 'rest' : 'train'
      const r = await api<{ training: boolean; swapped: boolean }>('/api/v1/me/targets/swap', { method: 'PUT', body: { date, kind } })
      invalidate('/api/v1/me/targets', '/api/v1/analytics/')
      toast(t(!r.swapped ? 'dayT.swapUndone' : r.training ? 'dayT.swappedTrain' : 'dayT.swappedRest'))
    } catch (e) {
      toast(errorText(e, t), true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <button className={cls} onClick={() => void swap()} disabled={busy} aria-label={`${text} ${hint}`} title={hint}>
      <Icon name={icon} />
      {text}
      {day.swapped && <Icon name="arrowsCycle" />}
    </button>
  )
}

/** The week so far against the target: room for Saturday, or a heads-up. */
function WeekPill({ today }: { today: string }) {
  const { t, fmt } = useApp()
  const from = mondayOf(today)
  const r = useApi<{ days: { date: string; logged: boolean; incomplete: boolean; food: { energy?: number }; targets: { energy?: number } | null }[] }>(from < addDays(today, -1) ? `/api/v1/analytics/history?from=${from}&to=${addDays(today, -1)}` : null)
  const b = r.data ? weekBalance(r.data.days.map((d) => ({ date: d.date, logged: d.logged, incomplete: d.incomplete, energy: d.food.energy, target: d.targets?.energy ?? null })), today) : null
  if (!b) return null
  const v = `${fmt.energyNum(Math.abs(b.kcal))} ${fmt.energyUnit}`
  return (
    <Link href="/stats" className={'train-chip' + (Math.abs(b.kcal) <= 100 ? ' done' : '')}>
      <Icon name="calendar" /> {Math.abs(b.kcal) <= 100 ? t('week.onTarget') : b.kcal < 0 ? t('week.under', { v }) : t('week.over', { v })}
    </Link>
  )
}

/** What training says about this day: the workout done, the one planned, or a rest day. */
function TrainingChip({ date, weightKg }: { date: string; weightKg: number | null }) {
  const { t, fmt } = useApp()
  const r = useApi<TrainingView>(`/api/v1/integration/training?from=${addDays(date, -28)}&to=${date}`)
  // a request that failed is no training data (the on-phone build has no training route): nothing to show
  const view = trainingOf(r)
  if (!view.linked) return null
  const done = view.workouts.filter((w) => w.d === date)
  const planned = view.plan[date]
  if (!done.length && !planned) return null
  // only today: "usually around 17:00" and the fuel hint make no sense for next Thursday
  const usual = date === localISO() ? usualStart(view.workouts, fmt) : null
  return (
    <>
      {done.map((w, i) => {
        const kcal = sessionKcal(w.minutes, weightKg)
        return (
          // a tap explains the number (a tooltip alone never reaches a phone)
          <button key={i} type="button" className="train-chip done" disabled={!kcal} onClick={() => toast(t('train.kcalTitle'))}>
            <Icon name="dumbbell" /> {w.name}
            {w.minutes ? ` · ${w.minutes} min` : ''}
            {kcal ? ` · ${t('train.kcal', { kcal: `${fmt.energyNum(kcal)} ${fmt.energyUnit}` })}` : ''}
            {w.prs ? ` · ${t('train.prs', { n: w.prs })}` : ''}
          </button>
        )
      })}
      {!done.length && planned && (
        <span className={'train-chip' + (planned === 'rest' ? ' rest' : '')}>
          <Icon name={planned === 'rest' ? 'moon' : 'dumbbell'} /> {planned === 'rest' ? t('train.rest') : usual ? t('train.plannedAt', { name: planned, time: usual }) : t('train.planned', { name: planned })}
        </span>
      )}
      {!done.length && planned && planned !== 'rest' && usual && <span className="train-chip"><Icon name="clock2" /> {t('train.fuel')}</span>}
    </>
  )
}

/**
 * Protein meals: how many meals brought at least 0.4 g per kg (at least 20 g), out of four. Spreading
 * protein beats one big dinner for people who train (Schoenfeld & Aragon 2018). A nudge, not a rule.
 */
function ProteinMeals({ day, weightKg, target, date }: { day: Day; weightKg: number | null; target?: number; date: string }) {
  const { t, fmt, user } = useApp()
  const r = useApi<TrainingView>(`/api/v1/integration/training?from=${addDays(date, -28)}&to=${date}`)
  const meals = day.meals.filter((m) => m.entries.length)
  if (!meals.length || (!weightKg && !target)) return null
  const f = proteinFeedings(day.meals.map((m) => m.subtotal.totals.protein ?? 0), weightKg, target, user.settings.mealSlots.length)
  // no answer at all (the on-phone build has no training route) reads as a day nothing was trained
  const lifted = trainingOf(r).workouts.some((w) => w.d === date)
  return (
    <div className="pmeals" role="group" aria-label={`${t('pmeals.title')}: ${t('pmeals.count', { n: Math.min(f.count, f.goal), goal: f.goal })}`}>
      <div className="pmeals-h">
        <span>{t('pmeals.title')}</span>
        <span className="pmeals-dots" aria-hidden="true">
          {Array.from({ length: f.goal }, (_, i) => <i key={i} className={i < f.count ? 'on' : undefined} />)}
        </span>
        <span className="num muted">{t('pmeals.count', { n: Math.min(f.count, f.goal), goal: f.goal })}</span>
      </div>
      <p className="small dim">{t('pmeals.per', { g: fmt.num(f.per) })}{lifted && f.count < f.goal ? ` ${t('pmeals.lift')}` : ''}</p>
    </div>
  )
}

/** The usual start time (lib/training) as a local clock time. */
function usualStart(workouts: TrainingView['workouts'], fmt: { time: (d: Date) => string }): string | null {
  const m = usualStartMinutes(workouts)
  return m === null ? null : fmt.time(new Date(2000, 0, 1, Math.floor(m / 60), m % 60))
}
