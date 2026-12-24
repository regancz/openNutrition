// The linked Garmin account, and the run that keeps the database in step with it. `connect` takes
// the ticket the user brings back from Garmin's own sign-in page, turns it into a session, seals it
// (session.ts) and stores it on the link; `sync` reads Garmin's days, activities and weigh-ins
// through the client (client.ts) and writes what the parsers (parse.ts) made of them. Everything a
// sync writes is display data, except the weigh-ins: those follow Garmin in body_weights, where a
// weight the person entered by hand always wins. Unlinking an account stops a run under way and
// waits for it, so nothing Garmin sent can be written after the rows are gone. A session, a token or
// a ticket is never logged, never in an error and never in the status this module answers with.
import { and, eq, gte, inArray, lte, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Db } from '@/db'
import { bodyWeights, garminActivities, garminDays, garminLinks } from '@/db/schema'
import { HttpError } from '@/server/http'
import { createGarminClient, type GarminClient } from './client'
import { parseActivities, parseDailySummary, parseExerciseSets, parseHrv, parseSleep, parseStress, parseTrainingStatus, parseWeightRange, type GarminActivityRow, type GarminWeightDay } from './parse'
import { garminSecret, openSession, sealSession, type GarminSession } from './session'
import { exchangeTicket, extractTicket, refreshSession, signInUrl, type GarminRegion } from './tokens'

export const connectSchema = z.object({
  region: z.enum(['intl', 'cn']).default('intl'),
  ticket: z.string().trim().min(4).max(4096),
})

export interface GarminStatus {
  linked: boolean
  region: GarminRegion
  signInUrl: string
  remoteName: string | null
  lastSyncAt: string | null
  lastError: string | null
  imported: number
  needsReauth: boolean
  backfilling: boolean
  tokenExpiresAt: string | null
}

/** How old a sync may be before a page asks for another one. */
const STALE_MS = 3 * 60 * 60 * 1000
/** After a failed try, how long a page leaves the next one alone. */
const RETRY_MS = 15 * 60 * 1000
/** A token this close to its expiry is renewed before it is used, rather than refused mid-run. */
const REFRESH_WITHIN_MS = 15 * 60 * 1000
const DAY_MS = 86_400_000
/** A sync re-reads the days since the last one and three days more: Garmin fills a day in late. */
const OVERLAP_DAYS = 3
/** The first sync of an account: the whole history this server keeps, per kind of data. */
const BACKFILL_WELLNESS_DAYS = 90
const BACKFILL_HISTORY_DAYS = 400
const ACTIVITY_PAGE = 100
/** How many pages of activities one sync reads: enough for a daily athlete, and never without an end. */
const ACTIVITY_PAGES = 10

const inFlight = new Map<string, Promise<{ changed: number; removed: number }>>()
const lastAttempt = new Map<string, number>()
/** Accounts whose link is being removed right now: a run that sees this stops before its next step. */
const cancelled = new Set<string>()
/** Accounts whose ticket is being exchanged right now: nothing else may talk to Garmin for them. */
const connecting = new Set<string>()

const CANCELLED = 'garmin_sync_cancelled'
/** A run that was stopped on purpose: it writes nothing more, prunes nothing, and is not a failure to record. */
const stopError = () => new HttpError(409, CANCELLED, 'This sync was stopped because the account was unlinked')
/** What a connect is told while its account is being unlinked: the code a stopped sync uses, in its own words. */
const unlinkingError = () => new HttpError(409, CANCELLED, 'This account is being unlinked')
/** What anything is told while a sync or a connect already holds the account. */
const busyError = () => new HttpError(409, 'garmin_sync_running', 'A Garmin sync or connect is already running for this account')

interface ConnectDeps {
  client?: GarminClient
  fetchImpl?: typeof fetch
  now?: Date
  /**
   * `false` keeps the first import from starting behind the answer. A test that hands in its own
   * client never starts one, whatever it says here: that run would have no fake to answer it.
   */
  startSync?: boolean
}

/** Seal a fresh session for this account and put it on the link, before it is used again. */
async function storeSession(db: Db, secret: Buffer, userId: string, session: GarminSession, expiresAt: Date): Promise<void> {
  await db.update(garminLinks).set({ sessionCipher: sealSession(secret, session, userId), tokenExpiresAt: expiresAt }).where(eq(garminLinks.userId, userId))
}

const iso = (at: Date) => at.toISOString().slice(0, 10)

/** `days` days on from `date` (a negative number goes back), counted in UTC as the days are stored. */
const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)

/** Every day from `from` to `to`, both included; nothing at all when `from` is past `to`. */
function daysBetween(from: string, to: string): string[] {
  const days: string[] = []
  for (let date = from; date <= to; date = shift(date, 1)) days.push(date)
  return days
}

/** `date` kept inside `[from, to]`: a clock that ran ahead, or a last sync from long ago, must not widen a window. */
const clamp = (date: string, from: string, to: string) => (date < from ? from : date > to ? to : date)

/** Garmin's profile: `displayName` is what its daily summary path asks for, `fullName` is the name to show. */
function readProfile(raw: unknown): { displayName: string; remoteName: string | null } {
  const profile = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
  if (typeof profile.displayName !== 'string' || !profile.displayName) throw new HttpError(502, 'garmin_profile_unreadable', 'Garmin sent a profile this server could not read')
  return { displayName: profile.displayName, remoteName: typeof profile.fullName === 'string' && profile.fullName ? profile.fullName : null }
}

/**
 * A path that answers 404 or 400 has nothing for what was asked: a day without data, a day that has
 * not come yet (the window reaches a day past UTC today), an activity deleted a moment ago. Garmin
 * answers 404 for the first two and 400 for the last, so both are read as no data rather than as a
 * failure that ends the run.
 */
function hasNoData(e: unknown): boolean {
  if (!(e instanceof HttpError) || e.code !== 'garmin_unreachable') return false
  const status = (e.details as { status?: unknown } | null)?.status
  return status === 404 || status === 400
}

/** One call, read by its parser; what Garmin has nothing for answers null, and the run goes on. */
async function askOrNothing<T>(ask: () => Promise<unknown>, parse: (raw: unknown) => T): Promise<T | null> {
  try {
    return parse(await ask())
  } catch (e) {
    if (hasNoData(e)) return null
    throw e
  }
}

interface Wellness {
  summary: ReturnType<typeof parseDailySummary> | null
  sleep: ReturnType<typeof parseSleep>
  hrv: ReturnType<typeof parseHrv>
  stress: ReturnType<typeof parseStress>['stress']
  bodyBattery: ReturnType<typeof parseStress>['bodyBattery']
  training: ReturnType<typeof parseTrainingStatus>
}

/** What Garmin's five per-day paths say about one day. The daily summary is the one that needs the profile's name. */
async function readDay(client: GarminClient, displayName: string | null, date: string, checkCancelled: () => void): Promise<Wellness> {
  checkCancelled()
  const summary = displayName ? await askOrNothing(() => client.dailySummary(displayName, date), parseDailySummary) : null
  checkCancelled()
  const sleep = await askOrNothing(() => client.sleep(date), parseSleep)
  checkCancelled()
  const hrv = await askOrNothing(() => client.hrv(date), parseHrv)
  checkCancelled()
  const { stress, bodyBattery } = (await askOrNothing(() => client.stress(date), parseStress)) ?? { stress: null, bodyBattery: null }
  checkCancelled()
  const training = await askOrNothing(() => client.trainingStatus(date), parseTrainingStatus)
  return { summary, sleep, hrv, stress, bodyBattery, training }
}

/**
 * The working sets of a strength activity. Garmin having none is not a failure: an activity deleted
 * since the list was read answers 404, and a 204 or an empty body is no sets either. Both leave the
 * activity without sets, and the run goes on.
 */
async function readSets(client: GarminClient, activityId: string, checkCancelled: () => void): Promise<ReturnType<typeof parseExerciseSets> | null> {
  checkCancelled()
  let raw: unknown
  try {
    raw = await client.exerciseSets(activityId)
  } catch (e) {
    if (hasNoData(e)) return null
    throw e
  }
  return raw === null ? null : parseExerciseSets(raw)
}

/** The columns of a garmin_days row: a parser's null is a NULL, and nothing at all is not a row. */
function dayValues(weighIn: GarminWeightDay | undefined, wellness: Wellness | null) {
  return {
    weightKg: weighIn?.weightKg ?? null,
    bodyFat: weighIn?.bodyFat ?? null,
    muscleMassKg: weighIn?.muscleMassKg ?? null,
    boneMassKg: weighIn?.boneMassKg ?? null,
    bodyWater: weighIn?.bodyWater ?? null,
    visceralFat: weighIn?.visceralFat ?? null,
    rhr: wellness?.summary?.rhr ?? null,
    steps: wellness?.summary?.steps ?? null,
    distanceM: wellness?.summary?.distanceM ?? null,
    activeKcal: wellness?.summary?.activeKcal ?? null,
    bmrKcal: wellness?.summary?.bmrKcal ?? null,
    intensityMinutes: wellness?.summary?.intensityMinutes ?? null,
    vo2Max: wellness?.training?.vo2Max ?? null,
    sleep: wellness?.sleep ?? null,
    hrv: wellness?.hrv ?? null,
    bodyBattery: wellness?.bodyBattery ?? null,
    stress: wellness?.stress ?? null,
    training: wellness?.training ?? null,
  }
}

const nothingToStore = (values: object) => Object.values(values).every((value) => value === null)

const WELLNESS_COLUMNS = ['rhr', 'steps', 'distanceM', 'activeKcal', 'bmrKcal', 'intensityMinutes', 'vo2Max', 'sleep', 'hrv', 'bodyBattery', 'stress', 'training'] as const

const weightValues = (weighIn: GarminWeightDay) => ({
  weightKg: weighIn.weightKg,
  bodyFat: weighIn.bodyFat,
  muscleMassKg: weighIn.muscleMassKg,
  boneMassKg: weighIn.boneMassKg,
  bodyWater: weighIn.bodyWater,
  visceralFat: weighIn.visceralFat,
})

/** True when a stored day carries something the per-day paths gave, not only a weigh-in. */
const hasWellness = (day: typeof garminDays.$inferSelect) => WELLNESS_COLUMNS.some((column) => day[column] !== null)

/** How many days of Garmin data an account holds: the number the status shows as imported. */
async function dayCount(db: Db, userId: string): Promise<number> {
  const [{ days }] = await db.select({ days: sql<number>`count(*)::int` }).from(garminDays).where(eq(garminDays.userId, userId))
  return days
}

/**
 * What a failed run leaves on the link: an error to show, and, when Garmin refused the session, the
 * flag that sends the person through sign-in again. Answers whether the session was refused.
 */
async function recordFailure(db: Db, userId: string, e: unknown): Promise<boolean> {
  const refused = e instanceof HttpError && e.code === 'garmin_session_rejected'
  // an HttpError says which step refused, and never what it was given; anything else says only that it failed
  await db
    .update(garminLinks)
    .set({ lastError: e instanceof HttpError ? e.message : 'Sync failed', ...(refused ? { needsReauth: true } : {}) })
    .where(eq(garminLinks.userId, userId))
  return refused
}

export async function status(db: Db, userId: string): Promise<GarminStatus> {
  const [link] = await db.select().from(garminLinks).where(eq(garminLinks.userId, userId))
  if (!link)
    return { linked: false, region: 'intl', signInUrl: signInUrl('intl'), remoteName: null, lastSyncAt: null, lastError: null, imported: 0, needsReauth: false, backfilling: false, tokenExpiresAt: null }
  return {
    linked: true,
    region: link.region,
    signInUrl: signInUrl(link.region),
    remoteName: link.remoteName,
    lastSyncAt: link.lastSyncAt?.toISOString() ?? null,
    lastError: link.lastError,
    imported: link.imported,
    needsReauth: link.needsReauth,
    backfilling: link.backfilledAt === null,
    tokenExpiresAt: link.tokenExpiresAt?.toISOString() ?? null,
  }
}

/**
 * Link an account from the ticket the user pasted. One request stream per account: this refuses while
 * a sync or another connect holds the account, or while it is being unlinked, and holds the account
 * itself until its last request is made, so that a run started in the middle of it is refused. Once
 * the hold is released the first import starts in the background: Settings says it is running from
 * the moment the link exists, so something has to be running, and the answer does not wait for it.
 */
export async function connect(db: Db, userId: string, input: z.infer<typeof connectSchema>, deps: ConnectDeps = {}): Promise<GarminStatus & { changed: number }> {
  const { region } = input
  // decided before anything is sent anywhere: this server speaks to Garmin's international service only
  if (region === 'cn') throw new HttpError(400, 'garmin_region_unsupported', 'Garmin China accounts cannot be connected')
  // one request stream per account: a run under way holds the link row, and an account that is being
  // unlinked must not come back
  if (cancelled.has(userId)) throw unlinkingError()
  if (inFlight.has(userId) || connecting.has(userId)) throw busyError()
  // held from here to the last request, so that a run started in the middle of this one is refused
  // rather than overlapping its requests and its link row
  connecting.add(userId)
  let linked = false
  try {
    const answer = await runConnect(db, userId, region, input.ticket, deps)
    linked = true
    return answer
  } finally {
    connecting.delete(userId)
    // the account is free again, so the run is not refused as busy; a failure of it is already on the
    // link, and the answer above was made without waiting for any of it
    if (linked && deps.client === undefined && deps.startSync !== false) void sync(db, userId).catch(() => {})
  }
}

/**
 * The connect itself: the ticket for a session, the session sealed and stored, and one day pulled as
 * a live check. The session is stored before any data is pulled: a ticket works once, so a hiccup
 * while reading data must not cost the person another sign-in. Today's daily summary is the first
 * day of the history; the history itself is imported by the run `connect` starts once this one is over.
 */
async function runConnect(db: Db, userId: string, region: GarminRegion, pasted: string, deps: ConnectDeps): Promise<GarminStatus & { changed: number }> {
  const ticket = extractTicket(pasted)
  const secret = await garminSecret(db)
  let current = await exchangeTicket({ region, ticket, fetchImpl: deps.fetchImpl })
  // a refresh token rotates: a session Garmin hands out mid-connect is stored the moment it arrives,
  // or the row would keep a refresh token that is already dead
  const keep = async (fresh: { session: GarminSession; expiresAt: Date }) => {
    current = fresh
    await storeSession(db, secret, userId, fresh.session, fresh.expiresAt)
  }
  const refresh = () => refreshSession({ region, session: current.session, fetchImpl: deps.fetchImpl })
  const onSession = (session: GarminSession, expiresAt: Date) => keep({ session, expiresAt })
  const client = deps.client ?? createGarminClient({ region, session: current.session, refresh, onSession, fetchImpl: deps.fetchImpl })
  const { displayName, remoteName } = readProfile(await client.profile())

  // the same Garmin account signing in again (a new session, not a new person): what was imported
  // stays imported, and the last sync stays where it was, so the run that follows reads the last
  // days instead of the whole history again, and a gap since that sync is read rather than skipped
  const [previous] = await db
    .select({ displayName: garminLinks.displayName, lastSyncAt: garminLinks.lastSyncAt, backfilledAt: garminLinks.backfilledAt, imported: garminLinks.imported })
    .from(garminLinks)
    .where(eq(garminLinks.userId, userId))
  const same = previous && previous.displayName === displayName ? previous : null

  const values = {
    region,
    sessionCipher: sealSession(secret, current.session, userId),
    tokenExpiresAt: current.expiresAt,
    displayName,
    remoteName,
    lastSyncAt: same?.lastSyncAt ?? null,
    lastError: null,
    imported: same?.imported ?? 0,
    needsReauth: false,
    backfilledAt: same?.backfilledAt ?? null,
  }
  await db.insert(garminLinks).values({ userId, ...values }).onConflictDoUpdate({ target: garminLinks.userId, set: values })
  lastAttempt.delete(userId)

  const today = iso(deps.now ?? new Date())
  let changed = 0
  try {
    const summary = await askOrNothing(() => client.dailySummary(displayName, today), parseDailySummary)
    // only the summary columns: reconnecting over a day a sync already stored must not clear its
    // sleep, HRV, stress, training or weight
    const day = {
      rhr: summary?.rhr ?? null,
      steps: summary?.steps ?? null,
      distanceM: summary?.distanceM ?? null,
      activeKcal: summary?.activeKcal ?? null,
      bmrKcal: summary?.bmrKcal ?? null,
      intensityMinutes: summary?.intensityMinutes ?? null,
    }
    if (!nothingToStore(day)) {
      await db
        .insert(garminDays)
        .values({ userId, date: today, ...day })
        .onConflictDoUpdate({ target: [garminDays.userId, garminDays.date], set: day })
      changed = 1
    }
    await db.update(garminLinks).set({ imported: await dayCount(db, userId) }).where(eq(garminLinks.userId, userId))
  } catch (e) {
    await recordFailure(db, userId, e)
    throw e
  }
  return { ...(await status(db, userId)), changed }
}

/** Unlink an account; with `removeImported`, everything Garmin put here goes with it. A hand-entered weight never does. */
export async function disconnect(db: Db, userId: string, removeImported: boolean): Promise<void> {
  // a run under way stops before its next step, and is waited for here: nothing can write after the deletes
  cancelled.add(userId)
  try {
    // a connect under way would put the link straight back: it is refused, not waited for, so the
    // person can unlink as soon as it is over
    if (connecting.has(userId)) throw busyError()
    const running = inFlight.get(userId)
    if (running) await running.catch(() => {})
    await db.delete(garminLinks).where(eq(garminLinks.userId, userId))
    if (removeImported) {
      await db.delete(garminDays).where(eq(garminDays.userId, userId))
      await db.delete(garminActivities).where(eq(garminActivities.userId, userId))
      await db.delete(bodyWeights).where(and(eq(bodyWeights.userId, userId), eq(bodyWeights.source, 'garmin')))
    }
  } finally {
    cancelled.delete(userId)
    lastAttempt.delete(userId)
  }
}

/** One sync per account at a time: a second caller gets the run that is already under way. */
export function sync(db: Db, userId: string, deps: { client?: GarminClient; now?: Date } = {}): Promise<{ changed: number; removed: number }> {
  // an account that is being unlinked: nothing starts, and nothing joins a run that is about to stop
  if (cancelled.has(userId)) return Promise.reject(stopError())
  // a connect under way owns the link row and its own request stream: a run beside it would overwrite
  // the session it just sealed, so it is refused rather than started
  if (connecting.has(userId)) return Promise.reject(busyError())
  const running = inFlight.get(userId)
  if (running) return running
  lastAttempt.set(userId, Date.now())
  const run = runSync(db, userId, deps).finally(() => inFlight.delete(userId))
  inFlight.set(userId, run)
  return run
}

async function runSync(db: Db, userId: string, deps: { client?: GarminClient; now?: Date }): Promise<{ changed: number; removed: number }> {
  const [link] = await db.select().from(garminLinks).where(eq(garminLinks.userId, userId))
  if (!link) throw new HttpError(404, 'garmin_not_linked', 'Garmin is not connected')
  // a session Garmin has refused is not offered again: the person signs in once more, and the reason
  // already on the link is the one they see
  if (link.needsReauth) throw new HttpError(401, 'garmin_reauth', 'Garmin needs you to sign in again')
  const now = deps.now ?? new Date()
  const { region } = link
  try {
    // one session for the whole run, re-sealed whenever Garmin hands out a fresher one
    const secret = await garminSecret(db)
    // a seal this server cannot open is a session it cannot use, which is the refused session all
    // over again: the person signs in once more, instead of a run that fails every fifteen minutes
    let session: GarminSession
    try {
      session = openSession(secret, link.sessionCipher, userId)
    } catch {
      throw new HttpError(401, 'garmin_session_rejected', 'The stored Garmin session could not be opened')
    }
    const keep = async (fresh: { session: GarminSession; expiresAt: Date }) => {
      session = fresh.session
      await storeSession(db, secret, userId, fresh.session, fresh.expiresAt)
    }
    const refresh = () => refreshSession({ region, session })
    if (!link.tokenExpiresAt || link.tokenExpiresAt.getTime() - now.getTime() < REFRESH_WITHIN_MS) await keep(await refresh())
    // one client for the whole run, so this account's requests stay one at a time and 1.5 s apart;
    // a refresh the client triggers after a 401 is its own call, and takes the new token from here
    const client = deps.client ?? createGarminClient({ region, session, refresh, onSession: (fresh, expiresAt) => keep({ session: fresh, expiresAt }) })
    // an account being unlinked stops this run before its next step: nothing more is fetched, written or pruned
    const checkCancelled = () => {
      if (cancelled.has(userId)) throw stopError()
    }

    // the windows: the last sync and three days more, or the whole history the first time round; the
    // upper edge is a day past UTC today, so an account east of UTC keeps its own today
    const today = iso(now)
    const to = shift(today, 1)
    const backfilling = link.backfilledAt === null
    const since = link.lastSyncAt ? shift(iso(link.lastSyncAt), -OVERLAP_DAYS) : today
    const wellnessFrom = backfilling ? shift(today, -(BACKFILL_WELLNESS_DAYS - 1)) : clamp(since, shift(today, -(BACKFILL_WELLNESS_DAYS - 1)), today)
    const historyFrom = backfilling ? shift(today, -(BACKFILL_HISTORY_DAYS - 1)) : clamp(since, shift(today, -(BACKFILL_HISTORY_DAYS - 1)), today)
    let changed = 0
    let removed = 0

    // weight and body composition: one request for the whole window
    checkCancelled()
    const weighIns = new Map<string, GarminWeightDay>()
    for (const weighIn of parseWeightRange(await client.weightRange(historyFrom, to))) if (weighIn.date >= historyFrom && weighIn.date <= to) weighIns.set(weighIn.date, weighIn)

    // days: the per-day paths for the wellness window, and only the weigh-ins for the days before it
    checkCancelled()
    const stored = new Map((await db.select().from(garminDays).where(and(eq(garminDays.userId, userId), gte(garminDays.date, historyFrom), lte(garminDays.date, to)))).map((day) => [day.date, day]))
    const dropDay = async (date: string) => {
      if (!stored.has(date)) return
      await db.delete(garminDays).where(and(eq(garminDays.userId, userId), eq(garminDays.date, date)))
      removed++
    }
    for (const date of daysBetween(historyFrom, shift(wellnessFrom, -1))) {
      checkCancelled()
      const weighIn = weighIns.get(date)
      if (weighIn) {
        const values = weightValues(weighIn)
        await db.insert(garminDays).values({ userId, date, ...values, updatedAt: now }).onConflictDoUpdate({ target: [garminDays.userId, garminDays.date], set: { ...values, updatedAt: now } })
        changed++
      } else if (stored.has(date) && !hasWellness(stored.get(date)!)) {
        await dropDay(date)
      }
    }
    for (const date of daysBetween(wellnessFrom, to)) {
      checkCancelled()
      const wellness = await readDay(client, link.displayName, date, checkCancelled)
      checkCancelled()
      const values = dayValues(weighIns.get(date), wellness)
      if (nothingToStore(values)) await dropDay(date)
      else {
        await db.insert(garminDays).values({ userId, date, ...values, updatedAt: now }).onConflictDoUpdate({ target: [garminDays.userId, garminDays.date], set: { ...values, updatedAt: now } })
        changed++
      }
    }

    // weigh-ins in body_weights: Garmin owns its own rows, takes over openGym's, and never touches a hand-entered one
    checkCancelled()
    const local = await db.select().from(bodyWeights).where(eq(bodyWeights.userId, userId))
    const byDate = new Map(local.map((weight) => [weight.date, weight]))
    for (const [date, weighIn] of weighIns) {
      const current = byDate.get(date)
      if (!current) {
        const inserted = await db.insert(bodyWeights).values({ userId, date, weightKg: weighIn.weightKg, source: 'garmin' }).onConflictDoNothing().returning({ id: bodyWeights.id })
        if (inserted.length) changed++
      } else if (current.source === 'opengym') {
        await db.update(bodyWeights).set({ weightKg: weighIn.weightKg, source: 'garmin' }).where(eq(bodyWeights.id, current.id))
        changed++
      } else if (current.source === 'garmin' && Math.abs(current.weightKg - weighIn.weightKg) > 0.001) {
        await db.update(bodyWeights).set({ weightKg: weighIn.weightKg }).where(eq(bodyWeights.id, current.id))
        changed++
      }
    }
    checkCancelled()
    const gone = local.filter((weight) => weight.source === 'garmin' && weight.date >= historyFrom && weight.date <= to && !weighIns.has(weight.date)).map((weight) => weight.id)
    if (gone.length) {
      await db.delete(bodyWeights).where(inArray(bodyWeights.id, gone))
      removed += gone.length
    }

    // activities: newest first, read a page at a time until the list ends or the window is behind us
    const listed: GarminActivityRow[] = []
    let readToTheEnd = false
    for (let page = 0; page < ACTIVITY_PAGES && !readToTheEnd; page++) {
      checkCancelled()
      const raw = await client.activities(page * ACTIVITY_PAGE, ACTIVITY_PAGE)
      // only a list is an answer. A 204 or an empty body says nothing about what Garmin has, so it is
      // not read as "Garmin has none": the run stops here and prunes nothing
      if (!Array.isArray(raw)) break
      const rows = parseActivities(raw)
      listed.push(...rows)
      const oldest = rows.reduce((earliest, row) => (row.date < earliest ? row.date : earliest), rows[0]?.date ?? to)
      // a short page is the end of the list, and so is a page that reaches past the window; any other
      // page leaves more to read, and what has not been read yet must not be pruned below
      readToTheEnd = raw.length < ACTIVITY_PAGE || oldest < historyFrom
    }
    const seen = new Set<string>()
    for (const row of listed) {
      if (row.date < historyFrom || row.date > to) continue
      checkCancelled()
      seen.add(row.activityId)
      // only a strength session has sets worth asking for
      const sets = row.type.includes('strength') ? await readSets(client, row.activityId, checkCancelled) : null
      const values = {
        date: row.date,
        type: row.type,
        name: row.name,
        minutes: row.minutes,
        distanceM: row.distanceM,
        kcal: row.kcal,
        avgHr: row.avgHr,
        maxHr: row.maxHr,
        sets: sets?.sets ?? null,
        volumeKg: sets?.volumeKg ?? null,
        lifts: sets?.lifts ?? null,
        setsRaw: sets?.raw ?? null,
        updatedAt: now,
      }
      await db.insert(garminActivities).values({ userId, activityId: row.activityId, ...values }).onConflictDoUpdate({ target: [garminActivities.userId, garminActivities.activityId], set: values })
      changed++
    }
    // an activity Garmin dropped goes only when the whole window was read: a list cut short must not
    // delete what was not asked for. This leans on Garmin paging newest first: a full page whose
    // oldest activity is still inside the window means older pages are still to come, so the run
    // keeps reading and prunes nothing until the list ends or a page reaches past the window
    checkCancelled()
    if (readToTheEnd) {
      const held = await db
        .select({ activityId: garminActivities.activityId })
        .from(garminActivities)
        .where(and(eq(garminActivities.userId, userId), gte(garminActivities.date, historyFrom), lte(garminActivities.date, to)))
      const dropped = held.filter((row) => !seen.has(row.activityId)).map((row) => row.activityId)
      if (dropped.length) {
        await db.delete(garminActivities).where(and(eq(garminActivities.userId, userId), inArray(garminActivities.activityId, dropped)))
        removed += dropped.length
      }
    }

    checkCancelled()
    await db
      .update(garminLinks)
      .set({ lastSyncAt: now, lastError: null, imported: await dayCount(db, userId), backfilledAt: link.backfilledAt ?? now })
      .where(eq(garminLinks.userId, userId))
    return { changed, removed }
  } catch (e) {
    // a run that was stopped on purpose leaves the link as it found it
    if (e instanceof HttpError && e.code === CANCELLED) throw e
    if (await recordFailure(db, userId, e)) throw new HttpError(401, 'garmin_reauth', 'Garmin needs you to sign in again')
    throw e
  }
}

/**
 * Start a sync when the last one is older than a few hours. Pages never wait for it: the run goes on
 * by itself and its failure is already on the link, so nothing here is thrown.
 */
export async function syncIfStale(db: Db, userId: string): Promise<void> {
  const [link] = await db.select({ lastSyncAt: garminLinks.lastSyncAt, needsReauth: garminLinks.needsReauth }).from(garminLinks).where(eq(garminLinks.userId, userId))
  if (!link) return
  // a session Garmin refused waits for the person to sign in again: no page retries it
  if (link.needsReauth) return
  if (link.lastSyncAt && Date.now() - link.lastSyncAt.getTime() < STALE_MS) return
  // after a failed try, wait before the next one, so pages do not stall while Garmin is down
  const tried = lastAttempt.get(userId)
  if (tried && Date.now() - tried < RETRY_MS) return
  void sync(db, userId).catch(() => {})
}

/** The accounts a background sync may still read: linked, and not waiting for the person to sign in again. */
export async function linkedUserIds(db: Db): Promise<string[]> {
  const rows = await db.select({ userId: garminLinks.userId }).from(garminLinks).where(eq(garminLinks.needsReauth, false))
  return rows.map((row) => row.userId)
}

/**
 * One pass over those accounts, each offered a sync in turn. An account that fails is not the end of
 * the pass: the others still get theirs. Nothing is logged here, so no message of a failure can
 * carry a session; a run that failed has already left its reason on its link.
 */
export async function garminTick(db: Db, syncUser: (db: Db, userId: string) => Promise<void> = syncIfStale): Promise<void> {
  for (const userId of await linkedUserIds(db)) {
    try {
      await syncUser(db, userId)
    } catch {
      // this account is done; the pass goes on
    }
  }
}
