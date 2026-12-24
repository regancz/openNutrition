// Garmin's sign-in hand-off: the one-time service ticket the user brings back from Garmin's own
// sign-in page, the exchange of that ticket for a DI token pair, and the refresh of that pair.
// No test here touches the network: every call gets a fake fetchImpl.
import { describe, expect, it, vi } from 'vitest'
import { HttpError } from '@/server/http'
import { GARMIN_DI_CLIENT_IDS, exchangeTicket, extractTicket, refreshSession, signInUrl, tokenExpiry } from '@/modules/integration/garmin/tokens'
import type { GarminSession } from '@/modules/integration/garmin/session'

const TICKET = 'ST-abc.def~1'
const TOKEN_URL = 'https://diauth.garmin.com/di-oauth2-service/oauth/token'
const basic = (clientId: string) => 'Basic ' + Buffer.from(clientId + ':', 'utf8').toString('base64')

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })

const b64 = (o: object) => Buffer.from(JSON.stringify(o), 'utf8').toString('base64url')
const jwt = (header: object, payload: object, signature = 'c2lnbmF0dXJl') => `${b64(header)}.${b64(payload)}.${signature}`
/** A signed-looking access token that expires at `exp` seconds after the epoch. */
const accessToken = (exp: number) => jwt({ alg: 'HS256', typ: 'JWT' }, { exp })

/** A fetch that answers the n-th call the way `answer` says; it can also throw, like a dead network. */
function fakeFetch(answer: (n: number) => Response) {
  let n = 0
  return vi.fn<typeof fetch>(async () => answer(n++))
}

/** The HttpError a call refuses with. Anything else, or no refusal at all, fails the test. */
async function refusal(run: () => unknown): Promise<HttpError> {
  try {
    await run()
  } catch (e) {
    if (e instanceof HttpError) return e
    throw e
  }
  throw new Error('expected a refusal, got none')
}

const form = (init: RequestInit | undefined) => new URLSearchParams(String(init?.body))

describe('signInUrl', () => {
  it('is the embed widget on the region host', () => {
    expect(signInUrl('intl')).toBe(
      'https://sso.garmin.com/sso/signin?id=gauth-widget&embedWidget=true&gauthHost=https://sso.garmin.com/sso&service=https://sso.garmin.com/sso/embed&source=https://sso.garmin.com/sso/embed&redirectAfterAccountLoginUrl=https://sso.garmin.com/sso/embed&redirectAfterAccountCreationUrl=https://sso.garmin.com/sso/embed',
    )
    expect(signInUrl('cn')).toBe(signInUrl('intl').replaceAll('sso.garmin.com', 'sso.garmin.cn'))
  })
})

describe('extractTicket', () => {
  it('reads the ticket out of the address Garmin sends the user back to', () => {
    expect(extractTicket('https://sso.garmin.com/sso/embed?ticket=ST-abc.def~1')).toBe('ST-abc.def~1')
    expect(extractTicket('https://sso.garmin.cn/sso/embed?ticket=ST-abc')).toBe('ST-abc')
  })

  it('takes a bare ticket, up to 2048 characters', () => {
    expect(extractTicket('ST-abc')).toBe('ST-abc')
    const longest = 'ST-' + 'a'.repeat(2045)
    expect(extractTicket(longest)).toBe(longest)
  })

  it('takes a bare ticket that came with whitespace around it, as the address form does', () => {
    expect(extractTicket('  ST-abc.def~1  ')).toBe('ST-abc.def~1')
    expect(extractTicket('\n\tST-abc\n')).toBe('ST-abc')
    expect(extractTicket('  https://sso.garmin.com/sso/embed?ticket=ST-abc  ')).toBe('ST-abc')
  })

  it('refuses a ticket that did not come from Garmin', async () => {
    const e = await refusal(() => extractTicket('https://evil.example/?ticket=ST-abc'))
    expect(e).toMatchObject({ status: 400, code: 'garmin_bad_ticket' })
  })

  it('refuses what is not a ticket at all', async () => {
    for (const input of ['hello', 'ST-', 'https://sso.garmin.com/sso/embed', 'https://sso.garmin.com/sso/embed?ticket=hello']) {
      expect(await refusal(() => extractTicket(input)), input).toMatchObject({ status: 400, code: 'garmin_bad_ticket' })
    }
  })

  it('refuses a ticket of 2049 characters, padded or not', async () => {
    const tooLong = 'ST-' + 'a'.repeat(2046)
    expect(await refusal(() => extractTicket(tooLong))).toMatchObject({ status: 400, code: 'garmin_bad_ticket' })
    expect(await refusal(() => extractTicket('  ' + tooLong + '  '))).toMatchObject({ status: 400, code: 'garmin_bad_ticket' })
    expect(await refusal(() => extractTicket('https://sso.garmin.com/sso/embed?ticket=' + tooLong))).toMatchObject({ status: 400, code: 'garmin_bad_ticket' })
  })
})

describe('exchangeTicket', () => {
  it('posts the ticket as a form with the client id as basic auth, and keeps the pair it gets back', async () => {
    const f = fakeFetch(() => json({ access_token: 'di-access', refresh_token: 'di-refresh', expires_in: 3600 }))
    const before = Date.now()
    const { session, expiresAt } = await exchangeTicket({ region: 'intl', ticket: TICKET, fetchImpl: f })

    expect(f).toHaveBeenCalledTimes(1)
    const [input, init] = f.mock.calls[0]
    expect(String(input)).toBe(TOKEN_URL)
    expect(init?.method).toBe('POST')
    const headers = new Headers(init?.headers)
    expect(headers.get('authorization')).toBe(basic(GARMIN_DI_CLIENT_IDS[0]))
    expect(headers.get('content-type')).toBe('application/x-www-form-urlencoded')
    expect([...form(init).keys()]).toEqual(['grant_type', 'service_ticket', 'service_url'])
    expect(form(init).get('grant_type')).toBe('https://connectapi.garmin.com/di-oauth2-service/oauth/grant/service_ticket')
    expect(form(init).get('service_ticket')).toBe(TICKET)
    expect(form(init).get('service_url')).toBe('https://sso.garmin.com/sso/embed')

    expect(session).toEqual({ diToken: 'di-access', diRefreshToken: 'di-refresh', diClientId: GARMIN_DI_CLIENT_IDS[0] })
    expect(expiresAt.getTime()).toBeGreaterThanOrEqual(before + 3600_000)
    expect(expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 3600_000)
  })

  it('moves on to the next client id when the first one refuses the ticket', async () => {
    const f = fakeFetch((n) => (n === 0 ? json({ error: 'invalid_client' }, 401) : json({ access_token: 'di-access', refresh_token: 'di-refresh', expires_in: 60 })))
    const { session } = await exchangeTicket({ region: 'intl', ticket: TICKET, fetchImpl: f })

    expect(f).toHaveBeenCalledTimes(2)
    expect(new Headers(f.mock.calls[1][1]?.headers).get('authorization')).toBe(basic(GARMIN_DI_CLIENT_IDS[1]))
    expect(session.diClientId).toBe(GARMIN_DI_CLIENT_IDS[1])
  })

  it('moves on to the next client id when one answers 400, which is how invalid_grant comes back', async () => {
    const f = fakeFetch((n) => (n === 0 ? json({ error: 'invalid_grant' }, 400) : json({ access_token: 'di-access', refresh_token: 'di-refresh', expires_in: 60 })))
    const { session } = await exchangeTicket({ region: 'intl', ticket: TICKET, fetchImpl: f })

    expect(f).toHaveBeenCalledTimes(2)
    expect(new Headers(f.mock.calls[1][1]?.headers).get('authorization')).toBe(basic(GARMIN_DI_CLIENT_IDS[1]))
    expect(session.diClientId).toBe(GARMIN_DI_CLIENT_IDS[1])
  })

  it.each([400, 401, 403])('refuses a ticket no client id accepts (%i), without repeating the ticket', async (status) => {
    const f = fakeFetch(() => json({ error: 'invalid_grant' }, status))
    const e = await refusal(() => exchangeTicket({ region: 'intl', ticket: TICKET, fetchImpl: f }))

    expect(e).toMatchObject({ status: 401, code: 'garmin_ticket_rejected' })
    expect(f).toHaveBeenCalledTimes(GARMIN_DI_CLIENT_IDS.length) // one request per client id, and not one more
    expect(JSON.stringify([e.message, e.details])).not.toContain(TICKET)
  })

  it('gives up after one request when Garmin is down', async () => {
    const f = fakeFetch(() => json({ error: 'server_error' }, 500))
    const e = await refusal(() => exchangeTicket({ region: 'intl', ticket: TICKET, fetchImpl: f }))

    expect(e).toMatchObject({ status: 502, code: 'garmin_token_unavailable' })
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('gives up after one request when Garmin does not answer at all', async () => {
    const f = fakeFetch(() => {
      throw new TypeError('fetch failed')
    })
    const e = await refusal(() => exchangeTicket({ region: 'intl', ticket: TICKET, fetchImpl: f }))

    expect(e).toMatchObject({ status: 502, code: 'garmin_token_unavailable' })
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('refuses a 2xx that carries no token pair', async () => {
    const f = fakeFetch(() => json({ token_type: 'Bearer' }))
    const e = await refusal(() => exchangeTicket({ region: 'intl', ticket: TICKET, fetchImpl: f }))

    expect(e).toMatchObject({ status: 502, code: 'garmin_token_unavailable' })
    expect(f).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['an empty access token', { access_token: '', refresh_token: 'di-refresh', expires_in: 3600 }],
    ['an empty refresh token', { access_token: 'di-access', refresh_token: '', expires_in: 3600 }],
  ])('refuses a 2xx that carries %s', async (_why, body) => {
    const f = fakeFetch(() => json(body))
    const e = await refusal(() => exchangeTicket({ region: 'intl', ticket: TICKET, fetchImpl: f }))

    expect(e).toMatchObject({ status: 502, code: 'garmin_token_unavailable' })
    expect(f).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['no expires_in at all', undefined],
    ['an expires_in that is not a number', '3600'],
    ['an expires_in that is null', null],
  ])('takes the expiry out of the token when the answer carries %s', async (_why, expiresIn) => {
    const token = accessToken(1_800_000_000)
    const f = fakeFetch(() => json({ access_token: token, refresh_token: 'di-refresh', expires_in: expiresIn }))
    const { session, expiresAt } = await exchangeTicket({ region: 'intl', ticket: TICKET, fetchImpl: f })

    expect(session.diToken).toBe(token)
    expect(expiresAt).toEqual(new Date(1_800_000_000 * 1000))
  })

  it('refuses a pair that carries no expiry anywhere', async () => {
    const f = fakeFetch(() => json({ access_token: 'di-access', refresh_token: 'di-refresh' }))
    const e = await refusal(() => exchangeTicket({ region: 'intl', ticket: TICKET, fetchImpl: f }))

    expect(e).toMatchObject({ status: 502, code: 'garmin_token_unavailable' })
    expect(f).toHaveBeenCalledTimes(1)
  })

  it('never hands back a date that is not a date', async () => {
    const absurd = [1e300, Number.MAX_VALUE, Number.MAX_SAFE_INTEGER]

    // an expires_in past the end of the calendar is not an expiry: the token's own exp is used instead
    for (const expiresIn of absurd) {
      const f = fakeFetch(() => json({ access_token: accessToken(1_800_000_000), refresh_token: 'di-refresh', expires_in: expiresIn }))
      const { expiresAt } = await exchangeTicket({ region: 'intl', ticket: TICKET, fetchImpl: f })
      expect(expiresAt, String(expiresIn)).toEqual(new Date(1_800_000_000 * 1000))
      expect(Number.isNaN(expiresAt.getTime())).toBe(false)
    }

    // and with nothing to fall back on, the pair is refused rather than kept with an invalid date
    for (const expiresIn of absurd) {
      const f = fakeFetch(() => json({ access_token: 'di-access', refresh_token: 'di-refresh', expires_in: expiresIn }))
      const e = await refusal(() => exchangeTicket({ region: 'intl', ticket: TICKET, fetchImpl: f }))
      expect(e, String(expiresIn)).toMatchObject({ status: 502, code: 'garmin_token_unavailable' })
    }
  })
})

describe('refreshSession', () => {
  const stored: GarminSession = { diToken: 'old-access', diRefreshToken: 'old-refresh', diClientId: GARMIN_DI_CLIENT_IDS[2] }

  it('posts the refresh token once and keeps the rotated pair', async () => {
    const f = fakeFetch(() => json({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 7200 }))
    const before = Date.now()
    const { session, expiresAt } = await refreshSession({ region: 'intl', session: stored, fetchImpl: f })

    expect(f).toHaveBeenCalledTimes(1)
    const [input, init] = f.mock.calls[0]
    expect(String(input)).toBe(TOKEN_URL)
    expect(init?.method).toBe('POST')
    expect([...form(init).keys()]).toEqual(['grant_type', 'refresh_token', 'client_id'])
    expect(form(init).get('grant_type')).toBe('refresh_token')
    expect(form(init).get('refresh_token')).toBe('old-refresh')
    expect(form(init).get('client_id')).toBe(stored.diClientId)

    expect(session).toEqual({ diToken: 'new-access', diRefreshToken: 'new-refresh', diClientId: stored.diClientId })
    expect(expiresAt.getTime()).toBeGreaterThanOrEqual(before + 7200_000)
    expect(expiresAt.getTime()).toBeLessThanOrEqual(Date.now() + 7200_000)
  })

  it.each([400, 401, 403])('refuses a session Garmin no longer accepts (%i), without repeating the token', async (status) => {
    const f = fakeFetch(() => json({ error: 'invalid_grant' }, status))
    const e = await refusal(() => refreshSession({ region: 'intl', session: stored, fetchImpl: f }))

    expect(e).toMatchObject({ status: 401, code: 'garmin_session_rejected' })
    expect(f).toHaveBeenCalledTimes(1)
    expect(JSON.stringify([e.message, e.details])).not.toContain('old-refresh')
  })

  it('gives up after one request when Garmin is down', async () => {
    const f = fakeFetch(() => json({ error: 'server_error' }, 500))
    const e = await refusal(() => refreshSession({ region: 'intl', session: stored, fetchImpl: f }))

    expect(e).toMatchObject({ status: 502, code: 'garmin_token_unavailable' })
    expect(f).toHaveBeenCalledTimes(1)
  })
})

describe('tokenExpiry', () => {
  it('reads exp out of the payload without checking the signature', () => {
    expect(tokenExpiry(jwt({ alg: 'HS256', typ: 'JWT' }, { exp: 1_800_000_000 }))).toEqual(new Date(1_800_000_000 * 1000))
    expect(tokenExpiry(jwt({ alg: 'RS256' }, { exp: 1_700_000_000, sub: 'someone' }, 'bm90LWEtc2lnbmF0dXJl'))).toEqual(new Date(1_700_000_000 * 1000))
  })

  it('has no expiry for an unsigned token', () => {
    expect(tokenExpiry(jwt({ alg: 'none', typ: 'JWT' }, { exp: 1_800_000_000 }, 'eA'))).toBeNull()
  })

  it('has no expiry for a token it cannot read, or one that carries no exp', () => {
    const unreadable = ['', 'not-a-jwt', 'a.b', 'a.b.c.d', `${b64({ alg: 'HS256' })}.${Buffer.from('not json', 'utf8').toString('base64url')}.c2ln`, jwt({ alg: 'HS256' }, { sub: 'someone' })]
    for (const token of unreadable) expect(tokenExpiry(token), token).toBeNull()
  })

  it('has no expiry for an exp that is no real date', () => {
    for (const exp of [1e300, Number.MAX_VALUE, 1e20]) expect(tokenExpiry(jwt({ alg: 'HS256' }, { exp })), String(exp)).toBeNull()
  })
})
