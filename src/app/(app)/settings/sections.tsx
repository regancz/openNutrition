'use client'
// The settings pages. The root (settings/page.tsx) lists them; settings/[page] renders one.
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Fragment, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { useApp } from '@/components/AppProvider'
import Icon from '@/components/Icon'
import { SwipeRow } from '@/components/SwipeRow'
import { ImportPage } from './ImportPage'
import { GarminSection } from './GarminSection'
import { Invites } from './Invites'
import { UpdatesPage } from './Updates'
import { TutorialsPage } from './Tutorials'
import { IS_LOCAL } from '@/lib/client/local'
import { saveFromApi } from '@/lib/client/saveFile'
import { PhoneBackup } from './PhoneBackup'
import { LookPage, NotificationsPage, TodaySettingsPage, StatsSettingsPage } from './personal'
import { usePatchMe } from './usePatchMe'
import { PlanPage } from './plan'
import { countryCodes } from '@/lib/offCountry'
import { NumberInput, Row, Section, Segmented, SelectRow, Sheet, Stepper, Switch, toast, errorText } from '@/components/ui'
import { LOCALES } from '@/i18n'
import { MEAL_TINT, mealIcon, nutrientIcon } from '@/lib/client/icons'
import { api, invalidate, useApi } from '@/lib/client/api'
import { ACCURACY_PLATES, PHOTOS_PER_DAY, PRICES_AS_OF, yearlyPhotoCost } from '@/lib/aiCost'
import { addPasskey, deviceLabel, passkeyAssertion, passkeyCancelled, passkeysSupported } from '@/lib/client/passkey'
import { addDays, localISO } from '@/lib/client/format'
import { ActivityRings } from '@/components/ActivityRings'
import { ALL_SWATCHES, MAX_RINGS, RING_COLORS, RING_METRICS, isHexColor, ringColor, userRings, type RingConf, type RingColor, type RingMetric } from '@/lib/client/rings'
import type { Targets } from '@/lib/client/types'
import type { MessageKey } from '@/i18n'
import { ALLERGENS } from '@/lib/allergens'
import { DEFAULT_DAY_TARGETS, balanceWeek, weekBalance } from '@/lib/dayTargets'
import { intlLocale } from '@/i18n/locales'

export const PAGES = {
  targets: { title: 'settings.targets', icon: 'target', tint: 'var(--green)' },
  rings: { title: 'rings.title', icon: 'circle', tint: 'var(--rc-coral)' },
  drinks: { title: 'drinks.title', icon: 'glass', tint: 'var(--rc-sky)' },
  notifications: { title: 'notif.title', icon: 'bell', tint: 'var(--red)' },
  meals: { title: 'settings.meals', icon: 'utensils', tint: 'var(--orange)' },
  plan: { title: 'mplan.title', icon: 'calendar', tint: 'var(--green)', parent: 'meals' },
  general: { title: 'settings.general', icon: 'globe', tint: 'var(--teal)' },
  look: { title: 'look.title', icon: 'moon', tint: 'var(--indigo)' },
  // a page under Look & Today: its back button goes there, and the settings root does not list it
  today: { title: 'today.custom.title', icon: 'house', tint: 'var(--orange)', parent: 'look' },
  stats: { title: 'stats.custom.title', icon: 'chartLine', tint: 'var(--teal)', parent: 'look' },
  photos: { title: 'settings.ai', icon: 'sparkles', tint: 'var(--purple)' },
  data: { title: 'settings.data', icon: 'lock', tint: 'var(--blue)' },
  import: { title: 'import.title', icon: 'download', tint: 'var(--indigo)' },
  account: { title: 'settings.account', icon: 'person', tint: 'var(--grey)' },
  // only reachable from the app section of the settings root (the Android app)
  updates: { title: 'update.title', icon: 'download', tint: 'var(--blue)' },
  // the app tour and the tutorials, run again (components/Tour.tsx)
  tutorials: { title: 'tour.tutorials', icon: 'bookmark', tint: 'var(--purple)' },
} as const satisfies Record<string, { title: MessageKey; icon: string; tint: string; parent?: string }>
export type PageId = keyof typeof PAGES

export { usePatchMe }

export function SettingsPageBody({ page }: { page: PageId }) {
  switch (page) {
    case 'targets':
      return <TargetsPage />
    case 'rings':
      return <RingsPage />
    case 'drinks':
      return <DrinksPage />
    case 'meals':
      return <MealsPage />
    case 'plan':
      return <PlanPage />
    case 'general':
      return <GeneralPage />
    case 'look':
      return <LookPage />
    case 'today':
      return <TodaySettingsPage />
    case 'stats':
      return <StatsSettingsPage />
    case 'notifications':
      return <NotificationsPage />
    case 'photos':
      return <PhotosPage />
    case 'data':
      return <DataPage />
    case 'import':
      return <ImportPage />
    case 'account':
      return <AccountPage />
    case 'updates':
      return <UpdatesPage />
    case 'tutorials':
      return <TutorialsPage />
  }
}

// ------------------------------------------------------------------ targets --

/** `current` includes a training/rest day adjustment; `base` is what the person set (edit that one) */
type TargetsResp = { current: Targets | null; base?: Targets | null; history: { effectiveFrom: string; targets: Targets }[] }

function TargetsPage() {
  const { t, user } = useApp()
  const r = useApi<TargetsResp>('/api/v1/me/targets')
  return (
    <>
      {r.data ? <TargetsForm key={JSON.stringify(r.data.base ?? r.data.current)} current={r.data.base ?? r.data.current} history={r.data.history} kj={user.energyUnit === 'kj'} /> : <div className="sect-b skeleton mb-5" style={{ height: 330 }} />}
      {r.data && <DayTargetsSection base={r.data.base ?? r.data.current} />}
      {r.data && <MealSplitSection base={r.data.base ?? r.data.current} />}
      <Section>
        <Row icon="sparkles" tint="var(--green)" title={t('settings.recalc')} subtitle={t('settings.recalcHint')} chevron href="/welcome?step=goal&from=settings" />
        <Row icon="info" tint="var(--grey)" title={t('how.title')} subtitle={t('how.rowHint')} chevron href="/how" />
      </Section>
      {r.data && r.data.history.length > 1 && (
        <Section title={t('settings.targetsHistory')}>
          {[...r.data.history].reverse().slice(0, 8).map((h) => (
            <TargetHistoryRow key={h.effectiveFrom} from={h.effectiveFrom} targets={h.targets} />
          ))}
        </Section>
      )}
    </>
  )
}

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 0]

/** Training days get more (mostly carbs), rest days a little less; the week stays the same. */
function DayTargetsSection({ base }: { base: Targets | null }) {
  const { t, fmt, user } = useApp()
  const patch = usePatchMe()
  const og = useApi<{ linked: boolean }>('/api/v1/integration/opengym')
  const c = user.settings.dayTargets ?? DEFAULT_DAY_TARGETS
  const set = (next: Partial<typeof c>) => patch({ settings: { dayTargets: { ...c, ...next } } }).then(() => invalidate('/api/v1/me/targets', '/api/v1/analytics/'))
  const perWeek = c.source === 'weekdays' ? c.weekdays.length : user.settings.profile?.trainingDays ?? 3
  const restLess = perWeek > 0 && perWeek < 7 ? Math.round((c.extraKcal * perWeek) / (7 - perWeek)) : 0
  const dayName = (d: number, weekday: 'short' | 'long' = 'short') => new Intl.DateTimeFormat(intlLocale(user.locale), { weekday, timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 9, 18 + d)))
  const custom = c.source === 'custom'
  const perDay = Array.from({ length: 7 }, (_, i) => c.perDay?.[i] ?? 0)
  const off = weekBalance(perDay)
  const sources = [...(og.data?.linked ? [{ value: 'opengym' as const, label: <span className="text-[0.8125rem]">openGym</span> }] : []), { value: 'weekdays' as const, label: <span className="text-[0.8125rem]">{t('dayT.weekdays')}</span> }, { value: 'custom' as const, label: <span className="text-[0.8125rem]">{t('dayT.custom')}</span> }]
  return (
    <section className="sect">
      <span className="sect-t">{t('dayT.title')}</span>
      <div className="sect-b">
        <div className="lrow">
          <span className="lrow-i" style={{ '--tint': 'var(--orange)' } as React.CSSProperties}><Icon name="dumbbell" /></span>
          <span className="lrow-m"><span className="lrow-t">{t('dayT.enable')}</span><span className="lrow-s">{t('dayT.enableHint')}</span></span>
          <Switch checked={c.enabled} onChange={(v) => void set({ enabled: v })} label={t('dayT.enable')} disabled={!base?.energy} />
        </div>
        {c.enabled && (
          <>
            <div className="lrow !flex-wrap gap-y-2">
              <span className="lrow-m"><span className="lrow-t">{t('dayT.source')}</span></span>
              <div style={{ width: sources.length > 2 ? '100%' : 230 }}>
                <Segmented value={c.source === 'opengym' && !og.data?.linked ? 'weekdays' : c.source} onChange={(v) => void set({ source: v })} label={t('dayT.source')} options={sources} />
              </div>
            </div>
            {custom &&
              WEEKDAYS.map((d) => (
                <div key={d} className="lrow">
                  <span className="lrow-m">
                    <span className="lrow-t">{dayName(d, 'long')}</span>
                    <span className="lrow-s num">{fmt.energy((base?.energy ?? 0) + perDay[d])}</span>
                  </span>
                  <div style={{ width: 170 }}>
                    <Stepper value={perDay[d]} onChange={(v) => void set({ perDay: perDay.map((x, i) => (i === d ? Math.round(v ?? 0) : x)) })} step={50} min={-1500} max={1500} unit="kcal" ariaLabel={dayName(d, 'long')} />
                  </div>
                </div>
              ))}
            {custom && off !== 0 && (
              <div className="px-3.5 py-3">
                <button className="btn sm" onClick={() => void set({ perDay: balanceWeek(perDay) })}>{t('dayT.balance')}</button>
              </div>
            )}
            {!custom && (c.source === 'weekdays' || !og.data?.linked) && (
              <div className="lrow !flex-wrap gap-y-2">
                <span className="lrow-m"><span className="lrow-t">{t('dayT.days')}</span></span>
                <div className="chips !flex-wrap w-full">
                  {WEEKDAYS.map((d) => (
                    <button key={d} className={'chip' + (c.weekdays.includes(d) ? ' on' : '')} aria-pressed={c.weekdays.includes(d)} onClick={() => void set({ weekdays: c.weekdays.includes(d) ? c.weekdays.filter((x) => x !== d) : [...c.weekdays, d] })}>
                      {dayName(d)}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {!custom && <div className="lrow">
              <span className="lrow-m"><span className="lrow-t">{t('dayT.extra')}</span></span>
              <div style={{ width: 170 }}><Stepper value={c.extraKcal} onChange={(v) => v && void set({ extraKcal: Math.round(v) })} step={50} min={50} max={1000} unit="kcal" ariaLabel={t('dayT.extra')} /></div>
            </div>}
          </>
        )}
      </div>
      <div className="sect-f">
        {!base?.energy ? t('dayT.needEnergy') : c.enabled && custom ? (off === 0 ? t('dayT.customFit') : t(off > 0 ? 'dayT.customOver' : 'dayT.customUnder', { kcal: fmt.num(Math.abs(off)) })) : c.enabled ? `${t('dayT.summary', { plus: fmt.num(c.extraKcal), minus: fmt.num(restLess), n: perWeek })} ${t('dayT.swapTip')}` : t('dayT.off')}
      </div>
    </section>
  )
}

/** The usual way people spread a day, by slot id; other slots share what is left. */
const SPLIT_DEFAULT: Record<string, number> = { breakfast: 25, lunch: 35, dinner: 30, snacks: 10 }

/** A share of the day's energy per meal, so lunch shows "520 of 600 kcal". */
function MealSplitSection({ base }: { base: Targets | null }) {
  const { t, fmt, user } = useApp()
  const patch = usePatchMe()
  const slots = user.settings.mealSlots
  const fallback = () => {
    const known = slots.filter((s) => SPLIT_DEFAULT[s.id] !== undefined)
    if (known.length === slots.length) return Object.fromEntries(slots.map((s) => [s.id, SPLIT_DEFAULT[s.id]]))
    const each = Math.floor(100 / slots.length / 5) * 5
    return Object.fromEntries(slots.map((s, i) => [s.id, i === 0 ? 100 - each * (slots.length - 1) : each]))
  }
  const c = user.settings.mealSplit ?? { enabled: false, pct: fallback() }
  const set = (next: Partial<typeof c>) => patch({ settings: { mealSplit: { ...c, ...next } } })
  const sum = slots.reduce((a, s) => a + (c.pct[s.id] ?? 0), 0)
  return (
    <section className="sect">
      <span className="sect-t">{t('split.title')}</span>
      <div className="sect-b">
        <div className="lrow">
          <span className="lrow-i" style={{ '--tint': 'var(--blue)' } as React.CSSProperties}><Icon name="utensils" /></span>
          <span className="lrow-m"><span className="lrow-t">{t('split.enable')}</span><span className="lrow-s">{t('split.enableHint')}</span></span>
          <Switch checked={c.enabled} onChange={(v) => void set({ enabled: v, pct: Object.keys(c.pct).length ? c.pct : fallback() })} label={t('split.enable')} disabled={!base?.energy} />
        </div>
        {c.enabled &&
          slots.map((s) => (
            <div key={s.id} className="lrow">
              <span className="lrow-m"><span className="lrow-t">{s.name}</span>{base?.energy ? <span className="lrow-s num">{fmt.energy(Math.round((base.energy * (c.pct[s.id] ?? 0)) / 100))}</span> : null}</span>
              <div style={{ width: 150 }}><Stepper value={c.pct[s.id] ?? 0} onChange={(v) => void set({ pct: { ...c.pct, [s.id]: Math.max(0, Math.min(100, Math.round(v ?? 0))) } })} step={5} min={0} max={100} unit="%" ariaLabel={s.name} /></div>
            </div>
          ))}
      </div>
      <div className="sect-f">{!base?.energy ? t('dayT.needEnergy') : c.enabled ? (sum === 100 ? t('split.ok') : t('split.sum', { pct: sum })) : t('split.off')}</div>
    </section>
  )
}

function TargetHistoryRow({ from, targets }: { from: string; targets: Targets }) {
  const { t, fmt } = useApp()
  const parts = [targets.energy !== undefined ? fmt.energy(targets.energy) : null, targets.protein !== undefined ? `${fmt.num(targets.protein, 0)} g ${t('nutrient.protein')}` : null].filter(Boolean)
  return <Row title={t('settings.since', { date: fmt.date(from, { day: 'numeric', month: 'long', year: 'numeric' }) })} subtitle={parts.join(' · ') || '–'} />
}

/** Protein / carbs / fat as a share of energy, in percent. */
const MACRO_PRESETS = [
  { id: 'balanced', p: 25, c: 45, f: 30 },
  { id: 'highProtein', p: 35, c: 35, f: 30 },
  { id: 'lowCarb', p: 30, c: 25, f: 45 },
  { id: 'keto', p: 25, c: 5, f: 70 },
]

const TARGET_FIELDS: [keyof Targets, string][] = [
  ['energy', 'kcal'],
  ['protein', 'g'],
  ['carbohydrate', 'g'],
  ['fat', 'g'],
  ['fibre', 'g'],
  ['sugars', 'g'],
  ['sodium', 'mg'],
  ['water', 'ml'],
]

function TargetsForm({ current, history, kj }: { current: Targets | null; history: { effectiveFrom: string }[]; kj: boolean }) {
  const { t, fmt, user } = useApp()
  const rings = userRings(user)
  const dot = (k: string) => {
    const r = rings.find((x) => x.metric === k)
    return r ? ringColor(r.color) : 'var(--grey)'
  }
  const conv = (v: number | undefined) => (v === undefined ? null : kj ? Math.round(v * 4.184) : v)
  const initial = Object.fromEntries(TARGET_FIELDS.map(([k]) => [k, k === 'energy' ? conv(current?.energy) : k === 'water' && current?.water ? fmt.fromMl(current.water) : (current?.[k] ?? null)])) as Record<string, number | null>
  const [vals, setVals] = useState(initial)
  const today = localISO()
  const [from, setFrom] = useState(today)
  const [busy, setBusy] = useState(false)
  const dateRef = useRef<HTMLInputElement>(null)
  const replaced = from < today ? history.filter((h) => h.effectiveFrom > from && h.effectiveFrom <= today).length : 0
  // protein and fat per kg of body weight instead of grams: the weekly check-in keeps them in step with the weight
  const patchMe = usePatchMe()
  const savedPk = user.settings.macroPerKg ? { protein: user.settings.macroPerKg.protein ?? 2, fat: user.settings.macroPerKg.fat ?? 0.8 } : null
  const [pk, setPk] = useState<{ protein: number; fat: number } | null>(savedPk)
  // your own split in % (#15), applied like a preset: grams from today's energy target
  const [own, setOwn] = useState<{ p: number | null; c: number | null; f: number | null } | null>(null)
  const ownSum = own ? (own.p ?? 0) + (own.c ?? 0) + (own.f ?? 0) : 0
  const applySplit = (energy: number, p: number, c: number, f: number) =>
    setVals((v) => ({ ...v, protein: Math.round((energy * p) / 400 / 5) * 5, carbohydrate: Math.round((energy * c) / 400 / 5) * 5, fat: Math.round((energy * f) / 900) }))
  const dirty = JSON.stringify(vals) !== JSON.stringify(initial) || from !== today || JSON.stringify(pk) !== JSON.stringify(savedPk)
  async function save() {
    const targets: Record<string, number> = {}
    for (const [k, v] of Object.entries(vals)) if (v !== null) targets[k] = k === 'energy' && kj ? v / 4.184 : k === 'water' ? Math.round(fmt.toMl(v)) : v
    setBusy(true)
    try {
      // from a past date on means up to today too: the later targets in between make way (#94)
      await api('/api/v1/me/targets', { method: 'PUT', body: { effectiveFrom: from, targets, ...(from < today ? { replaceUntil: today } : {}) } })
      if (JSON.stringify(pk) !== JSON.stringify(savedPk)) await patchMe({ settings: { macroPerKg: pk } })
      invalidate('/api/v1/me/targets', '/api/v1/analytics/', '/api/v1/checkin')
      toast(t('common.saved'))
    } catch (e) {
      toast(errorText(e, t), true)
    } finally {
      setBusy(false)
    }
  }
  // macros as a share of the energy goal (4 / 4 / 9 kcal per g), and whether they add up to it
  const kcal = vals.energy ? (kj ? vals.energy / 4.184 : vals.energy) : null
  const macroKcal = { protein: (vals.protein ?? 0) * 4, carbohydrate: (vals.carbohydrate ?? 0) * 4, fat: (vals.fat ?? 0) * 9 }
  const macroSum = macroKcal.protein + macroKcal.carbohydrate + macroKcal.fat
  const share = (k: keyof typeof macroKcal) => (kcal && vals[k] ? Math.round((macroKcal[k] / kcal) * 100) : null)
  const off = kcal && vals.protein && vals.carbohydrate && vals.fat ? Math.round(macroSum - kcal) : null
  // lifters think in grams of protein per kg of body weight: show it next to the grams
  const recentW = useApi<{ items: { date: string; weightKg: number }[] }>(`/api/v1/body-weights?from=${addDays(today, -60)}&to=${today}`)
  const lastKg = recentW.data?.items.length ? recentW.data.items[recentW.data.items.length - 1].weightKg : null
  const perKg = lastKg && vals.protein ? vals.protein / lastKg : null
  const r5 = (v: number) => Math.round(v / 5) * 5
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(v * 10) / 10))
  /** grams from the per-kg values; carbohydrate takes what is left of the energy */
  const fromPk = (next: { protein: number; fat: number }, energyKcal: number | null) => {
    if (!lastKg) return {}
    const protein = r5(next.protein * lastKg)
    const fat = r5(next.fat * lastKg)
    return { protein, fat, ...(energyKcal ? { carbohydrate: r5(Math.max(0, (energyKcal - protein * 4 - fat * 9) / 4)) } : {}) }
  }
  const togglePk = (on: boolean) => {
    if (!on) return setPk(null)
    if (!lastKg) return
    const next = { protein: clamp(vals.protein ? vals.protein / lastKg : 2, 0.5, 4), fat: clamp(vals.fat ? vals.fat / lastKg : 0.8, 0.3, 2.5) }
    setPk(next)
    setVals((v) => ({ ...v, ...fromPk(next, kcal) }))
  }
  const setPkField = (k: 'protein' | 'fat', v: number | null) => {
    if (!pk || v === null) return
    const next = { ...pk, [k]: k === 'protein' ? Math.min(4, v) : Math.min(2.5, v) }
    setPk(next)
    if (next[k] >= (k === 'protein' ? 0.5 : 0.3)) setVals((s) => ({ ...s, ...fromPk(next, kcal) }))
  }
  const setField = (k: string, v: number | null) =>
    setVals((s) => {
      const out = { ...s, [k]: v }
      // with per-kg macros a new energy target moves the carbs, protein and fat stay
      if (pk && k === 'energy' && v) Object.assign(out, fromPk(pk, kj ? v / 4.184 : v))
      return out
    })
  const fromLabel = from === today ? t('common.today') : from === addDays(today, -1) ? t('common.yesterday') : fmt.date(from, { day: 'numeric', month: 'short', year: 'numeric' })
  return (
    <>
      <section className="sect" id="targets">
        <div className="sect-b">
          {TARGET_FIELDS.map(([k, u]) => (
            <Fragment key={k}>
            {k === 'protein' && (
              <div className="lrow">
                <span className="lrow-m"><span className="lrow-t">{t('perKg.enable')}</span><span className="lrow-s">{lastKg ? t('perKg.hint', { kg: fmt.weight(lastKg) }) : t('perKg.needWeight')}</span></span>
                <Switch checked={!!pk} onChange={togglePk} label={t('perKg.enable')} disabled={!lastKg && !pk} />
              </div>
            )}
            {k === 'protein' && kcal && !pk ? (
              <div className="lrow !flex-wrap gap-y-2">
                <span className="lrow-m"><span className="lrow-s">{t('preset.hint')}</span></span>
                <div className="chips !flex-wrap w-full">
                  {MACRO_PRESETS.map((p) => (
                    <button key={p.id} className="chip" onClick={() => applySplit(kcal, p.p, p.c, p.f)}>
                      {t(`preset.${p.id}` as MessageKey)} <span className="dim">{p.p}/{p.c}/{p.f}</span>
                    </button>
                  ))}
                  <button className={'chip' + (own ? ' on' : '')} aria-expanded={!!own} onClick={() => setOwn(own ? null : { p: 30, c: 40, f: 30 })}>{t('preset.own')}</button>
                </div>
                {own && (
                  <div className="flex flex-wrap items-center gap-2 w-full">
                    {(['p', 'c', 'f'] as const).map((k) => (
                      <span key={k} className="inline-flex items-center gap-1">
                        <NumberInput className="t-in num !w-[64px]" value={own[k]} onChange={(v) => setOwn((o) => (o ? { ...o, [k]: v } : o))} ariaLabel={t(k === 'p' ? 'nutrient.protein' : k === 'c' ? 'nutrient.carbohydrate' : 'nutrient.fat') + ' %'} />
                        <span className="t-u">% {t(k === 'p' ? 'nutrient.protein' : k === 'c' ? 'nutrient.carbohydrate' : 'nutrient.fat')}</span>
                      </span>
                    ))}
                    <button className="btn tinted sm" disabled={ownSum !== 100} onClick={() => own && applySplit(kcal, own.p ?? 0, own.c ?? 0, own.f ?? 0)}>{ownSum === 100 ? t('preset.apply') : t('preset.sum', { pct: ownSum })}</button>
                  </div>
                )}
              </div>
            ) : null}
            <label className="lrow t-row" htmlFor={'t-' + k}>
              <span className="meal-i" style={{ '--tint': dot(k) } as React.CSSProperties}><Icon name={nutrientIcon(k)} /></span>
              <span className="lrow-m"><span className="lrow-t">{t(`nutrient.${k}` as MessageKey)}</span></span>
              {pk && (k === 'protein' || k === 'fat') ? (
                <>
                  <NumberInput id={'t-' + k} className="t-in num" value={pk[k]} onChange={(v) => setPkField(k, v)} placeholder="–" ariaLabel={`${t(`nutrient.${k}` as MessageKey)} (g/kg)`} />
                  <span className="t-u">g/kg</span>
                  <span className="t-pct num">{vals[k] !== null ? `${fmt.num(vals[k]!, 0)} g` : ''}</span>
                </>
              ) : (
                <>
                  <NumberInput id={'t-' + k} className="t-in num" value={vals[k]} onChange={(v) => setField(k, v)} placeholder="–" ariaLabel={`${t(`nutrient.${k}` as MessageKey)} (${k === 'energy' && kj ? 'kJ' : k === 'water' ? fmt.volumeUnit : u})`} />
                  <span className="t-u">{k === 'energy' && kj ? 'kJ' : k === 'water' ? fmt.volumeUnit : u}</span>
                  {(k === 'protein' || k === 'carbohydrate' || k === 'fat') && <span className="t-pct num">{share(k) !== null ? `${share(k)} %` : ''}</span>}
                </>
              )}
            </label>
            </Fragment>
          ))}
        </div>
        {pk ? <div className="sect-f">{t('perKg.follows')}</div> : perKg !== null && <div className="sect-f">{t('settings.proteinPerKg', { v: fmt.num(perKg, 1) })}</div>}
        {off !== null && (
          <div className={'sect-f' + (Math.abs(off) > (kcal ?? 0) * 0.08 ? ' !text-[var(--orange-t)]' : '')}>
            {Math.abs(off) <= (kcal ?? 0) * 0.08 ? t('settings.macrosFit', { kcal: fmt.num(Math.round(macroSum)) }) : t(off > 0 ? 'settings.macrosOver' : 'settings.macrosUnder', { kcal: fmt.num(Math.abs(off)) })}
          </div>
        )}
      </section>
      <section className="sect">
        <div className="sect-b">
          <div className="lrow">
            <span className="lrow-i" style={{ '--tint': 'var(--red)' } as React.CSSProperties}><Icon name="calendar" /></span>
            <span className="lrow-m"><span className="lrow-t">{t('settings.targetsFrom')}</span></span>
            <span className="pill-date">
              {fromLabel}
              <input
                ref={dateRef}
                type="date"
                value={from}
                max={addDays(today, 365)}
                aria-label={t('settings.targetsFrom')}
                onClick={(e) => {
                  try {
                    ;(e.currentTarget as HTMLInputElement & { showPicker?: () => void }).showPicker?.()
                  } catch {}
                }}
                onChange={(e) => e.target.value && setFrom(e.target.value)}
              />
            </span>
          </div>
        </div>
        <div className="sect-f">{from < today ? t('settings.targetsPast') + (replaced ? ' ' + t(replaced === 1 ? 'settings.targetsReplacesOne' : 'settings.targetsReplaces', { n: replaced }) : '') : t('settings.targetsHint')}</div>
      </section>
      <div className={'save-bar' + (dirty ? ' show' : '')}>
        <button className="btn primary" onClick={save} disabled={busy || !dirty}>{t('common.save')}</button>
      </div>
    </>
  )
}

// -------------------------------------------------------------------- rings --

const PREVIEW_FILL = [0.82, 0.64, 0.9, 0.5]

function RingsPage() {
  const { t, user } = useApp()
  const patch = usePatchMe()
  const rings = userRings(user)
  const save = (next: RingConf[]) => patch({ settings: { rings: next } })
  const label = (m: RingMetric) => (m === 'supplements' ? t('tab.supplements') : t(`nutrient.${m}` as MessageKey))
  const set = (i: number, p: Partial<RingConf>) => save(rings.map((r, j) => (j === i ? { ...r, ...p } : r)))
  const move = (i: number, d: -1 | 1) => {
    const next = [...rings]
    ;[next[i], next[i + d]] = [next[i + d], next[i]]
    save(next)
  }
  const free = RING_METRICS.filter((m) => !rings.some((r) => r.metric === m))
  const freeColor: RingColor = RING_COLORS.find((c) => !rings.some((r) => r.color === c)) ?? 'slate'
  return (
    <>
      <div className="rings-preview">
        <ActivityRings size={170} rings={rings.map((r, i) => ({ value: PREVIEW_FILL[i], goal: 1, color: ringColor(r.color) }))} />
        <ol className="rings-legend">
          {rings.map((r) => (
            <li key={r.metric}><i style={{ background: ringColor(r.color) }} />{label(r.metric)}</li>
          ))}
        </ol>
      </div>
      {rings.map((r, i) => (
        <section key={r.metric} className="sect ring-card">
          <div className="sect-b p-3.5">
            <div className="flex items-center gap-2 mb-3">
              <span className="ring-dot" style={{ background: ringColor(r.color) }} />
              <span className="font-semibold flex-1">{t('rings.ringN', { n: i + 1 })} · {label(r.metric)}</span>
              <button className="iconbtn !w-8 !h-8 !bg-surface-2" disabled={i === 0} onClick={() => move(i, -1)} aria-label={t('rings.outward')}><Icon name="chevronLeft" style={{ transform: 'rotate(90deg)' }} /></button>
              <button className="iconbtn !w-8 !h-8 !bg-surface-2" disabled={i === rings.length - 1} onClick={() => move(i, 1)} aria-label={t('rings.inward')}><Icon name="chevronDown" /></button>
              <button className="iconbtn !w-8 !h-8 !bg-surface-2 !text-[var(--red)]" disabled={rings.length <= 1} onClick={() => save(rings.filter((_, j) => j !== i))} aria-label={t('common.delete')}><Icon name="minus" /></button>
            </div>
            <div className="ring-metrics" role="radiogroup" aria-label={t('rings.goal')}>
              {RING_METRICS.map((m) => {
                const taken = m !== r.metric && rings.some((x) => x.metric === m)
                return (
                  <button key={m} role="radio" aria-checked={m === r.metric} disabled={taken} className={'chip' + (m === r.metric ? ' on' : '')} onClick={() => set(i, { metric: m })}>
                    {label(m)}
                  </button>
                )
              })}
            </div>
            <div className="ring-swatches" role="radiogroup" aria-label={t('rings.colour')}>
              {ALL_SWATCHES.map((c) => (
                <button key={c} role="radio" aria-checked={c === r.color} aria-label={t(`rings.colour.${c}` as MessageKey)} className={'swatch' + (c === r.color ? ' on' : '')} style={{ '--sw': ringColor(c) } as React.CSSProperties} onClick={() => set(i, { color: c })} />
              ))}
              {/* your own colour, like openGym's accent */}
              <label className={'swatch swatch-own' + (isHexColor(r.color) ? ' on' : '')} style={isHexColor(r.color) ? ({ '--sw': r.color } as React.CSSProperties) : undefined} title={t('rings.colour.own')}>
                <input type="color" aria-label={t('rings.colour.own')} value={isHexColor(r.color) ? r.color : '#ff3b30'} onChange={(e) => set(i, { color: e.target.value as RingColor })} />
              </label>
            </div>
          </div>
        </section>
      ))}
      {rings.length < MAX_RINGS && free.length > 0 && (
        <Section>
          <button className="lrow tap acc" onClick={() => save([...rings, { metric: free[0], color: freeColor }])}>
            <span className="lrow-i"><Icon name="plus" /></span>
            <span className="lrow-t">{t('rings.add')}</span>
          </button>
        </Section>
      )}
      <p className="small muted px-1 mb-6">{t('rings.hint', { n: MAX_RINGS })}</p>
    </>
  )
}

// ------------------------------------------------------------------- drinks --

function DrinksPage() {
  const { t, fmt, user } = useApp()
  const patch = usePatchMe()
  const targets = useApi<TargetsResp>('/api/v1/me/targets')
  const cur = targets.data?.base ?? targets.data?.current ?? null
  const [goal, setGoal] = useState<number | null>(null)
  const shownGoal = goal ?? cur?.water ?? null

  async function saveGoal() {
    if (!shownGoal) return
    try {
      await api('/api/v1/me/targets', { method: 'PUT', body: { effectiveFrom: localISO(), targets: { ...(cur ?? {}), water: shownGoal } } })
      invalidate('/api/v1/me/targets', '/api/v1/analytics/', '/api/v1/diary/')
      setGoal(null)
      toast(t('common.saved'))
    } catch (e) {
      toast(errorText(e, t), true)
    }
  }

  return (
    <>
      <Section title={t('drinks.goal')} footer={t('drinks.goalHint')}>
        <div className="lrow">
          <span className="lrow-i" style={{ '--tint': 'var(--rc-sky)' } as React.CSSProperties}><Icon name="glass" /></span>
          <span className="lrow-m"><span className="lrow-t">{t('drinks.perDay')}</span></span>
          <div style={{ width: 170 }}><Stepper value={shownGoal} onChange={setGoal} step={250} min={0} max={10000} unit="ml" ariaLabel={t('drinks.goal')} /></div>
        </div>
        {goal !== null && goal !== cur?.water && (
          <button className="lrow tap acc" onClick={saveGoal}><span className="lrow-i"><Icon name="check" /></span><span className="lrow-t">{t('common.save')} · {fmt.num((goal ?? 0) / 1000, 2)} l</span></button>
        )}
      </Section>

      {/* the water reminder and every other push moved to Settings, Notifications (2026-11-17) */}
      <Section title={t('drinks.reminders')}>
        <SettingsLink id="notifications" subtitle={t('notif.movedSub')} />
      </Section>

      <Section title={t('fast.title')}>
        <div className="lrow">
          <span className="lrow-i" style={{ '--tint': 'var(--purple)' } as React.CSSProperties}><Icon name="moon" /></span>
          <span className="lrow-m"><span className="lrow-t">{t('fast.setting')}</span><span className="lrow-s">{t('fast.settingHint')}</span></span>
          <Switch checked={!!user.settings.fasting?.enabled} onChange={(v) => patch({ settings: { fasting: { goalHours: 16, startedAt: null, past: [], ...user.settings.fasting, enabled: v } } })} label={t('fast.setting')} />
        </div>
        {user.settings.fasting?.enabled && (
          <div className="lrow !block">
            <p className="small muted">{t('fast.care')} <a className="text-acc-ink" href="https://findahelpline.com" target="_blank" rel="noreferrer noopener">{t('fast.careLink')}</a></p>
          </div>
        )}
        {user.settings.fasting?.enabled && (
          <div className="lrow !flex-wrap">
            <span className="lrow-m"><span className="lrow-t">{t('fast.goal')}</span></span>
            <div style={{ width: 230 }}>
              <Segmented value={String(user.settings.fasting.goalHours)} onChange={(v) => patch({ settings: { fasting: { ...user.settings.fasting!, goalHours: Number(v) } } })} options={['12', '14', '16', '18', '20'].map((h) => ({ value: h, label: <span className="text-[0.8125rem]">{h} h</span> }))} />
            </div>
          </div>
        )}
      </Section>
    </>
  )
}

// -------------------------------------------------------------------- meals --

function MealsPage() {
  const { t, user } = useApp()
  const patch = usePatchMe()
  const [slots, setSlots] = useState(user.settings.mealSlots)
  const dirty = JSON.stringify(slots) !== JSON.stringify(user.settings.mealSlots)
  return (
    <>
      <Section>
        <SettingsLink id="plan" value={user.settings.mealPlan?.length ? String(user.settings.mealPlan.length) : undefined} subtitle={t('mplan.sub')} />
      </Section>
      <Section footer={t('settings.mealsHint')}>
        {slots.map((s, i) => (
          <div key={s.id} className="lrow">
            <span className="lrow-i" style={{ '--tint': MEAL_TINT[mealIcon(s.id, s.name)] } as React.CSSProperties}><Icon name={mealIcon(s.id, s.name)} /></span>
            <input className="t-name" value={s.name} onChange={(e) => setSlots((x) => x.map((y, j) => (j === i ? { ...y, name: e.target.value } : y)))} aria-label={t('common.name')} />
            <button className="iconbtn !bg-transparent !text-[var(--red)]" disabled={slots.length <= 1} onClick={() => setSlots((x) => x.filter((_, j) => j !== i))} aria-label={t('common.delete')}><Icon name="minus" /></button>
          </div>
        ))}
        <button className="lrow tap acc" onClick={() => setSlots((x) => [...x, { id: `meal_${Date.now().toString(36)}`, name: t('settings.addMeal') }])} disabled={slots.length >= 10}>
          <span className="lrow-i"><Icon name="plus" /></span>
          <span className="lrow-t">{t('settings.addMeal')}</span>
        </button>
      </Section>
      <div className={'save-bar' + (dirty ? ' show' : '')}>
        <button className="btn primary" disabled={!dirty || slots.some((s) => !s.name.trim())} onClick={() => patch({ settings: { mealSlots: slots.map((s) => ({ ...s, name: s.name.trim() })) } }).then(() => toast(t('common.saved')))}>
          {t('common.save')}
        </button>
      </div>
    </>
  )
}

// ------------------------------------------------------------------ general --

/** Countries in the person's language, sorted by name (for the Open Food Facts country) */
function countryOptions(locale: string) {
  const names = new Intl.DisplayNames([locale], { type: 'region' })
  return countryCodes()
    .map((code) => ({ code, name: names.of(code) ?? code }))
    .sort((a, b) => a.name.localeCompare(b.name, locale))
}

function GeneralPage() {
  const { t, user } = useApp()
  const patch = usePatchMe()
  return (
    <>
      <Section title={t('settings.language')}>
        {LOCALES.map((l) => (
          <Row key={l.id} title={l.name} onClick={() => patch({ locale: l.id })}>
            {user.locale === l.id && <span className="text-acc-ink text-[1.125rem]"><Icon name="check" /></span>}
          </Row>
        ))}
      </Section>
      <section className="sect">
        <span className="sect-t">{t('allergen.title')}</span>
        <div className="sect-b">
          <div className="lrow !flex-wrap gap-y-2">
            <div className="chips !flex-wrap w-full">
              {ALLERGENS.map((a) => {
                const on = user.settings.allergens?.includes(a) ?? false
                return (
                  <button key={a} className={'chip' + (on ? ' on' : '')} aria-pressed={on} onClick={() => patch({ settings: { allergens: on ? (user.settings.allergens ?? []).filter((x) => x !== a) : [...(user.settings.allergens ?? []), a] } })}>
                    {t(`allergen.${a}` as MessageKey).replace(/^./, (c) => c.toUpperCase())}
                  </button>
                )
              })}
            </div>
          </div>
        </div>
        <div className="sect-f">{t('allergen.hint')}</div>
      </section>
      <Section title={t('offc.title')} footer={t('offc.hint')}>
        <div className="lrow">
          <span className="lrow-i" style={{ '--tint': 'var(--blue)' } as React.CSSProperties}><Icon name="mapPin" /></span>
          <span className="lrow-m"><span className="lrow-t">{t('offc.country')}</span></span>
          <select className="field on2 !w-auto max-w-[52%]" value={user.settings.offCountry ?? ''} onChange={(e) => patch({ settings: { offCountry: e.target.value || null } })} aria-label={t('offc.country')}>
            <option value="">{t('offc.everywhere')}</option>
            {countryOptions(user.locale).map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
          </select>
        </div>
      </Section>
      <Section title={t('settings.units')}>
        <div className="lrow">
          <span className="lrow-i" style={{ '--tint': 'var(--teal)' } as React.CSSProperties}><Icon name="scale" /></span>
          <span className="lrow-m"><span className="lrow-t">{t('settings.unitSystem')}</span></span>
          <span style={{ width: 176 }}><Segmented value={user.unitSystem} onChange={(v) => patch({ unitSystem: v })} options={[{ value: 'metric', label: t('settings.metric') }, { value: 'imperial', label: t('settings.imperial') }]} /></span>
        </div>
        <div className="lrow">
          <span className="lrow-i" style={{ '--tint': 'var(--orange)' } as React.CSSProperties}><Icon name="flame" /></span>
          <span className="lrow-m"><span className="lrow-t">{t('settings.energy')}</span></span>
          <span style={{ width: 120 }}><Segmented value={user.energyUnit} onChange={(v) => patch({ energyUnit: v })} options={[{ value: 'kcal', label: 'kcal' }, { value: 'kj', label: 'kJ' }]} /></span>
        </div>
      </Section>
      <Section footer={t('settings.dayStartHint')}>
        <SelectRow
          icon="moon"
          tint="var(--indigo)"
          title={t('settings.dayStart')}
          value={user.settings.dayStartHour ?? 0}
          options={[0, 1, 2, 3, 4, 5, 6].map((h) => ({ value: h, label: h === 0 ? t('settings.dayStartMidnight') : `${String(h).padStart(2, '0')}:00` }))}
          onChange={(h) => patch({ settings: { dayStartHour: h } }).then(() => invalidate('/api/v1/'))}
        />
      </Section>
    </>
  )
}

// ------------------------------------------------------------------- photos --

function PhotosPage() {
  const { t, user } = useApp()
  const patch = usePatchMe()
  const s = useApi<{ enabled: boolean; provider: string; model: string | null; thirdParty: boolean; available: boolean }>('/api/v1/ai/status')
  return (
    <>
      <section className="sect" id="ai">
        <div className="sect-b">
          <Row icon="sparkles" tint="var(--purple)" title={t('settings.aiProvider')} value={s.data ? (s.data.enabled ? `${s.data.model}` : t('settings.aiNone')) : '…'} />
          {s.data?.enabled && <Row icon={s.data.available ? 'checkCircle' : 'warning'} tint={s.data.available ? 'var(--green)' : 'var(--orange)'} title={s.data.available ? t('ai.reachable') : t('ai.unreachable')} />}
          <div className="lrow">
            <span className="lrow-i" style={{ '--tint': 'var(--blue)' } as React.CSSProperties}><Icon name="shield" /></span>
            <span className="lrow-m"><span className="lrow-t">{t('settings.aiConsent')}</span><span className="lrow-s">{t('settings.aiConsentHint')}</span></span>
            <Switch checked={user.settings.aiPhotoConsent} onChange={(v) => patch({ settings: { aiPhotoConsent: v } })} label={t('settings.aiConsent')} />
          </div>
          <SelectRow icon="clock" tint="var(--grey)" title={t('settings.retention')} value={user.settings.photoRetentionDays} onChange={(d) => patch({ settings: { photoRetentionDays: d } })} options={[0, 1, 7, 30].map((d) => ({ value: d, label: t(`settings.retention.${d}` as MessageKey) }))} />
        </div>
        <div className="sect-f">{s.data?.thirdParty ? t('photo.thirdParty', { provider: s.data.provider, model: s.data.model ?? '' }) : user.settings.photoRetentionDays ? t('photo.retention.days', { n: user.settings.photoRetentionDays }) : t('photo.retention.none')}</div>
      </section>
      {/* how far to trust a photo: measured, not promised (scripts/bench/accuracy.ts, bench/accuracy.json) */}
      {s.data?.enabled && (
        <p className="callout">
          {t('ai.accuracy', { n: ACCURACY_PLATES })}
          {s.data.provider !== 'anthropic' && s.data.provider !== 'claude-code' && <span className="muted">{t('ai.accuracyOther')}</span>}
        </p>
      )}
      {user.role === 'admin' && <AiSetup onSaved={() => invalidate('/api/v1/ai/status')} />}
    </>
  )
}

type AiCfg = { provider: 'none' | 'ollama' | 'openai-compatible' | 'anthropic' | 'mock'; ollamaBaseUrl: string; ollamaModel: string; baseUrl: string; model: string; anthropicModel: string; thirdParty: boolean; hasKey: boolean; keyHint: string | null; hasAnthropicKey: boolean; anthropicKeyHint: string | null; claudeCode: boolean; claudeCodeMine: boolean; claudeCodeAccounts?: { id: string; name: string; email: string; on: boolean }[]; claudeCodeUrl: string; hasClaudeCodeSecret: boolean; fromApp: boolean }
/** Claude models that read photos, best first. The admin can type any other model id. */
const CLAUDE_MODELS = [
  { id: 'claude-opus-5-5', label: 'Opus 5.5' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
]
const AI_PRESETS = [
  { id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { id: 'gemini', label: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-2.0-flash' },
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini' },
]

/** The admin points photo analysis at Ollama or an OpenAI-compatible service, then tests it. */
function AiSetup({ onSaved }: { onSaved: () => void }) {
  const { t } = useApp()
  const r = useApi<AiCfg>('/api/v1/admin/ai')
  if (!r.data) return <div className="sect-b skeleton" style={{ height: 160 }} />
  return (
    <>
      {IS_LOCAL && <p className="callout">{t('ai.localKey')}</p>}
      <AiSetupForm key={JSON.stringify(r.data)} cur={r.data} onSaved={() => { r.reload(); onSaved() }} t={t} />
      {/* not in the on-phone app: there is no server to run Claude Code on (said so above the form) */}
      {!IS_LOCAL && <ClaudeCodeSetup key={'cc' + JSON.stringify(r.data)} cur={r.data} onSaved={() => { r.reload(); onSaved() }} t={t} />}
    </>
  )
}

/**
 * Claude Code on this server, signed in with the admin's own Claude plan: for the admin's own
 * photos only. The save sends the other settings back unchanged.
 */
function ClaudeCodeSetup({ cur, onSaved, t }: { cur: AiCfg; onSaved: () => void; t: ReturnType<typeof useApp>['t'] }) {
  const [on, setOn] = useState(cur.claudeCode && cur.claudeCodeMine)
  const [url, setUrl] = useState(cur.claudeCodeUrl || 'http://host.docker.internal:8788')
  const [secret, setSecret] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; code?: string } | null>(null)
  const takenByOther = cur.claudeCode && !cur.claudeCodeMine
  const accounts = cur.claudeCodeAccounts ?? []
  const [also, setAlso] = useState(() => accounts.filter((a) => a.on).map((a) => a.id))
  /** `ids` is a tick in the account list: saved at once, without testing the bridge again */
  async function save(next: boolean, ids?: string[]) {
    setBusy(true)
    setResult(null)
    try {
      await api('/api/v1/admin/ai', {
        method: 'PUT',
        body: { provider: cur.provider === 'mock' ? 'none' : cur.provider, ollamaBaseUrl: cur.ollamaBaseUrl, ollamaModel: cur.ollamaModel, baseUrl: cur.baseUrl, model: cur.model, anthropicModel: cur.anthropicModel, thirdParty: cur.thirdParty, claudeCode: next, claudeCodeUrl: url.trim(), claudeCodeSecret: secret.trim(), ...(ids ? { claudeCodeUserIds: ids } : {}) },
      })
      setSecret('')
      if (next && !ids) setResult(await api<{ ok: boolean; code?: string }>('/api/v1/admin/ai/test?what=claude-code', { method: 'POST' }).catch(() => ({ ok: false })))
      toast(t('common.saved'))
      onSaved()
    } catch (e) {
      toast(errorText(e, t), true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="sect" id="claude-code">
      <span className="sect-t">{t('ai.cc.title')}</span>
      <div className="sect-b p-4">
        <div className="flex items-center justify-between gap-3 mb-3">
          <span className="text-[0.9375rem]">{t('ai.cc.switch')}<span className="block small muted">{t('ai.cc.switchHint')}</span></span>
          <Switch checked={on} onChange={(v) => { setOn(v); if (!v && cur.claudeCode) void save(false) }} label={t('ai.cc.switch')} disabled={busy} />
        </div>
        {takenByOther && <p className="callout">{t('ai.cc.other')}</p>}
        {on && (
          <>
            <label className="lbl" htmlFor="cc-url">{t('ai.cc.address')}</label>
            <input id="cc-url" className="field on2 mb-3" inputMode="url" autoCapitalize="off" value={url} onChange={(e) => setUrl(e.target.value)} />
            <label className="lbl" htmlFor="cc-secret">{t('ai.cc.secret')}</label>
            <input id="cc-secret" className="field on2 mb-1" type="password" autoComplete="off" autoCapitalize="off" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={cur.hasClaudeCodeSecret ? t('ai.cc.secretKept') : ''} />
            <p className="small muted mb-3">{t('ai.cc.how')}</p>
            {result && (
              <div className={'banner ' + (result.ok ? 'info' : 'bad')}>
                <Icon name={result.ok ? 'checkCircle' : 'warning'} />
                <span>{result.ok ? t('ai.cc.ok') : t(result.code === 'auth' ? 'ai.cc.badSecret' : 'ai.cc.notRunning')}</span>
              </div>
            )}
            <button className="btn primary" disabled={busy || !url.trim() || (!secret.trim() && !cur.hasClaudeCodeSecret)} onClick={() => void save(true)}>{busy ? t('common.loading') : t('ai.saveTest')}</button>
            {cur.claudeCode && cur.claudeCodeMine && (
              <div className="mt-4">
                <span className="lbl">{t('ai.cc.accounts')}</span>
                <p className="small muted mb-2">{t('ai.cc.accountsHint')}</p>
                {accounts.length === 0 && <p className="small muted">{t('ai.cc.noAccounts')}</p>}
                {accounts.map((a) => (
                  <div key={a.id} className="flex items-center justify-between gap-3 py-2">
                    <span className="text-[0.9375rem] min-w-0 truncate">{a.name}<span className="block small muted truncate">{a.email}</span></span>
                    <Switch
                      checked={also.includes(a.id)}
                      onChange={(v) => { const ids = v ? [...also, a.id] : also.filter((x) => x !== a.id); setAlso(ids); void save(true, ids) }}
                      label={t('ai.cc.accountUse', { name: a.name })}
                      disabled={busy}
                    />
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
      <div className="sect-f">{t('ai.cc.footer')}</div>
    </section>
  )
}

/** What a year of photos costs with this model, so a paid provider is no surprise. */
function CostHint({ model, t }: { model: string; t: ReturnType<typeof useApp>['t'] }) {
  const y = yearlyPhotoCost(model)
  const [yy, mm] = PRICES_AS_OF.split('-')
  return (
    <p className="callout mb-3">
      {y ? t(y.underOne ? 'ai.cost.underOne' : 'ai.cost.year', { usd: y.usd, n: PHOTOS_PER_DAY }) : t('ai.cost.unknown', { n: PHOTOS_PER_DAY })}{' '}
      <span className="muted">{t('ai.cost.note', { date: `${mm}/${yy}` })}</span>
    </p>
  )
}

function AiSetupForm({ cur, onSaved, t }: { cur: AiCfg; onSaved: () => void; t: ReturnType<typeof useApp>['t'] }) {
  const [provider, setProvider] = useState<'none' | 'ollama' | 'openai-compatible' | 'anthropic'>(cur.provider === 'mock' ? 'none' : cur.provider)
  const [anthropicModel, setAnthropicModel] = useState(cur.anthropicModel || CLAUDE_MODELS[0].id)
  const [anthropicApiKey, setAnthropicApiKey] = useState('')
  const [ollamaBaseUrl, setOllamaBaseUrl] = useState(cur.ollamaBaseUrl || 'http://ollama:11434')
  const [ollamaModel, setOllamaModel] = useState(cur.ollamaModel || 'gemma3:4b')
  // the address the model list was fetched for: updated when the field loses focus
  const [probe, setProbe] = useState(cur.ollamaBaseUrl || 'http://ollama:11434')
  // a POST (not a cacheable GET), so no other site can make the admin's browser probe addresses
  const [listed, setListed] = useState<{ probe: string; data: { ok: boolean; models: { name: string; size: number; vision: boolean | null }[] } } | null>(null)
  useEffect(() => {
    if (provider !== 'ollama' || !probe) return
    let live = true
    api<{ ok: boolean; models: { name: string; size: number; vision: boolean | null }[] }>('/api/v1/admin/ai/models', { body: { url: probe } })
      .then((data) => live && setListed({ probe, data }))
      .catch(() => live && setListed({ probe, data: { ok: false, models: [] } }))
    return () => {
      live = false
    }
  }, [provider, probe])
  const models = { loading: provider === 'ollama' && !!probe && listed?.probe !== probe, data: listed?.probe === probe ? listed.data : undefined }
  const seeing = (models.data?.models ?? []).filter((m) => m.vision !== false)
  const [baseUrl, setBaseUrl] = useState(cur.baseUrl)
  const [model, setModel] = useState(cur.model)
  const [apiKey, setApiKey] = useState('')
  const [remoteOllama, setRemoteOllama] = useState(cur.provider === 'ollama' && cur.thirdParty)
  const [busy, setBusy] = useState<string | null>(null)
  const [result, setResult] = useState<{ ok: boolean; message?: string; code?: string } | null>(null)
  const run = async (what: string, fn: () => Promise<void>) => {
    setBusy(what)
    try {
      await fn()
    } catch (e) {
      toast(errorText(e, t), true)
    } finally {
      setBusy(null)
    }
  }
  const save = () =>
    run('save', async () => {
      await api('/api/v1/admin/ai', { method: 'PUT', body: { provider, ollamaBaseUrl, ollamaModel, baseUrl, model, apiKey, anthropicApiKey, anthropicModel, thirdParty: provider === 'openai-compatible' || provider === 'anthropic' || (provider === 'ollama' && remoteOllama) } })
      setApiKey('')
      setAnthropicApiKey('')
      const test = await api<{ ok: boolean; message?: string; code?: string }>('/api/v1/admin/ai/test', { method: 'POST' }).catch(() => null)
      setResult(provider === 'none' ? null : test)
      toast(t('common.saved'))
      onSaved()
    })
  return (
    <section className="sect" id="setup">
      <span className="sect-t">{t('ai.setup')}</span>
      <div className="sect-b p-4">
        <div className="mb-3">
          <Segmented value={provider} onChange={setProvider} options={[{ value: 'none', label: t('ai.off') }, { value: 'ollama', label: 'Ollama' }, { value: 'anthropic', label: 'Claude' }, { value: 'openai-compatible', label: t('ai.online') }]} />
        </div>
        {provider === 'ollama' && (
          <>
            <p className="small muted mb-3">{t('ai.ollamaHint')}</p>
            <label className="lbl" htmlFor="ai-ourl">{t('ai.address')}</label>
            <input id="ai-ourl" className="field on2 mb-3" inputMode="url" autoCapitalize="off" value={ollamaBaseUrl} onChange={(e) => setOllamaBaseUrl(e.target.value)} onBlur={() => setProbe(ollamaBaseUrl.trim())} />
            <label className="lbl" htmlFor="ai-omodel">{t('ai.model')}</label>
            <input id="ai-omodel" className="field on2 mb-2" autoCapitalize="off" value={ollamaModel} onChange={(e) => setOllamaModel(e.target.value)} />
            <div className="mb-3 small">
              {models.loading && <span className="muted">{t('common.loading')}</span>}
              {models.data && !models.data.ok && <span className="text-[var(--orange-t)]">{t('ai.noOllama')}</span>}
              {models.data?.ok && seeing.length === 0 && <span className="muted">{t('ai.noVisionModel')}</span>}
              {seeing.length > 0 && (
                <div className="chips">
                  {seeing.map((m) => (
                    <button key={m.name} className={'chip' + (ollamaModel === m.name ? ' on' : '')} onClick={() => setOllamaModel(m.name)}>
                      {m.name} <span className="opacity-60">· {(m.size / 1e9).toFixed(1)} GB</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="flex items-center justify-between gap-3 mb-3">
              <span className="text-[0.9375rem]">{t('ai.remoteOllama')}<span className="block small muted">{t('ai.remoteOllamaHint')}</span></span>
              <Switch checked={remoteOllama} onChange={setRemoteOllama} label={t('ai.remoteOllama')} />
            </div>
          </>
        )}
        {provider === 'anthropic' && (
          <>
            <p className="small muted mb-3">{t('ai.claudeHint')}</p>
            <label className="lbl" htmlFor="ai-ckey">{t('ai.key')}</label>
            <input id="ai-ckey" className="field on2 mb-1" type="password" autoComplete="off" autoCapitalize="off" value={anthropicApiKey} onChange={(e) => setAnthropicApiKey(e.target.value)} placeholder={cur.hasAnthropicKey ? t('ai.keyKept', { hint: cur.anthropicKeyHint ?? '' }) : 'sk-ant-…'} />
            <p className="small muted mb-3">{t('ai.claudeKeyHint')} <a className="text-acc-ink" href="https://console.anthropic.com/settings/keys" target="_blank" rel="noreferrer">console.anthropic.com</a></p>
            <label className="lbl" htmlFor="ai-cmodel">{t('ai.model')}</label>
            <div className="chips mb-2">
              {CLAUDE_MODELS.map((m) => (
                <button key={m.id} className={'chip' + (anthropicModel === m.id ? ' on' : '')} onClick={() => setAnthropicModel(m.id)}>{m.label}</button>
              ))}
            </div>
            <input id="ai-cmodel" className="field on2 mb-1" autoCapitalize="off" value={anthropicModel} onChange={(e) => setAnthropicModel(e.target.value)} />
            <p className="small muted mb-3">{t('ai.claudeModelHint')}</p>
          </>
        )}
        {provider === 'openai-compatible' && (
          <>
            <div className="chips mb-3">
              {AI_PRESETS.map((p) => (
                <button key={p.id} className={'chip' + (baseUrl === p.baseUrl ? ' on' : '')} onClick={() => { setBaseUrl(p.baseUrl); setModel(p.model) }}>{p.label}</button>
              ))}
            </div>
            <label className="lbl" htmlFor="ai-url">{t('ai.address')}</label>
            <input id="ai-url" className="field on2 mb-3" inputMode="url" autoCapitalize="off" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://…/v1" />
            <label className="lbl" htmlFor="ai-model">{t('ai.model')}</label>
            <input id="ai-model" className="field on2 mb-3" autoCapitalize="off" value={model} onChange={(e) => setModel(e.target.value)} />
            <label className="lbl" htmlFor="ai-key">{t('ai.key')}</label>
            <input id="ai-key" className="field on2 mb-1" type="password" autoComplete="off" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={cur.hasKey ? t('ai.keyKept', { hint: cur.keyHint ?? '' }) : 'sk-…'} />
            <p className="small muted mb-3">{t('ai.onlineHint')}</p>
          </>
        )}
        {provider === 'ollama' && !remoteOllama && <p className="callout mb-3">{t('ai.cost.free')}</p>}
        {(provider === 'anthropic' || provider === 'openai-compatible') && <CostHint model={provider === 'anthropic' ? anthropicModel : model} t={t} />}
        {result && (
          <div className={'banner ' + (result.ok ? 'info' : 'bad')}>
            <Icon name={result.ok ? 'checkCircle' : 'warning'} />
            <span>{result.ok ? t('ai.testOk') : result.code ? t(`error.ai.${result.code}` as MessageKey) : (result.message ?? t('ai.testFailed'))}</span>
          </div>
        )}
        <button className="btn primary mb-2" disabled={busy !== null} onClick={save}>{busy === 'save' ? t('common.loading') : t('ai.saveTest')}</button>
        {cur.fromApp && (
          <button className="btn plain sm !w-full" disabled={busy !== null} onClick={() => run('reset', async () => { await api('/api/v1/admin/ai', { method: 'DELETE' }); onSaved() })}>{t('ai.reset')}</button>
        )}
      </div>
      <div className="sect-f">{t('ai.setupFooter')}</div>
    </section>
  )
}

// --------------------------------------------------------------------- data --

const EXPORTS: { path: string; title: MessageKey; tint: string }[] = [
  { path: '/api/v1/me/export', title: 'settings.export', tint: 'var(--blue)' },
  { path: '/api/v1/me/export?format=csv&kind=diary', title: 'settings.exportCsvDiary', tint: 'var(--green)' },
  { path: '/api/v1/me/export?format=csv&kind=weights', title: 'settings.exportCsvWeights', tint: 'var(--green)' },
  { path: '/api/v1/me/export?format=csv&kind=intakes', title: 'settings.exportCsvIntakes', tint: 'var(--green)' },
  { path: '/api/v1/me/export?format=csv&kind=measurements', title: 'settings.exportCsvMeasurements', tint: 'var(--green)' },
  { path: '/api/v1/me/export?format=csv&kind=notes', title: 'settings.exportCsvNotes', tint: 'var(--green)' },
]

/** What a personal token may read, as the server allows it (SELF_GRANTABLE_SCOPES). Daily totals is the default. */
type TokenScope = 'summary:read' | 'coach:read'
const TOKEN_SCOPES: { scope: TokenScope; title: MessageKey; sub: MessageKey }[] = [
  { scope: 'summary:read', title: 'settings.scopeSummary', sub: 'settings.scopeSummarySub' },
  { scope: 'coach:read', title: 'settings.scopeCoach', sub: 'settings.scopeCoachSub' },
]

function DataPage() {
  const { t, fmt } = useApp()
  const tokens = useApi<{ items: { id: string; name: string; hint: string; createdAt: string; lastUsedAt: string | null; scopes: string[] }[] }>('/api/v1/me/tokens')
  const [tokOpen, setTokOpen] = useState(false)
  const [tokName, setTokName] = useState('openGym')
  const [tokScopes, setTokScopes] = useState<TokenScope[]>(['summary:read'])
  const toggleScope = (s: TokenScope, on: boolean) => setTokScopes((cur) => TOKEN_SCOPES.map((x) => x.scope).filter((x) => (x === s ? on : cur.includes(x))))
  const scopeNames = (list: string[]) => TOKEN_SCOPES.filter((x) => list.includes(x.scope)).map((x) => t(x.title)).join(', ')
  const [newToken, setNewToken] = useState<string | null>(null)
  return (
    <>
      {IS_LOCAL && <PhoneBackup />}
      <OpenGymSection />
      <GarminSection />
      <Section>
        {EXPORTS.map((x) => (
          // in the on-phone app a link to /api would leave the app: the file is handed over instead
          <Row key={x.path} icon="download" tint={x.tint} title={t(x.title)} {...(IS_LOCAL ? { onClick: () => void saveFromApi(x.path, 'opennutrition-export').catch((e) => toast(errorText(e, t), true)) } : { href: x.path })} />
        ))}
        <Row icon="shield" tint="var(--teal)" title={t('settings.privacy')} chevron href="/privacy" />
      </Section>
      <CoachShare />
      <Section title={t('settings.tokens')} footer={t('settings.tokensHint')}>
        <LinkOpenGym />
        {tokens.data?.items.map((k) => (
          <div key={k.id} className="lrow">
            <span className="lrow-i" style={{ '--tint': 'var(--grey)' } as React.CSSProperties}><Icon name="key" /></span>
            <span className="lrow-m"><span className="lrow-t">{k.name}</span><span className="lrow-s">…{k.hint} · {fmt.date(k.createdAt.slice(0, 10))}{k.scopes?.length ? ` · ${scopeNames(k.scopes)}` : ''}</span></span>
            <button className="btn danger xs" onClick={async () => {
              if (!window.confirm(t('settings.revokeConfirm', { name: k.name }))) return
              try {
                await api(`/api/v1/me/tokens/${k.id}`, { method: 'DELETE' })
                invalidate('/api/v1/me/tokens')
              } catch (e) {
                toast(errorText(e, t), true)
              }
            }}>{t('settings.revoke')}</button>
          </div>
        ))}
        <button className="lrow tap acc" onClick={() => { setNewToken(null); setTokScopes(['summary:read']); setTokOpen(true) }}>
          <span className="lrow-i"><Icon name="plus" /></span>
          <span className="lrow-t">{t('settings.newToken')}</span>
        </button>
      </Section>
      <Sheet open={tokOpen} onClose={() => setTokOpen(false)} title={t('settings.newToken')}>
        {newToken ? (
          <>
            <div className="banner"><Icon name="warning" /><span>{t('settings.tokenOnce')}</span></div>
            <code className="block break-all rounded-[10px] bg-surface p-3 mb-3 text-[0.8125rem]">{newToken}</code>
            <button className="btn tinted" onClick={() => navigator.clipboard?.writeText(newToken).then(() => toast(t('common.copy')))}><Icon name="copy" /> {t('common.copy')}</button>
          </>
        ) : (
          <>
            <p className="small muted mb-3">{t('settings.tokensHint')}</p>
            <label className="lbl" htmlFor="tok-name">{t('settings.tokenName')}</label>
            <input id="tok-name" className="field on2 mb-3" value={tokName} onChange={(e) => setTokName(e.target.value)} />
            <span className="lbl">{t('settings.tokenScopes')}</span>
            <div className="mb-3">
              {TOKEN_SCOPES.map((x) => (
                <div key={x.scope} className="lrow">
                  <span className="lrow-m"><span className="lrow-t">{t(x.title)}</span><span className="lrow-s">{t(x.sub)}</span></span>
                  <Switch checked={tokScopes.includes(x.scope)} onChange={(v) => toggleScope(x.scope, v)} label={t(x.title)} />
                </div>
              ))}
            </div>
            <button className="btn primary" disabled={!tokName.trim() || !tokScopes.length} onClick={async () => {
              try {
                const r = await api<{ token: string }>('/api/v1/me/tokens', { body: { name: tokName.trim(), scopes: tokScopes } })
                setNewToken(r.token)
                invalidate('/api/v1/me/tokens')
              } catch (e) {
                toast(errorText(e, t), true)
              }
            }}>{t('settings.newToken')}</button>
          </>
        )}
      </Sheet>
    </>
  )
}

/**
 * "Sign in on another device" (#7): a one-time code the phone app (or any browser) types on its
 * sign-in screen instead of a password. Ten minutes, single use, shown big with a countdown.
 */
function DeviceCodeRow() {
  const { t } = useApp()
  const [open, setOpen] = useState(false)
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(0)
  const make = async () => {
    setBusy(true)
    try {
      setCode(await api<{ code: string; expiresAt: string }>('/api/v1/auth/device-code', { method: 'POST' }))
      setNow(Date.now())
    } catch (e) {
      toast(errorText(e, t), true)
    } finally {
      setBusy(false)
    }
  }
  const left = code ? Math.max(0, Date.parse(code.expiresAt) - now) : 0
  useEffect(() => {
    if (!open || !code || left <= 0) return
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [open, code, left])
  const origin = typeof window === 'undefined' ? '' : window.location.origin
  const mmss = `${Math.floor(left / 60_000)}:${String(Math.floor((left % 60_000) / 1000)).padStart(2, '0')}`
  return (
    <>
      <Row icon="phone" tint="var(--blue)" title={t('device.row')} subtitle={t('device.rowSub')} chevron onClick={() => { setOpen(true); if (!code || left <= 0) void make() }} />
      <Sheet open={open} onClose={() => setOpen(false)} title={t('device.row')}>
        <p className="small muted mb-4">{t('device.steps')}</p>
        <div className="pair-box">
          <span className="pair-l">{t('pair.address')}</span>
          <button className="pair-addr" onClick={() => navigator.clipboard?.writeText(origin).then(() => toast(t('common.copy')))}>
            {origin.replace(/^https?:\/\//, '')} <Icon name="copy" />
          </button>
          <span className="pair-l mt-3">{t('pair.code')}</span>
          {code && left > 0 ? (
            <>
              <span className="pair-code num" aria-live="polite" aria-label={code.code.replace(/-/g, '').split('').join(' ')}>{code.code}</span>
              <span className="small muted num">{t('pair.valid', { time: mmss })}</span>
            </>
          ) : (
            <span className="pair-code pair-code-off" aria-hidden="true">{busy ? '········' : '–'}</span>
          )}
        </div>
        {code && left <= 0 && !busy && (
          <>
            <p className="small muted mt-3">{t('pair.expired')}</p>
            <button className="btn tinted mt-2" onClick={() => void make()}>{t('pair.new')}</button>
          </>
        )}
      </Sheet>
    </>
  )
}

/**
 * "Link openGym": a short code openGym redeems for a summary:read token (POST
 * /api/v1/integration/pair/redeem), so nobody copies a token by hand. The sheet shows the address
 * and the code big, counts the ten minutes down and says "Linked" once openGym used it.
 */
function LinkOpenGym() {
  const { t } = useApp()
  // openGym's server links by calling this server; an app that runs on the phone alone has none to
  // call (the sheet showed https://localhost, and openGym said the address was invalid)
  if (IS_LOCAL) return <Row icon="dumbbell" title={t('pair.row')} subtitle={t('pair.localOnly')} />
  return <LinkOpenGymSheet />
}

function LinkOpenGymSheet() {
  const { t, user } = useApp()
  const [open, setOpen] = useState(false)
  const [code, setCode] = useState<{ code: string; expiresAt: string; origins?: string[] } | null>(null)
  const [linked, setLinked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(0)
  const make = async () => {
    setBusy(true)
    try {
      setLinked(false)
      setCode(await api<{ code: string; expiresAt: string; origins?: string[] }>('/api/v1/integration/pair', { method: 'POST' }))
      setNow(Date.now())
    } catch (e) {
      toast(errorText(e, t), true)
    } finally {
      setBusy(false)
    }
  }
  const left = code ? Math.max(0, Date.parse(code.expiresAt) - now) : 0
  const waiting = open && !!code && !linked && left > 0
  useEffect(() => {
    if (!waiting) return
    const tick = setInterval(() => setNow(Date.now()), 1000)
    // openGym redeems it from the other device: look every few seconds
    const poll = setInterval(async () => {
      const r = await api<{ state: string }>('/api/v1/integration/pair').catch(() => null)
      if (r?.state === 'used') {
        setLinked(true)
        invalidate('/api/v1/me/tokens')
      }
    }, 3000)
    return () => {
      clearInterval(tick)
      clearInterval(poll)
    }
  }, [waiting])
  const origin = typeof window === 'undefined' ? '' : window.location.origin
  const mmss = `${Math.floor(left / 60_000)}:${String(Math.floor((left % 60_000) / 1000)).padStart(2, '0')}`
  return (
    <>
      <Row icon="dumbbell" title={t('pair.row')} subtitle={t('pair.rowSub')} chevron onClick={() => { setOpen(true); if (!code || left <= 0 || linked) void make() }} />
      <Sheet open={open} onClose={() => setOpen(false)} title={t('pair.row')}>
        {linked ? (
          <div className="pair-done" role="status">
            <Icon name="checkCircle" />
            <p>{t('pair.done')}</p>
          </div>
        ) : (
          <>
            <p className="small muted mb-4">{t('pair.steps')}</p>
            <div className="pair-box">
              <span className="pair-l">{t('pair.address')}</span>
              <button className="pair-addr" onClick={() => navigator.clipboard?.writeText(origin).then(() => toast(t('common.copy')))}>
                {origin.replace(/^https?:\/\//, '')} <Icon name="copy" />
              </button>
              <span className="pair-l mt-3">{t('pair.code')}</span>
              {code && left > 0 ? (
                <>
                  <span className="pair-code num" aria-live="polite" aria-label={code.code.split('').join(' ')}>{code.code.slice(0, 4)}<span aria-hidden="true">&thinsp;</span>{code.code.slice(4)}</span>
                  <span className="small muted num">{t('pair.valid', { time: mmss })}</span>
                </>
              ) : (
                <span className="pair-code pair-code-off" aria-hidden="true">{busy ? '········' : '–'}</span>
              )}
            </div>
            {code && left <= 0 && !busy && (
              <>
                <p className="small muted mt-3">{t('pair.expired')}</p>
                <button className="btn tinted mt-2" onClick={() => void make()}>{t('pair.new')}</button>
              </>
            )}
            <p className="small muted mt-4">{t('pair.scope')}</p>
            {code?.origins && code.origins.length === 0 && (
              <div className="banner mt-3"><Icon name="warning" /><span>{user.role === 'admin' ? t('pair.noOriginsAdmin') : t('pair.noOrigins')}</span></div>
            )}
          </>
        )}
      </Sheet>
    </>
  )
}

// ------------------------------------------------------------------ openGym --

type OgStatus = { linked: false; suggestion: string | null } | { linked: true; baseUrl: string; remoteName: string | null; lastSyncAt: string | null; lastError: string | null; imported: number }

function OpenGymSection() {
  const { t, fmt } = useApp()
  const st = useApi<OgStatus>('/api/v1/integration/opengym')
  const [url, setUrl] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [found, setFound] = useState<boolean | null>(null)
  const data = st.data
  const shownUrl = url ?? (data && !data.linked ? (data.suggestion ?? '') : '')
  const run = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(what)
    try {
      await fn()
    } catch (e) {
      toast(errorText(e, t), true)
    } finally {
      setBusy(null)
    }
  }
  const refresh = () => invalidate('/api/v1/integration/opengym', '/api/v1/body-weights', '/api/v1/analytics/')
  return (
    <section className="sect" id="opengym">
      <span className="sect-t">openGym</span>
      <div className="sect-b">
        {!data ? (
          <div className="skeleton" style={{ height: 120 }} />
        ) : data.linked ? (
          <>
            <Row icon="scale" tint="var(--green)" title={t('og.linked', { name: data.remoteName ?? 'openGym' })} subtitle={new URL(data.baseUrl).host} />
            <Row
              icon="repeat"
              tint="var(--blue)"
              title={busy === 'sync' ? t('common.loading') : t('og.syncNow')}
              subtitle={data.lastError ? <span className="miss">{data.lastError}</span> : data.lastSyncAt ? t('og.lastSync', { when: `${fmt.date(data.lastSyncAt.slice(0, 10))} ${fmt.time(data.lastSyncAt)}`, n: data.imported }) : undefined}
              onClick={() => run('sync', async () => { const r = await api<{ changed: number }>('/api/v1/integration/opengym/sync', { method: 'POST' }); refresh(); toast(t('og.synced', { n: r.changed })) })}
            />
            <Row title={<span className="text-[var(--red-t)]">{t('og.disconnect')}</span>} onClick={() => window.confirm(t('og.disconnectConfirm')) && run('off', async () => { await api('/api/v1/integration/opengym?removeImported=1', { method: 'DELETE' }); refresh() })} />
          </>
        ) : (
          <div className="p-4">
            <p className="small muted mb-3">{t('og.intro')}</p>
            <label className="lbl" htmlFor="og-url">{t('og.server')}</label>
            <div className="flex gap-2 mb-1">
              <input id="og-url" className="field on2" inputMode="url" autoCapitalize="off" value={shownUrl} placeholder="https://gym.example.com" onChange={(e) => { setUrl(e.target.value); setFound(null) }} />
              <button className="btn tinted sm" disabled={busy !== null} onClick={() => run('find', async () => { const r = await api<{ found: string | null }>('/api/v1/integration/opengym/discover', { method: 'POST' }); setFound(!!r.found); if (r.found) setUrl(r.found) })}>
                <Icon name="magnifier" /> {busy === 'find' ? '…' : t('og.find')}
              </button>
            </div>
            {found !== null && <p className={'small mb-2 ' + (found ? 'text-acc-ink' : 'miss')}>{found ? t('og.found') : t('og.notFound')}</p>}
            <ol className="og-steps small muted my-3">
              <li>{t('og.step1')}</li>
              <li>{t('og.step2')}</li>
            </ol>
            <label className="lbl" htmlFor="og-code">{t('og.code')}</label>
            <input id="og-code" className="field on2 mb-3 num tracking-[0.2em] uppercase" autoCapitalize="characters" autoComplete="off" maxLength={12} value={code} placeholder="ABCD1234" onChange={(e) => setCode(e.target.value)} />
            <button className="btn primary" disabled={busy !== null || !shownUrl.trim() || code.replace(/\s/g, '').length < 6} onClick={() => run('link', async () => { const r = await api<{ changed: number }>('/api/v1/integration/opengym', { body: { baseUrl: shownUrl, code } }); setCode(''); refresh(); toast(t('og.synced', { n: r.changed })) })}>
              {busy === 'link' ? t('common.loading') : t('og.connect')}
            </button>
          </div>
        )}
      </div>
      <div className="sect-f">{t('og.footer')}</div>
    </section>
  )
}

/** A read-only link for a coach: their own token (revocable below), the view at /share#token. */
function CoachShare() {
  const { t } = useApp()
  const [link, setLink] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  async function create() {
    setBusy(true)
    try {
      const r = await api<{ token: string }>('/api/v1/me/tokens', { body: { name: t('share.tokenName'), scopes: ['coach:read'] } })
      setLink(`${window.location.origin}/share#${r.token}`)
      invalidate('/api/v1/me/tokens')
    } catch (e) {
      toast(errorText(e, t), true)
    } finally {
      setBusy(false)
    }
  }
  async function copy() {
    if (!link) return
    try {
      await navigator.clipboard.writeText(link)
      toast(t('share.copied'))
    } catch {
      toast(link)
    }
  }
  return (
    <Section title={t('share.settingsTitle')} footer={t('share.settingsHint')}>
      {link ? (
        <div className="lrow !flex-wrap gap-2">
          <input className="field on2 flex-1 min-w-0 num text-[0.8125rem]" readOnly value={link} aria-label={t('share.settingsTitle')} onFocus={(e) => e.target.select()} />
          <button className="btn tinted xs" onClick={() => void copy()}>{t('share.copy')}</button>
        </div>
      ) : (
        <Row icon="person" tint="var(--teal)" title={<span className="text-acc-ink">{t('share.create')}</span>} onClick={busy ? undefined : () => void create()} />
      )}
    </Section>
  )
}

// ------------------------------------------------------------------ account --

function AccountPage() {
  const { t, fmt, user } = useApp()
  const patch = usePatchMe()
  const router = useRouter()
  const sessions = useApi<{ sessions: { current: boolean; lastSeenAt: string; userAgent: string | null }[] }>('/api/v1/me/sessions')
  const [name, setName] = useState(user.displayName)
  const [pwOpen, setPwOpen] = useState(false)
  const [delOpen, setDelOpen] = useState(false)
  const [cur, setCur] = useState('')
  const [next, setNext] = useState('')
  const [delPw, setDelPw] = useState('')
  const keys = useApi<{ items: { id: string; name: string | null; createdAt: string; lastUsedAt: string | null }[]; hasPassword: boolean }>('/api/v1/me/passkeys')
  const hasPassword = keys.data?.hasPassword ?? true
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null)
  const canPasskey = useSyncExternalStore(() => () => {}, passkeysSupported, () => false)
  // a server without sign-in has no passkeys, devices or invites to manage
  const server = useApi<{ login: boolean }>('/api/v1/auth/config')
  const noLogin = server.data?.login === false
  const passkeyError = (e: unknown) => {
    if (!passkeyCancelled(e)) toast((e as { code?: string }).code === 'last_way_in' ? t('settings.passkeyLast') : errorText(e, t), true)
  }
  async function removeKey(id: string) {
    try {
      await api(`/api/v1/me/passkeys/${encodeURIComponent(id)}`, { method: 'DELETE' })
      invalidate('/api/v1/me/passkeys')
      setRenaming(null)
      toast(t('settings.passkeyRemoved'))
    } catch (e) {
      passkeyError(e)
    }
  }
  async function newPasskey() {
    try {
      await addPasskey(deviceLabel())
      invalidate('/api/v1/me/passkeys')
      toast(t('settings.passkeyAdded'))
    } catch (e) {
      passkeyError(e)
    }
  }
  async function deleteAccount() {
    try {
      // a passkey-only account proves it is really the owner with one more tap
      const proof = hasPassword ? { password: delPw } : { passkey: await passkeyAssertion() }
      await api('/api/v1/me', { method: 'DELETE', body: proof })
      router.replace('/register')
    } catch (e) {
      if (!passkeyCancelled(e)) toast(errorText(e, t), true)
    }
  }
  return (
    <>
      <Section title={t('auth.displayName')}>
        <div className="lrow">
          <input className="t-name" value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name.trim() !== user.displayName && patch({ displayName: name.trim() }).then(() => toast(t('common.saved')))} aria-label={t('auth.displayName')} />
        </div>
      </Section>
      {noLogin && <p className="callout">{t(IS_LOCAL ? 'local.account' : 'settings.noLogin')}</p>}
      {!noLogin && (
        <>
      <Section title={t('settings.passkeys')} footer={t('settings.passkeysHint')}>
        {keys.data?.items.map((k, i) => (
          <SwipeRow key={k.id} onDelete={() => removeKey(k.id)} deleteLabel={t('settings.passkeyRemove')}>
            <Row
              icon="key"
              title={k.name ?? `Passkey ${i + 1}`}
              subtitle={`${fmt.date(k.createdAt.slice(0, 10))} · ${k.lastUsedAt ? t('settings.passkeyLastUsed', { date: fmt.date(k.lastUsedAt.slice(0, 10)) }) : t('settings.passkeyNever')}`}
              onClick={() => setRenaming({ id: k.id, name: k.name ?? '' })}
            />
          </SwipeRow>
        ))}
        {canPasskey && <Row title={<span className="text-acc-ink">{t('settings.passkeyAdd')}</span>} onClick={newPasskey} />}
      </Section>
      {!IS_LOCAL && <Section footer={t('device.hint')}><DeviceCodeRow /></Section>}
        </>
      )}
      {!IS_LOCAL && (
      <Section footer={noLogin ? t('settings.noLoginPassword', { email: user.email }) : hasPassword ? user.email : `${user.email} · ${t('settings.noPassword')}`}>
        <Row icon="lock" tint="var(--grey)" title={hasPassword ? t('settings.password') : t('settings.setPassword')} chevron onClick={() => setPwOpen(true)} />
      </Section>
      )}
      {!noLogin && user.role === 'admin' && <Invites />}
      {!noLogin && (
        <>
      <Section title={t('settings.sessions')}>
        {sessions.data?.sessions.map((s, i) => (
          <Row key={i} icon="globe" tint="var(--blue)" title={deviceName(s.userAgent)} subtitle={`${fmt.date(s.lastSeenAt.slice(0, 10))}${s.current ? ` · ${t('settings.current')}` : ''}`} />
        ))}
        <Row title={<span className="text-acc-ink">{t('settings.signOutOthers')}</span>} onClick={async () => { await api('/api/v1/me/sessions', { method: 'DELETE' }); invalidate('/api/v1/me/sessions'); toast(t('common.saved')) }} />
      </Section>
      <Section footer={t('settings.deleteHint')}>
        <Row icon="trash" tint="var(--red)" title={t('settings.delete')} danger onClick={() => setDelOpen(true)} />
      </Section>

        </>
      )}

      <Sheet open={pwOpen} onClose={() => setPwOpen(false)} title={t('settings.password')}>
        {hasPassword && (
          <>
            <label className="lbl" htmlFor="pw-cur">{t('settings.currentPassword')}</label>
            <input id="pw-cur" type="password" className="field on2 mb-3" value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="current-password" />
          </>
        )}
        <label className="lbl" htmlFor="pw-new">{t('settings.newPassword')}</label>
        <input id="pw-new" type="password" className="field on2 mb-1" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
        <p className="small muted mb-3">{t('auth.passwordHint')}</p>
        <button className="btn primary" disabled={(hasPassword && !cur) || next.length < 10} onClick={async () => {
          try { await api('/api/v1/me/password', { body: { current: cur, next } }); invalidate('/api/v1/me/passkeys'); toast(t('common.saved')); setPwOpen(false); setCur(''); setNext('') } catch (e) { toast(errorText(e, t), true) }
        }}>{t('common.save')}</button>
      </Sheet>
      <Sheet open={delOpen} onClose={() => setDelOpen(false)} title={t('settings.delete')}>
        <p className="mb-3">{t('settings.deleteHint')}</p>
        {hasPassword ? (
          <>
            <label className="lbl" htmlFor="del-pw">{t('settings.deleteConfirm')}</label>
            <input id="del-pw" type="password" className="field on2 mb-3" value={delPw} onChange={(e) => setDelPw(e.target.value)} autoComplete="current-password" />
            <button className="btn danger" disabled={!delPw} onClick={deleteAccount}>{t('settings.delete')}</button>
          </>
        ) : (
          <button className="btn danger" onClick={deleteAccount}><Icon name="key" /> {t('settings.deleteWithPasskey')}</button>
        )}
      </Sheet>
      <Sheet open={!!renaming} onClose={() => setRenaming(null)} title={t('settings.passkeyRename')}>
        <label className="lbl" htmlFor="pk-name">{t('settings.passkeyName')}</label>
        <input id="pk-name" className="field on2 mb-3" maxLength={40} value={renaming?.name ?? ''} onChange={(e) => setRenaming((r) => (r ? { ...r, name: e.target.value } : r))} />
        <button className="btn primary" onClick={async () => {
          if (!renaming) return
          try { await api(`/api/v1/me/passkeys/${encodeURIComponent(renaming.id)}`, { method: 'PATCH', body: { name: renaming.name } }); invalidate('/api/v1/me/passkeys'); setRenaming(null); toast(t('common.saved')) } catch (e) { toast(errorText(e, t), true) }
        }}>{t('common.save')}</button>
        <button className="btn plain danger mt-2" onClick={() => renaming && removeKey(renaming.id)}>{t('settings.passkeyRemove')}</button>
      </Sheet>
    </>
  )
}

/** "Firefox on Android" from a user-agent string; good enough to tell devices apart. */
function deviceName(ua: string | null): string {
  if (!ua) return '?'
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : /node|undici/i.test(ua) ? 'API client' : 'Browser'
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : ''
  return os ? `${browser} · ${os}` : browser
}

export function SettingsLink({ id, value, subtitle }: { id: PageId; value?: React.ReactNode; subtitle?: string }) {
  const { t } = useApp()
  const p = PAGES[id]
  return (
    <Link className="lrow tap set-link" href={`/settings/${id}`}>
      <span className="lrow-i" style={{ '--tint': p.tint } as React.CSSProperties}><Icon name={p.icon} /></span>
      <span className="lrow-m">
        <span className="lrow-t">{t(p.title)}</span>
        {subtitle && <span className="lrow-s">{subtitle}</span>}
        {/* phones: the value moves under the title, so "Language & units" keeps one line (openGym P10) */}
        {value && !subtitle && <span className="lrow-s set-v-under">{value}</span>}
      </span>
      {value && <span className="lrow-v set-v-side">{value}</span>}
      <span className="lrow-c"><Icon name="chevronRight" /></span>
    </Link>
  )
}
