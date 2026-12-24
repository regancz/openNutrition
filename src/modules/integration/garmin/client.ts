// Garmin's consumer API, called the way Garmin's own phone app calls it: the native headers, the DI
// token as a bearer, one refresh when Garmin says the token is stale, one wait when Garmin says to
// slow down, and never more than one request at a time. The client holds no database and knows
// nothing about where a session comes from or goes: `refresh` and `onSession` are handed in, so
// whoever made the client decides how a session is re-minted and where the fresh one is kept. A
// token is never logged, quoted or put into an error.
import { HttpError } from '@/server/http'
import { GARMIN_HOSTS, type GarminRegion } from './tokens'
import type { GarminSession } from './session'

export interface GarminClientOptions {
  region: GarminRegion
  session: GarminSession
  /** A fresh session, when Garmin says the one in hand is stale. Its own refusal ends the call. */
  refresh: () => Promise<{ session: GarminSession; expiresAt: Date }>
  /** Where the fresh session goes, before it is used again. */
  onSession: (s: GarminSession, expiresAt: Date) => Promise<void>
  fetchImpl?: typeof fetch
  /** How long to leave between two requests. Garmin asks for at least a second and a half. */
  minIntervalMs?: number
}

/** Every call answers with the parsed JSON, or with null when Garmin has none to give (a 204, or an empty body). */
export interface GarminClient {
  profile(): Promise<unknown>
  /** `from` and `to` are days, as `YYYY-MM-DD`, as is every `date` below. */
  weightRange(from: string, to: string): Promise<unknown>
  dailySummary(displayName: string, date: string): Promise<unknown>
  sleep(date: string): Promise<unknown>
  hrv(date: string): Promise<unknown>
  stress(date: string): Promise<unknown>
  trainingStatus(date: string): Promise<unknown>
  activities(start: number, limit: number): Promise<unknown>
  /** The id is Garmin's own string id, the one `garmin_activities.activity_id` keeps. */
  exerciseSets(activityId: string): Promise<unknown>
}

const MIN_INTERVAL_MS = 1_500
const RETRY_AFTER_DEFAULT_MS = 2_000
const RETRY_AFTER_MAX_MS = 30_000
/** A stalled answer must not hold the per-user queue for undici's own default: give up after twenty seconds. */
const REQUEST_TIMEOUT_MS = 20_000

/** What the phone app sends, so that Garmin answers the way it answers the app. */
const NATIVE_HEADERS = {
  'User-Agent': 'GCM-Android-5.23',
  'X-Garmin-User-Agent': 'com.garmin.android.apps.connectmobile/5.23; ; Google/sdk_gphone64_arm64/google; Android/33; Dalvik/2.1.0',
  'X-Garmin-Paired-App-Version': '10861',
  'X-Garmin-Client-Platform': 'Android',
  'X-App-Ver': '10861',
  'X-Lang': 'en',
  'X-GCExperience': 'GC5',
  'Accept-Language': 'en-US,en;q=0.9',
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const segment = (value: string | number) => encodeURIComponent(String(value))
const query = (...pairs: [string, string | number][]) => new URLSearchParams(pairs.map(([k, v]) => [k, String(v)])).toString()

/**
 * An answer we will not read: cancel its body, so undici hands the connection back to the pool
 * instead of keeping it out until the response is garbage collected.
 */
const discard = (res: Response) => void res.body?.cancel().catch(() => {})

/**
 * How long Garmin asked us to wait: its own seconds (delta-seconds) or an HTTP date, at most half a
 * minute; two seconds when it said nothing, said something unreadable, or named a moment already gone.
 */
function retryAfterMs(res: Response): number {
  const asked = res.headers.get('retry-after')
  if (!asked) return RETRY_AFTER_DEFAULT_MS
  const seconds = Number(asked)
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(asked) - Date.now()
  return Number.isFinite(ms) && ms >= 0 ? Math.min(ms, RETRY_AFTER_MAX_MS) : RETRY_AFTER_DEFAULT_MS
}

export function createGarminClient(o: GarminClientOptions): GarminClient {
  const { refresh, onSession } = o
  const fetchImpl = o.fetchImpl ?? fetch
  const minIntervalMs = o.minIntervalMs ?? MIN_INTERVAL_MS
  const base = GARMIN_HOSTS[o.region].connectapi
  let session = o.session
  let lastRequestAt = Number.NEGATIVE_INFINITY // the first request goes at once
  let queue: Promise<unknown> = Promise.resolve()

  /** One call at a time: the next one starts when this one has finished, however it finished. */
  function serial<T>(call: () => Promise<T>): Promise<T> {
    const result = queue.then(call)
    queue = result.catch(() => {})
    return result
  }

  /** Holds a request back until the one before it is far enough in the past. */
  async function pace(): Promise<void> {
    const wait = lastRequestAt + minIntervalMs - Date.now()
    if (wait > 0) await delay(wait)
    lastRequestAt = Date.now()
  }

  async function send(path: string): Promise<Response> {
    await pace()
    try {
      return await fetchImpl(`${base}${path}`, {
        method: 'GET',
        headers: { ...NATIVE_HEADERS, Accept: 'application/json', Authorization: `Bearer ${session.diToken}` },
        redirect: 'error', // the bearer token must never follow a redirect to another host
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      })
    } catch {
      throw new HttpError(502, 'garmin_unreachable', 'Garmin did not answer')
    }
  }

  /** The parsed body, or null when Garmin sent none: a 204, or a 200 that carries nothing. */
  async function read(res: Response): Promise<unknown> {
    let body: string
    try {
      body = await res.text()
    } catch {
      // the answer arrived and then the connection died: as unreachable as one that never came
      throw new HttpError(502, 'garmin_unreachable', 'Garmin did not answer')
    }
    if (!body) return null
    try {
      return JSON.parse(body) as unknown
    } catch {
      throw new HttpError(502, 'garmin_unreachable', 'Garmin sent a body that is not JSON')
    }
  }

  /** One path, once: at most one refresh and at most one wait, so no answer is ever answered in a loop. */
  async function get(path: string): Promise<unknown> {
    let refreshed = false
    let retried = false
    for (;;) {
      const res = await send(path)
      if (res.status === 401) {
        discard(res)
        if (refreshed) throw new HttpError(401, 'garmin_session_rejected', 'Garmin no longer accepts this session')
        refreshed = true
        const fresh = await refresh()
        await onSession(fresh.session, fresh.expiresAt)
        session = fresh.session // only once it is kept: a hand-off that failed leaves the old token in place
        continue
      }
      if (res.status === 403) {
        discard(res)
        throw new HttpError(403, 'garmin_forbidden', 'Garmin refused that request')
      }
      if (res.status === 429) {
        discard(res)
        if (retried) throw new HttpError(429, 'garmin_rate_limited', 'Garmin is asking for a slower pace than this')
        retried = true
        await delay(retryAfterMs(res))
        continue
      }
      if (!res.ok) {
        discard(res)
        throw new HttpError(502, 'garmin_unreachable', 'Garmin did not answer that request', { status: res.status })
      }
      return read(res)
    }
  }

  const call = (path: string) => serial(() => get(path))

  return {
    profile: () => call('/userprofile-service/socialProfile'),
    weightRange: (from, to) => call(`/weight-service/weight/range/${segment(from)}/${segment(to)}`),
    dailySummary: (displayName, date) => call(`/usersummary-service/usersummary/daily/${segment(displayName)}?${query(['calendarDate', date])}`),
    sleep: (date) => call(`/wellness-service/wellness/dailySleepData?${query(['date', date])}`),
    hrv: (date) => call(`/hrv-service/hrv/${segment(date)}`),
    stress: (date) => call(`/wellness-service/wellness/dailyStress/${segment(date)}`),
    trainingStatus: (date) => call(`/metrics-service/metrics/trainingstatus/aggregated/${segment(date)}`),
    activities: (start, limit) => call(`/activitylist-service/activities/search/activities?${query(['start', start], ['limit', limit])}`),
    exerciseSets: (activityId) => call(`/activity-service/activity/${segment(activityId)}/exerciseSets`),
  }
}
