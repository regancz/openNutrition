'use client'
// The setup survey after registration: a handful of questions (goal, body, activity, meals,
// supplements) that set targets, meals and the supplement stack in one go. Every step can be
// skipped, the computed targets can be edited before saving, and the survey can be run again
// from Settings (then only the target questions, when opened from the targets page).
import { markSetupDone } from '@/lib/client/tour'
import { useRouter, useSearchParams } from 'next/navigation'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ActivityRings } from '@/components/ActivityRings'
import { DEFAULT_RINGS, MAX_RINGS, ringColor, userRings } from '@/lib/client/rings'
import { useApp } from '@/components/AppProvider'
import Icon from '@/components/Icon'
import { Mark } from '@/components/Logo'
import { NumberInput, Segmented, Switch, toast, errorText } from '@/components/ui'
import { LOCALES } from '@/i18n'
import { api, invalidate, useApi } from '@/lib/client/api'
import { addDays, goBack, localISO } from '@/lib/client/format'
import type { Supplement, User } from '@/lib/client/types'
import { PACE_PCT_PER_WEEK, paceKgPerWeek, suggestTargets, type Everyday, type Goal, type Pace, type Sex } from '@/lib/targets'
import type { MessageKey } from '@/i18n'
import type { TrainingView } from '@/modules/integration/training'
import { trainingOf } from '@/lib/client/training'

type Step = 'intro' | 'goal' | 'pace' | 'body' | 'activity' | 'result' | 'meals' | 'supps' | 'done'
const FULL: Step[] = ['intro', 'goal', 'pace', 'body', 'activity', 'result', 'meals', 'supps', 'done']
const TARGETS_ONLY: Step[] = ['goal', 'pace', 'body', 'activity', 'result']

const MEAL_OPTIONS = ['breakfast', 'lunch', 'pre_workout', 'post_workout', 'dinner', 'snacks'] as const
// most useful first, from a lifter's review (Discord, Dec 2026): fish oil is not just "omega-3", it brings
// EPA and DHA straight from fish, and B6 was missing
const SUPPS = [
  { id: 'creatine', q: 'creatine', category: 'creatine', icon: 'bolt' },
  { id: 'fishoil', q: 'fish oil', category: 'omega3', icon: 'drop' },
  { id: 'vitd', q: 'vitamin d', category: 'vitamin', icon: 'star' },
  { id: 'magnesium', q: 'magnesium', category: 'mineral', icon: 'leaf' },
  { id: 'zinc', q: 'zinc', category: 'mineral', icon: 'shield' },
  { id: 'casein', q: 'casein', category: 'protein', icon: 'moon' },
  { id: 'omega3', q: 'omega-3', category: 'omega3', icon: 'drop' },
  { id: 'b6', q: 'vitamin b6', category: 'vitamin', icon: 'sparkles' },
  { id: 'multi', q: 'multivitamin', category: 'multivitamin', icon: 'pill' },
  { id: 'vitc', q: 'vitamin c', category: 'vitamin', icon: 'sparkles' },
  { id: 'electrolytes', q: 'electrolyte', category: 'electrolyte', icon: 'drop' },
  { id: 'preworkout', q: 'pre-workout', category: 'preworkout', icon: 'flame' },
  { id: 'whey', q: 'whey', category: 'protein', icon: 'drop' },
] as const
type SuppId = (typeof SUPPS)[number]['id']
const TIMES = { morning: '08:00', noon: '12:00', evening: '19:00' } as const
type When = keyof typeof TIMES | 'none'

export default function WelcomePage() {
  const { t, fmt, user, setUser } = useApp()
  const router = useRouter()
  const params = useSearchParams()
  const fromSettings = params.get('from') === 'settings'
  const steps = params.get('step') === 'goal' ? TARGETS_ONLY : FULL
  const imperial = user.unitSystem === 'imperial'
  const p = user.settings.profile
  // the rings and dots wear the colours picked in Settings, Rings (#45), not the defaults
  const ownRings = userRings(user).filter((r) => r.metric !== 'supplements')
  const myRings = ownRings.length ? ownRings : DEFAULT_RINGS
  const dotColor = (k: string) => {
    const r = myRings.find((x) => x.metric === k)
    if (r) return ringColor(r.color)
    return ({ energy: ringColor('pearl'), protein: ringColor('coral'), carbohydrate: ringColor('sky'), fat: 'var(--fat)', fibre: 'var(--grey)', water: 'var(--rc-sky)' } as Record<string, string>)[k]
  }

  const [step, setStep] = useState<Step>(steps[0])
  const [dir, setDir] = useState<1 | -1>(1)
  const [goal, setGoal] = useState<Goal | null>(p?.goal ?? null)
  const [pace, setPace] = useState<Pace>(p?.pace ?? 'normal')
  // no default: the energy estimate depends on it, so it is picked, not assumed
  const [sex, setSex] = useState<Sex | null>(p?.sex ?? null)
  // "Other" may say which formula fits their body better; untouched it is the average
  const [calcAs, setCalcAs] = useState<'avg' | 'male' | 'female'>(p?.calcAs ?? 'avg')
  const [birthYear, setBirthYear] = useState<number | null>(p?.birthYear ?? null)
  const [height, setHeight] = useState<number | null>(p?.heightCm ? (imperial ? Math.round(p.heightCm / 2.54) : p.heightCm) : null)
  const [weightIn, setWeight] = useState<number | null | undefined>(undefined)
  // a measured resting energy (kcal) replaces the formula; shown in the user's energy unit
  const [resting, setResting] = useState<number | null>(p?.restingKcal ?? null)
  const restingOk = resting === null || (resting >= 600 && resting <= 5000)
  const [everyday, setEveryday] = useState<Everyday | null>(p?.everyday ?? null)
  const [trainingIn, setTrainingDays] = useState<number | null>(p?.trainingDays ?? null)
  // with a training account linked: the latest weigh-in and the training days of the last four weeks
  const today0 = localISO()
  const since = addDays(today0, -28)
  const trainingState = useApi<TrainingView>(`/api/v1/integration/training?from=${since}&to=${today0}`)
  const lastW = useApi<{ items: { weightKg: number }[] }>(`/api/v1/body-weights?from=${addDays(today0, -60)}&to=${today0}`)
  // a request that failed is no training data (the on-phone build has no training route): the answer stays 3
  const view = trainingOf(trainingState)
  const viewDays = view.linked && view.workouts.length ? Math.min(7, Math.round(new Set(view.workouts.map((w) => w.d)).size / 4)) : null
  const lastKg = lastW.data?.items.at(-1)?.weightKg ?? null
  const weight = weightIn !== undefined ? weightIn : (lastKg ? Math.round((imperial ? lastKg * 2.2046226218 : lastKg) * 10) / 10 : null)
  const trainingDays = trainingIn ?? viewDays ?? 3
  const [edits, setEdits] = useState<Record<string, number | null>>({})
  const [editing, setEditing] = useState(false)
  const [meals, setMeals] = useState<string[]>(() => {
    const ids = user.settings.mealSlots.map((s) => s.id).filter((id) => (MEAL_OPTIONS as readonly string[]).includes(id))
    return ids.length ? ids : ['breakfast', 'lunch', 'dinner', 'snacks']
  })
  const [supps, setSupps] = useState<Partial<Record<SuppId, { when: When; productId: string | null }>>>({})
  const [busy, setBusy] = useState(false)

  const weightKg = weight === null ? null : imperial ? weight / 2.2046226218 : weight
  const heightCm = height === null ? null : imperial ? height * 2.54 : height
  const year = new Date().getFullYear()
  const bodyOk = restingOk && !!sex && !!birthYear && birthYear > year - 100 && birthYear < year - 12 && !!heightCm && heightCm > 100 && heightCm < 250 && !!weightKg && weightKg > 30 && weightKg < 300
  const suggestion = goal && bodyOk && everyday ? suggestTargets({ goal, pace, sex: sex!, calcAs: sex === 'other' && calcAs !== 'avg' ? calcAs : undefined, birthYear: birthYear!, heightCm: heightCm!, weightKg: weightKg!, everyday, trainingDays, restingKcal: resting ?? undefined }, year) : null
  const final = suggestion ? { energy: suggestion.energy, protein: suggestion.protein, carbohydrate: suggestion.carbohydrate, fat: suggestion.fat, fibre: suggestion.fibre, water: suggestion.water, ...edits } : null

  const visible = steps.filter((s) => s !== 'pace' || goal === 'lose' || goal === 'gain')
  const idx = visible.indexOf(step)
  const go = (to: Step, d: 1 | -1) => {
    setDir(d)
    setStep(to)
    window.scrollTo({ top: 0 })
  }
  const next = () => idx < visible.length - 1 && go(visible[idx + 1], 1)
  const back = () => (idx > 0 ? go(visible[idx - 1], -1) : fromSettings ? goBack(router, '/settings') : undefined)

  async function patchMe(body: Record<string, unknown>) {
    const r = await api<{ user: User }>('/api/v1/me', { method: 'PATCH', body })
    setUser(r.user)
  }
  // the numbers already typed are converted, not cleared, when the units change
  function switchUnits(to: 'metric' | 'imperial') {
    if (to === user.unitSystem) return
    const toImp = to === 'imperial'
    if (height !== null) setHeight(Math.round(toImp ? height / 2.54 : height * 2.54))
    if (weightIn != null) setWeight(Math.round((toImp ? weightIn * 2.2046226218 : weightIn / 2.2046226218) * 10) / 10)
    setUser({ ...user, unitSystem: to })
    patchMe({ unitSystem: to }).catch((e) => toast(errorText(e, t), true))
  }
  // first run in the US (or Liberia, Myanmar): the body step starts in feet and pounds, one tap to change
  const guessed = useRef(false)
  useEffect(() => {
    if (step !== 'body' || guessed.current || fromSettings || user.settings.onboarded || user.unitSystem !== 'metric') return
    guessed.current = true
    if (height === null && weightIn === undefined && /-(US|LR|MM)\b/i.test(navigator.language)) patchMe({ unitSystem: 'imperial' }).catch(() => {})
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step])
  async function skip() {
    if (fromSettings) return goBack(router, '/settings')
    try {
      await patchMe({ settings: { onboarded: true } })
      router.replace('/')
    } catch (e) {
      toast(errorText(e, t), true)
    }
  }
  async function saveTargets() {
    if (!final || !goal || !everyday || !birthYear || !heightCm) return
    const targets = Object.fromEntries(Object.entries(final).filter(([, v]) => v !== null && v !== undefined)) as Record<string, number>
    await api('/api/v1/me/targets', { method: 'PUT', body: { effectiveFrom: localISO(), targets } })
    // a weight taken over from openGym stays openGym's; only one typed here is saved
    if (weightKg && weightIn != null) await api('/api/v1/body-weights', { body: { date: localISO(), weightKg: Math.round(weightKg * 10) / 10 } }).catch((e) => toast(errorText(e, t), true))
    return { goal, pace: goal === 'lose' || goal === 'gain' ? pace : undefined, sex, ...(sex === 'other' && calcAs !== 'avg' ? { calcAs } : {}), birthYear, heightCm: Math.round(heightCm), everyday, trainingDays, ...(resting ? { restingKcal: Math.round(resting) } : {}) }
  }
  async function finishTargetsOnly() {
    setBusy(true)
    try {
      const profile = await saveTargets()
      if (profile) await patchMe({ settings: { profile } })
      invalidate('/api/v1/me/targets', '/api/v1/analytics/', '/api/v1/body-weights')
      toast(t('common.saved'))
      router.replace('/settings/targets')
    } catch (e) {
      toast(errorText(e, t), true)
    } finally {
      setBusy(false)
    }
  }
  async function finish() {
    setBusy(true)
    try {
      const profile = suggestion ? await saveTargets() : undefined
      const existing = new Map(user.settings.mealSlots.map((s) => [s.id, s.name]))
      const custom = user.settings.mealSlots.filter((s) => !(MEAL_OPTIONS as readonly string[]).includes(s.id))
      const mealSlots = [...MEAL_OPTIONS.filter((m) => meals.includes(m)).map((id) => ({ id, name: existing.get(id) ?? t(`welcome.meal.${id}` as MessageKey) })), ...custom].slice(0, 10)
      for (const [id, v] of Object.entries(supps) as [SuppId, { when: When; productId: string | null }][]) {
        const def = SUPPS.find((s) => s.id === id)!
        let supplementId = v.productId
        if (!supplementId) {
          // no product picked: a plain entry by name, with nothing assumed about its contents
          const r = await api<{ supplement: { id: string } }>('/api/v1/supplements', {
            body: { name: t(`welcome.supp.${id}` as MessageKey), category: def.category, form: 'other', servingQuantity: 1, servingUnit: t('welcome.serving'), ingredients: [] },
          })
          supplementId = r.supplement.id
        }
        const schedule = v.when === 'none' ? null : { times: [TIMES[v.when]], days: [], servings: 1 }
        await api('/api/v1/stack', { body: { supplementId, schedule } }).catch((e) => {
          if ((e as { status?: number }).status !== 409) throw e
        })
      }
      // taking supplements: a fourth ring shows the doses taken each day
      const rings = Object.keys(supps).length && !user.settings.rings?.some((r) => r.metric === 'supplements') ? [...userRings(user).slice(0, MAX_RINGS - 1), { metric: 'supplements' as const, color: 'violet' as const }] : undefined
      await patchMe({ settings: { onboarded: true, mealSlots, ...(profile ? { profile } : {}), ...(rings ? { rings } : {}) } })
      invalidate('/api/v1/')
      go('done', 1)
    } catch (e) {
      toast(errorText(e, t), true)
    } finally {
      setBusy(false)
    }
  }

  const canNext: Record<Step, boolean> = {
    intro: true,
    goal: !!goal,
    pace: true,
    body: bodyOk,
    activity: !!everyday,
    result: !!final,
    meals: meals.length > 0,
    supps: true,
    done: true,
  }
  const progress = step === 'done' ? 1 : idx / Math.max(1, visible.length - 2)

  return (
    <div className="wz">
      <div className="wz-top">
        <button className="iconbtn !bg-transparent" onClick={back} disabled={idx === 0 && !fromSettings} aria-label={t('common.back')} style={{ visibility: step === 'done' || (idx === 0 && !fromSettings) ? 'hidden' : undefined }}>
          <Icon name="chevronLeft" />
        </button>
        <div className="wz-prog" role="progressbar" aria-valuenow={Math.round(progress * 100)} aria-valuemin={0} aria-valuemax={100} aria-label={t('welcome.progress')}>
          <i style={{ width: `${Math.max(4, progress * 100)}%` }} />
        </div>
        <button className="btn plain sm !px-1" onClick={skip} style={{ visibility: step === 'done' ? 'hidden' : undefined }}>
          {fromSettings ? t('common.cancel') : t('welcome.skip')}
        </button>
      </div>

      <div key={step} className={'wz-step ' + (dir === 1 ? 'fwd' : 'bwd')}>
        {step === 'intro' && (
          <div className="wz-intro">
            <div className="wz-hero">
              <ActivityRings draw size={168} rings={myRings.map((r, i) => ({ value: [1, 0.8, 0.62, 0.45][i] ?? 0.5, goal: 1, color: ringColor(r.color) }))} />
              <span className="wz-hero-logo"><Mark size={52} rounded={false} /></span>
            </div>
            <h1 className="wz-h">{t('welcome.hello', { name: user.displayName.split(' ')[0] })}</h1>
            <p className="wz-p">{t('welcome.intro')}</p>
            {/* six languages do not fit a segmented control: chips that wrap */}
            <div className="mt-6 mx-auto chips !flex-wrap justify-center" style={{ maxWidth: 340 }} role="radiogroup" aria-label={t('settings.language')}>
              {LOCALES.map((l) => (
                <button key={l.id} role="radio" aria-checked={user.locale === l.id} className={'chip' + (user.locale === l.id ? ' on' : '')} onClick={() => patchMe({ locale: l.id }).catch(() => {})}>
                  {l.name}
                </button>
              ))}
            </div>
          </div>
        )}

        {step === 'goal' && (
          <Q title={t('welcome.goal.q')} sub={t('welcome.goal.sub')}>
            {(['lose', 'maintain', 'gain', 'recomp'] as const).map((g, i) => (
              <Choice
                key={g}
                i={i}
                icon={{ lose: 'flame', maintain: 'target', gain: 'bolt', recomp: 'repeat' }[g]}
                tint={{ lose: 'var(--orange)', maintain: 'var(--blue)', gain: 'var(--green)', recomp: 'var(--purple)' }[g]}
                title={t(`welcome.goal.${g}` as MessageKey)}
                sub={t(`welcome.goal.${g}.sub` as MessageKey)}
                on={goal === g}
                onClick={() => setGoal(g)}
              />
            ))}
          </Q>
        )}

        {step === 'pace' && goal && (goal === 'lose' || goal === 'gain') && (
          <Q title={t(goal === 'lose' ? 'welcome.pace.qLose' : 'welcome.pace.qGain')} sub={t('welcome.pace.sub')}>
            {(['easy', 'normal', 'fast'] as const).map((pc, i) => (
              <Choice
                key={pc}
                i={i}
                icon={{ easy: 'leaf', normal: 'chartLine', fast: 'bolt' }[pc]}
                tint={{ easy: 'var(--teal)', normal: 'var(--blue)', fast: 'var(--orange)' }[pc]}
                title={t(`welcome.pace.${pc}` as MessageKey)}
                sub={weightKg ? t('welcome.pace.perWeekPctKg', { pct: fmt.num(PACE_PCT_PER_WEEK[goal][pc], 2), v: fmt.weight(Math.abs(paceKgPerWeek(goal, pc, weightKg))) }) : t('welcome.pace.perWeekPct', { pct: fmt.num(PACE_PCT_PER_WEEK[goal][pc], 2) })}
                on={pace === pc}
                onClick={() => setPace(pc)}
              />
            ))}
          </Q>
        )}

        {step === 'body' && (
          <Q title={t('welcome.body.q')} sub={t('welcome.body.sub')}>
            <div className="wz-card stagger" style={{ '--i': 0 } as React.CSSProperties}>
              <Segmented label={t('welcome.sex')} value={sex as Sex} onChange={setSex} options={(['male', 'female', 'other'] as const).map((s) => ({ value: s, label: t(`welcome.sex.${s}` as MessageKey) }))} />
              <p className="small muted mt-2">{t('welcome.sexHint')}</p>
              {sex === 'other' && (
                <div className="mt-3">
                  <Segmented label={t('welcome.calcAs')} value={calcAs} onChange={setCalcAs} options={[{ value: 'avg', label: t('welcome.calcAs.avg') }, { value: 'male', label: t('welcome.calcAs.male') }, { value: 'female', label: t('welcome.calcAs.female') }]} />
                  <p className="small muted mt-2">{t('welcome.calcAsHint')}</p>
                </div>
              )}
            </div>
            {/* units right where the numbers are typed (feedback 12-08): nobody should convert by hand */}
            <div className="stagger" style={{ '--i': 1 } as React.CSSProperties}>
              <Segmented label={t('settings.unitSystem')} value={user.unitSystem} onChange={switchUnits} options={[{ value: 'metric', label: 'cm · kg' }, { value: 'imperial', label: 'ft · lb' }]} />
            </div>
            <div className={'wz-nums stagger' + (imperial ? ' imp' : '')} style={{ '--i': 1 } as React.CSSProperties}>
              <BigNum label={t('welcome.birthYear')} value={birthYear} onChange={setBirthYear} placeholder={String(year - 28)} />
              {imperial ? <FeetInches label={t('welcome.height')} value={height} onChange={setHeight} /> : <BigNum label={t('welcome.height')} unit="cm" value={height} onChange={setHeight} placeholder="178" />}
              <BigNum label={t('welcome.weight')} unit={fmt.weightUnit} value={weight} onChange={setWeight} placeholder={imperial ? '170' : '78'} />
            </div>
            <details className="fold stagger" style={{ '--i': 2 } as React.CSSProperties} open={resting !== null}>
              <summary>{t('welcome.resting')}</summary>
              <div className="wz-nums mt-2">
                <BigNum
                  label={t('welcome.resting')}
                  unit={fmt.energyUnit}
                  value={resting === null ? null : user.energyUnit === 'kj' ? Math.round(resting * 4.184) : resting}
                  onChange={(v) => setResting(v === null ? null : user.energyUnit === 'kj' ? v / 4.184 : v)}
                  placeholder={user.energyUnit === 'kj' ? '7100' : '1700'}
                />
              </div>
              <p className={'small mt-2 ' + (restingOk ? 'muted' : 'miss')}>{t('welcome.restingHint')}</p>
            </details>
          </Q>
        )}

        {step === 'activity' && (
          <Q title={t('welcome.activity.q')} sub={t('welcome.activity.sub')}>
            {(['sitting', 'mixed', 'active'] as const).map((a, i) => (
              <Choice
                key={a}
                i={i}
                icon={{ sitting: 'person', mixed: 'clock', active: 'flame' }[a]}
                tint={{ sitting: 'var(--grey)', mixed: 'var(--teal)', active: 'var(--orange)' }[a]}
                title={t(`welcome.everyday.${a}` as MessageKey)}
                sub={t(`welcome.everyday.${a}.sub` as MessageKey)}
                on={everyday === a}
                onClick={() => setEveryday(a)}
              />
            ))}
            <div className="wz-card stagger" style={{ '--i': 3 } as React.CSSProperties}>
              <div className="font-semibold mb-1">{t('welcome.training.q')}</div>
              <div className="small muted mb-3">{t('welcome.training.sub', { n: trainingDays })}{trainingIn === null && viewDays !== null ? ` · ${t('welcome.fromOpenGym')}` : ''}</div>
              <div className="wz-days" role="radiogroup" aria-label={t('welcome.training.q')}>
                {[0, 1, 2, 3, 4, 5, 6, 7].map((n) => (
                  <button key={n} role="radio" aria-checked={trainingDays === n} className={trainingDays === n ? 'on' : ''} onClick={() => setTrainingDays(n)}>
                    {n}
                  </button>
                ))}
              </div>
            </div>
          </Q>
        )}

        {step === 'result' && suggestion && final && (
          <div>
            <h1 className="wz-h">{t('welcome.result.title')}</h1>
            <p className="wz-p">{t('welcome.result.sub')}</p>
            <div className="wz-result">
              <ActivityRings draw size={150} rings={myRings.map((r) => ({ value: 1, goal: 1, color: ringColor(r.color) }))} />
              <div className="wz-energy">
                <span className="num"><CountUp value={final.energy ?? 0} format={(v) => fmt.energyNum(v)} /></span>
                <small>{fmt.energyUnit} {t('welcome.perDay')}</small>
              </div>
            </div>
            <div className="sect-b mb-3">
              {(['energy', 'protein', 'carbohydrate', 'fat', 'fibre', 'water'] as const).map((k, i) => (
                <div key={k} className="lrow stagger" style={{ '--i': i } as React.CSSProperties}>
                  <span className="t-dot" style={{ background: dotColor(k) }} />
                  <span className="lrow-m"><span className="lrow-t">{t(`nutrient.${k}` as MessageKey)}</span></span>
                  {editing ? (
                    <NumberInput
                      className="t-in num"
                      value={k === 'energy' && user.energyUnit === 'kj' && final[k] ? Math.round(final[k]! * 4.184) : k === 'water' && final[k] ? fmt.fromMl(final[k]!) : (final[k] ?? null)}
                      onChange={(v) => setEdits((s) => ({ ...s, [k]: k === 'energy' && user.energyUnit === 'kj' && v !== null ? v / 4.184 : k === 'water' && v !== null ? Math.round(fmt.toMl(v)) : v }))}
                      ariaLabel={t(`nutrient.${k}` as MessageKey)}
                    />
                  ) : (
                    <span className="lrow-v !text-[var(--label)] num">
                      {final[k] === null || final[k] === undefined ? '–' : <CountUp value={k === 'water' ? fmt.fromMl(final[k]!) : final[k]!} format={k === 'energy' ? fmt.energyNum : (v) => fmt.num(v, 0)} />}
                    </span>
                  )}
                  <span className="t-u">{k === 'energy' ? fmt.energyUnit : k === 'water' ? fmt.volumeUnit : 'g'}</span>
                </div>
              ))}
            </div>
            <div className="text-center">
              <button className="btn plain sm" onClick={() => setEditing((e) => !e)}>
                <Icon name={editing ? 'check' : 'pencil'} /> {editing ? t('common.done') : t('welcome.result.adjust')}
              </button>
            </div>
            <p className="small muted mt-3 text-center">
              {t('welcome.result.how', { bmr: fmt.energy(suggestion.bmr), tdee: fmt.energy(suggestion.tdee) })}
              {suggestion.adjustment !== 0 && ` ${t('welcome.result.adj', { v: `${suggestion.adjustment > 0 ? '+' : '−'}${fmt.energy(Math.abs(suggestion.adjustment))}` })}`}
              {suggestion.floored && ` ${t('welcome.result.floored')}`}
            </p>
            <p className="small dim mt-2 text-center">{t('welcome.result.disclaimer')}</p>
          </div>
        )}

        {step === 'meals' && (
          <Q title={t('welcome.meals.q')} sub={t('welcome.meals.sub')}>
            <div className="sect-b stagger" style={{ '--i': 0 } as React.CSSProperties}>
              {MEAL_OPTIONS.map((m) => (
                <div key={m} className="lrow">
                  <span className="lrow-i" style={{ '--tint': m.includes('workout') ? 'var(--green)' : 'var(--orange)' } as React.CSSProperties}>
                    <Icon name={m.includes('workout') ? 'bolt' : m === 'snacks' ? 'leaf' : 'utensils'} />
                  </span>
                  <span className="lrow-m"><span className="lrow-t">{t(`welcome.meal.${m}` as MessageKey)}</span></span>
                  <Switch checked={meals.includes(m)} onChange={(on) => setMeals((x) => (on ? [...x, m] : x.filter((y) => y !== m)))} label={t(`welcome.meal.${m}` as MessageKey)} />
                </div>
              ))}
            </div>
          </Q>
        )}

        {step === 'supps' && (
          <Q title={t('welcome.supps.q')} sub={t('welcome.supps.sub')}>
            <div className="wz-chips stagger" style={{ '--i': 0 } as React.CSSProperties}>
              {SUPPS.map((s) => {
                const on = !!supps[s.id]
                return (
                  <button
                    key={s.id}
                    className={'wz-chip' + (on ? ' on' : '')}
                    aria-pressed={on}
                    onClick={() =>
                      setSupps((x) => {
                        const n = { ...x }
                        if (n[s.id]) delete n[s.id]
                        else n[s.id] = { when: s.id === 'casein' || s.id === 'magnesium' ? 'evening' : 'morning', productId: null }
                        return n
                      })
                    }
                  >
                    <Icon name={on ? 'check' : s.icon} /> {t(`welcome.supp.${s.id}` as MessageKey)}
                  </button>
                )
              })}
            </div>
            {Object.keys(supps).length > 0 && (
              <>
                <div className="sec-t !mt-5"><span>{t('welcome.supps.when')}</span></div>
                <div className="sect-b">
                  {(Object.keys(supps) as SuppId[]).map((id) => (
                    <SuppRow
                      key={id}
                      id={id}
                      value={supps[id]!}
                      onChange={(v) => setSupps((x) => ({ ...x, [id]: v }))}
                    />
                  ))}
                </div>
                <p className="small muted mt-2 px-1">{t('welcome.supps.hint')}</p>
              </>
            )}
          </Q>
        )}

        {step === 'done' && (
          <div className="wz-done">
            <div className="wz-check">
              <svg viewBox="0 0 52 52" aria-hidden="true">
                <circle cx="26" cy="26" r="24" />
                <path d="m15 27 7.5 7.5L38 19" />
              </svg>
            </div>
            <h1 className="wz-h">{t('welcome.done.title')}</h1>
            <p className="wz-p">{t('welcome.done.sub')}</p>
            <ul className="wz-sum">
              {final && <li className="stagger" style={{ '--i': 0 } as React.CSSProperties}><Icon name="target" /> {t('welcome.done.targets', { kcal: fmt.energy(final.energy ?? 0), p: fmt.num(final.protein ?? 0, 0) })}</li>}
              <li className="stagger" style={{ '--i': 1 } as React.CSSProperties}><Icon name="utensils" /> {t('welcome.done.meals', { n: meals.length })}</li>
              {Object.keys(supps).length > 0 && <li className="stagger" style={{ '--i': 2 } as React.CSSProperties}><Icon name="pill" /> {t('welcome.done.supps', { n: Object.keys(supps).length })}</li>}
            </ul>
          </div>
        )}
      </div>

      <div className="wz-foot">
        {step === 'done' ? (
          <>
            {/* a first setup done: Today offers the app tour once (lib/client/tour.ts) */}
            <button className="btn primary" onClick={() => { if (!fromSettings) markSetupDone(); router.replace('/') }}>{t('welcome.start')}</button>
            <button className="btn plain mt-1" onClick={() => router.replace('/settings/import')}>{t('welcome.import')}</button>
          </>
        ) : step === 'supps' ? (
          <button className="btn primary" onClick={finish} disabled={busy}>{busy ? t('common.loading') : t('welcome.finish')}</button>
        ) : step === 'result' && steps === TARGETS_ONLY ? (
          <button className="btn primary" onClick={finishTargetsOnly} disabled={busy || !final}>{t('welcome.apply')}</button>
        ) : (
          <>
            <button className="btn primary" onClick={next} disabled={!canNext[step]}>
              {step === 'intro' ? t('welcome.go') : t('welcome.next')}
            </button>
            {(step === 'body' || step === 'activity') && steps === FULL && (
              <div className="text-center mt-1">
                <button className="btn plain sm" onClick={() => go('meals', 1)}>
                  {t('welcome.noTargets')}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function Q({ title, sub, children }: { title: string; sub?: string; children: ReactNode }) {
  return (
    <div>
      <h1 className="wz-h">{title}</h1>
      {sub && <p className="wz-p">{sub}</p>}
      <div className="wz-body">{children}</div>
    </div>
  )
}

function Choice({ i, icon, tint, title, sub, on, onClick }: { i: number; icon: string; tint: string; title: string; sub: string; on: boolean; onClick: () => void }) {
  return (
    <button className={'wz-choice stagger' + (on ? ' on' : '')} style={{ '--i': i, '--tint': tint } as React.CSSProperties} onClick={onClick} aria-pressed={on}>
      <span className="wz-ci"><Icon name={icon} /></span>
      <span className="lrow-m">
        <span className="font-semibold text-[1.0625rem]">{title}</span>
        <span className="small muted">{sub}</span>
      </span>
      <span className="wz-radio" aria-hidden="true">{on && <Icon name="check" />}</span>
    </button>
  )
}

function BigNum({ label, unit, value, onChange, placeholder }: { label: string; unit?: string; value: number | null; onChange: (v: number | null) => void; placeholder: string }) {
  return (
    <label className="wz-num">
      <span className="small muted">{label}</span>
      <span className="flex items-baseline gap-1">
        <NumberInput className="wz-num-in num" value={value} onChange={onChange} placeholder={placeholder} ariaLabel={label} />
        {unit && <span className="muted">{unit}</span>}
      </span>
    </label>
  )
}

/** Height in feet and inches, kept as total inches. */
function FeetInches({ label, value, onChange }: { label: string; value: number | null; onChange: (v: number | null) => void }) {
  const ft = value === null ? null : Math.floor(value / 12)
  const inch = value === null ? null : value % 12
  const set = (f: number | null, i: number | null) => onChange(f === null && i === null ? null : (f ?? 0) * 12 + (i ?? 0))
  return (
    <div className="wz-num wz-ftin" role="group" aria-label={label}>
      <span className="small muted">{label}</span>
      <span className="flex items-baseline gap-1">
        <NumberInput className="wz-num-in num" value={ft} onChange={(f) => set(f, inch)} placeholder="5" ariaLabel={`${label} (ft)`} />
        <span className="muted">ft</span>
        <NumberInput className="wz-num-in num" value={inch} onChange={(i) => set(ft, i === null ? null : Math.min(11, i))} placeholder="10" ariaLabel={`${label} (in)`} />
        <span className="muted">in</span>
      </span>
    </div>
  )
}

/** Numbers that count up to their value, written straight into the DOM (no re-render per frame). */
function CountUp({ value, format }: { value: number; format: (v: number) => string }) {
  const ref = useRef<HTMLSpanElement>(null)
  const last = useRef(0)
  useEffect(() => {
    const from = last.current
    last.current = value
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      if (ref.current) ref.current.textContent = format(value)
      return
    }
    const t0 = performance.now()
    let raf = 0
    const tick = (now: number) => {
      const k = Math.min(1, (now - t0) / 900)
      const e = 1 - Math.pow(1 - k, 3)
      if (ref.current) ref.current.textContent = format(from + (value - from) * e)
      if (k < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [value, format])
  return <span ref={ref}>{format(0)}</span>
}

function SuppRow({ id, value, onChange }: { id: SuppId; value: { when: When; productId: string | null }; onChange: (v: { when: When; productId: string | null }) => void }) {
  const { t } = useApp()
  const def = SUPPS.find((s) => s.id === id)!
  const r = useApi<{ items: Supplement[] }>(`/api/v1/supplements?q=${encodeURIComponent(def.q)}&pageSize=6`)
  const items = r.data?.items ?? []
  return (
    <div className="lrow !items-start !flex-col !gap-2">
      <div className="flex items-center gap-3 w-full">
        <span className="lrow-i" style={{ '--tint': 'var(--green)' } as React.CSSProperties}><Icon name={def.icon} /></span>
        <span className="lrow-m">
          <span className="lrow-t">{t(`welcome.supp.${id}` as MessageKey)}</span>
          {items.length > 0 && (
            <select className="sel-plain !text-start !max-w-full small" value={value.productId ?? ''} onChange={(e) => onChange({ ...value, productId: e.target.value || null })} aria-label={t('welcome.supps.product')}>
              <option value="">{t('welcome.supps.generic')}</option>
              {items.map((s) => (
                <option key={s.id} value={s.id}>{[s.brand, s.name].filter(Boolean).join(' · ')}</option>
              ))}
            </select>
          )}
        </span>
      </div>
      <div className="wz-when" role="radiogroup" aria-label={t('welcome.supps.when')}>
        {(['morning', 'noon', 'evening', 'none'] as const).map((w) => (
          <button key={w} role="radio" aria-checked={value.when === w} className={value.when === w ? 'on' : ''} onClick={() => onChange({ ...value, when: w })}>
            {t(`welcome.when.${w}` as MessageKey)}
          </button>
        ))}
      </div>
    </div>
  )
}
