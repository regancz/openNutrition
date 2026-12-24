// Garmin's consumer API, called the way its own phone app calls it: the native headers, the DI token
// as a bearer, one refresh when Garmin says the token is stale, one wait when Garmin says to slow
// down, and one request at a time. No test here touches the network: every call gets a fake
// fetchImpl, and the ones that are about waiting get fake timers.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HttpError } from '@/server/http'
import { createGarminClient, type GarminClient, type GarminClientOptions } from '@/modules/integration/garmin/client'
import type { GarminSession } from '@/modules/integration/garmin/session'

const BASE = 'https://connectapi.garmin.com'
const SESSION: GarminSession = { diToken: 'di-access', diRefreshToken: 'di-refresh', diClientId: 'GARMIN_CONNECT_MOBILE_ANDROID_DI' }
const FRESH: GarminSession = { diToken: 'di-access-2', diRefreshToken: 'di-refresh-2', diClientId: SESSION.diClientId }
const EXPIRES = new Date('2027-01-01T00:00:00.000Z')
const SECRETS = [SESSION.diToken, SESSION.diRefreshToken, FRESH.diToken, FRESH.diRefreshToken]

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const tooMany = (retryAfter?: string) => new Response('', { status: 429, headers: retryAfter === undefined ? undefined : { 'retry-after': retryAfter } })

/** A fetch that answers the n-th call the way `answer` says; it can also throw, like a dead network. */
function fakeFetch(answer: (n: number) => Response) {
  let n = 0
  return vi.fn<typeof fetch>(async () => answer(n++))
}

/** The HttpError a call refuses with. Anything else, or no refusal at all, fails the test. */
async function refusal(run: () => Promise<unknown>): Promise<HttpError> {
  try {
    await run()
  } catch (e) {
    if (e instanceof HttpError) return e
    throw e
  }
  throw new Error('expected a refusal, got none')
}

/** A client that leaves no time between its requests, unless the test says otherwise. */
function client(o: Partial<GarminClientOptions> & { fetchImpl: typeof fetch }): GarminClient {
  return createGarminClient({
    region: 'intl',
    session: SESSION,
    refresh: async () => ({ session: FRESH, expiresAt: EXPIRES }),
    onSession: async () => {},
    minIntervalMs: 0,
    ...o,
  })
}

const bearer = (f: ReturnType<typeof fakeFetch>, n: number) => new Headers(f.mock.calls[n][1]?.headers).get('authorization')

afterEach(() => {
  vi.useRealTimers()
})

describe('createGarminClient', () => {
  it('sends the native app headers and the bearer token', async () => {
    const f = fakeFetch(() => json({ id: 1 }))
    await client({ fetchImpl: f }).profile()

    expect(f).toHaveBeenCalledTimes(1)
    const [input, init] = f.mock.calls[0]
    expect(String(input)).toBe(`${BASE}/userprofile-service/socialProfile`)
    expect(init?.method).toBe('GET')
    // the Headers API lowercases every name, so these are the ten headers and no others
    expect(Object.fromEntries([...new Headers(init?.headers)])).toEqual({
      'user-agent': 'GCM-Android-5.23',
      'x-garmin-user-agent': 'com.garmin.android.apps.connectmobile/5.23; ; Google/sdk_gphone64_arm64/google; Android/33; Dalvik/2.1.0',
      'x-garmin-paired-app-version': '10861',
      'x-garmin-client-platform': 'Android',
      'x-app-ver': '10861',
      'x-lang': 'en',
      'x-gcexperience': 'GC5',
      'accept-language': 'en-US,en;q=0.9',
      accept: 'application/json',
      authorization: `Bearer ${SESSION.diToken}`,
    })
  })

  const PATHS: [string, string, (c: GarminClient) => Promise<unknown>][] = [
    ['profile', '/userprofile-service/socialProfile', (c) => c.profile()],
    ['weightRange', '/weight-service/weight/range/2026-12-01/2026-12-24', (c) => c.weightRange('2026-12-01', '2026-12-24')],
    ['dailySummary', '/usersummary-service/usersummary/daily/a1b2c3d4-e5f6?calendarDate=2026-12-24', (c) => c.dailySummary('a1b2c3d4-e5f6', '2026-12-24')],
    ['sleep', '/wellness-service/wellness/dailySleepData?date=2026-12-24', (c) => c.sleep('2026-12-24')],
    ['hrv', '/hrv-service/hrv/2026-12-24', (c) => c.hrv('2026-12-24')],
    ['stress', '/wellness-service/wellness/dailyStress/2026-12-24', (c) => c.stress('2026-12-24')],
    ['trainingStatus', '/metrics-service/metrics/trainingstatus/aggregated/2026-12-24', (c) => c.trainingStatus('2026-12-24')],
    ['activities', '/activitylist-service/activities/search/activities?start=0&limit=20', (c) => c.activities(0, 20)],
    ['exerciseSets', '/activity-service/activity/12345678/exerciseSets', (c) => c.exerciseSets(12345678)],
  ]

  it.each(PATHS)('%s asks for %s and hands back the JSON it gets', async (_name, path, ask) => {
    const f = fakeFetch(() => json({ ok: true }))
    expect(await ask(client({ fetchImpl: f }))).toEqual({ ok: true })
    expect(f).toHaveBeenCalledTimes(1)
    expect(String(f.mock.calls[0][0])).toBe(BASE + path)
  })

  it('asks the host of its region', async () => {
    const f = fakeFetch(() => json({}))
    await client({ fetchImpl: f, region: 'cn' }).profile()
    expect(String(f.mock.calls[0][0])).toBe('https://connectapi.garmin.cn/userprofile-service/socialProfile')
  })

  it('has nothing to hand back for a 204 or an empty body', async () => {
    for (const answer of [new Response(null, { status: 204 }), new Response('', { status: 200 })]) {
      const f = fakeFetch(() => answer)
      expect(await client({ fetchImpl: f }).sleep('2026-12-24')).toBeNull()
      expect(f).toHaveBeenCalledTimes(1)
    }
  })

  it('reports a dead network as garmin_unreachable', async () => {
    const f = fakeFetch(() => {
      throw new TypeError('fetch failed')
    })
    const e = await refusal(() => client({ fetchImpl: f }).profile())

    expect(e).toMatchObject({ status: 502, code: 'garmin_unreachable' })
    expect(f).toHaveBeenCalledTimes(1)
    for (const secret of SECRETS) expect(JSON.stringify([e.message, e.details])).not.toContain(secret)
  })

  it('reports a refusal it has no rule for as garmin_unreachable, without repeating the request', async () => {
    const f = fakeFetch(() => json({ error: 'server_error' }, 500))
    const e = await refusal(() => client({ fetchImpl: f }).profile())

    expect(e).toMatchObject({ status: 502, code: 'garmin_unreachable', details: { status: 500 } })
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('reports a body that is not JSON as garmin_unreachable', async () => {
    const f = fakeFetch(() => new Response('<html>', { status: 200 }))
    const e = await refusal(() => client({ fetchImpl: f }).profile())

    expect(e).toMatchObject({ status: 502, code: 'garmin_unreachable' })
    expect(f).toHaveBeenCalledTimes(1)
  })

  describe('a 401', () => {
    it('refreshes once, hands the new session on, and retries with the new token', async () => {
      const f = fakeFetch((n) => (n === 0 ? json({ error: 'expired' }, 401) : json({ id: 1 })))
      const refresh = vi.fn(async () => ({ session: FRESH, expiresAt: EXPIRES }))
      const onSession = vi.fn(async () => {})
      const answer = await client({ fetchImpl: f, refresh, onSession }).profile()

      expect(answer).toEqual({ id: 1 })
      expect(f).toHaveBeenCalledTimes(2)
      expect(refresh).toHaveBeenCalledTimes(1)
      expect(onSession).toHaveBeenCalledTimes(1)
      expect(onSession).toHaveBeenCalledWith(FRESH, EXPIRES)
      expect(bearer(f, 0)).toBe(`Bearer ${SESSION.diToken}`)
      expect(bearer(f, 1)).toBe(`Bearer ${FRESH.diToken}`)
    })

    it('gives up when the refreshed token is refused as well, without repeating a token', async () => {
      const f = fakeFetch(() => json({ error: 'expired' }, 401))
      const refresh = vi.fn(async () => ({ session: FRESH, expiresAt: EXPIRES }))
      const onSession = vi.fn(async () => {})
      const e = await refusal(() => client({ fetchImpl: f, refresh, onSession }).profile())

      expect(e).toMatchObject({ status: 401, code: 'garmin_session_rejected' })
      expect(f).toHaveBeenCalledTimes(2) // one retry, and not one more
      expect(refresh).toHaveBeenCalledTimes(1)
      expect(onSession).toHaveBeenCalledTimes(1)
      for (const secret of SECRETS) expect(JSON.stringify([e.message, e.details])).not.toContain(secret)
    })

    it('lets a refresh that cannot make a session fail the call, and stays usable', async () => {
      const refused = new HttpError(401, 'garmin_session_rejected', 'Garmin no longer accepts this session')
      const f = fakeFetch((n) => (n === 0 ? json({ error: 'expired' }, 401) : json({ id: 1 })))
      const refresh = vi.fn(async () => {
        throw refused
      })
      const c = client({ fetchImpl: f, refresh })

      expect(await refusal(() => c.profile())).toBe(refused)
      expect(f).toHaveBeenCalledTimes(1) // the client does not retry a refresh it was handed
      expect(await c.profile()).toEqual({ id: 1 })
      expect(f).toHaveBeenCalledTimes(2)
    })
  })

  it('refuses a 403 without ever trying to refresh', async () => {
    const f = fakeFetch(() => json({ error: 'forbidden' }, 403))
    const refresh = vi.fn(async () => ({ session: FRESH, expiresAt: EXPIRES }))
    const onSession = vi.fn(async () => {})
    const e = await refusal(() => client({ fetchImpl: f, refresh, onSession }).profile())

    expect(e).toMatchObject({ status: 403, code: 'garmin_forbidden' })
    expect(f).toHaveBeenCalledTimes(1)
    expect(refresh).not.toHaveBeenCalled()
    expect(onSession).not.toHaveBeenCalled()
  })

  describe('a 429', () => {
    it('waits out retry-after and retries once', async () => {
      vi.useFakeTimers()
      const f = fakeFetch((n) => (n === 0 ? tooMany('5') : json({ id: 1 })))
      const pending = client({ fetchImpl: f }).profile()

      await vi.advanceTimersByTimeAsync(0)
      expect(f).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(4_999)
      expect(f).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(f).toHaveBeenCalledTimes(2)
      expect(await pending).toEqual({ id: 1 })
    })

    it('waits two seconds when the answer says nothing about it', async () => {
      vi.useFakeTimers()
      const started: number[] = []
      const f = vi.fn<typeof fetch>(async () => {
        started.push(Date.now())
        return started.length === 1 ? tooMany() : json({ id: 1 })
      })
      const pending = client({ fetchImpl: f }).profile()

      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(1_999)
      expect(f).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(f).toHaveBeenCalledTimes(2)
      expect(started[1] - started[0]).toBe(2_000)
      expect(await pending).toEqual({ id: 1 })
    })

    it('waits at most thirty seconds, however long retry-after asks for', async () => {
      vi.useFakeTimers()
      const f = fakeFetch((n) => (n === 0 ? tooMany('600') : json({ id: 1 })))
      const pending = client({ fetchImpl: f }).profile()

      await vi.advanceTimersByTimeAsync(0)
      await vi.advanceTimersByTimeAsync(29_999)
      expect(f).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(f).toHaveBeenCalledTimes(2)
      expect(await pending).toEqual({ id: 1 })
    })

    it('gives up when the retry is refused as well', async () => {
      vi.useFakeTimers()
      const f = fakeFetch(() => tooMany('1'))
      const pending = refusal(() => client({ fetchImpl: f }).profile())

      await vi.advanceTimersByTimeAsync(0)
      expect(f).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(await pending).toMatchObject({ status: 429, code: 'garmin_rate_limited' })
      expect(f).toHaveBeenCalledTimes(2) // one retry, and not one more
    })
  })

  it('starts the next request at least minIntervalMs after the one before it', async () => {
    vi.useFakeTimers()
    const started: number[] = []
    const f = vi.fn<typeof fetch>(async () => {
      started.push(Date.now())
      return json({})
    })
    const c = client({ fetchImpl: f, minIntervalMs: 50 })
    const first = c.profile()
    const second = c.sleep('2026-12-24')

    await vi.advanceTimersByTimeAsync(0)
    expect(f).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(49)
    expect(f).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(f).toHaveBeenCalledTimes(2)
    expect(started[1] - started[0]).toBeGreaterThanOrEqual(50)
    await Promise.all([first, second])
  })

  it('never has two requests in flight at once', async () => {
    let open = 0
    let most = 0
    const f = vi.fn<typeof fetch>(async () => {
      most = Math.max(most, ++open)
      await new Promise((resolve) => setTimeout(resolve, 5))
      open--
      return json({})
    })
    const c = client({ fetchImpl: f })
    await Promise.all([c.profile(), c.sleep('2026-12-24'), c.hrv('2026-12-24')])

    expect(f).toHaveBeenCalledTimes(3)
    expect(most).toBe(1)
  })
})
