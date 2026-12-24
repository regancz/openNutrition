// Garmin's sign-in hand-off. The user signs in on Garmin's own page and comes back with a one-time
// service ticket in the address; this module turns that ticket into the DI token pair a signed-in
// Garmin client carries, and later turns the refresh token into a fresh pair. Nothing here touches
// the database, and a ticket or a token is never logged, quoted or returned: every failure is one
// plain refusal that says no more than which step refused.
import { HttpError } from '@/server/http'
import type { GarminSession } from './session'

export type GarminRegion = 'intl' | 'cn'

/**
 * Where each region lives. `cn` is the same service on garmin.cn; whether a `cn` account may be
 * connected at all is decided by the caller, this only builds its addresses.
 */
export const GARMIN_HOSTS: Record<GarminRegion, { sso: string; diauth: string; connectapi: string; grantType: string; serviceUrl: string }> = {
  intl: {
    sso: 'https://sso.garmin.com',
    diauth: 'https://diauth.garmin.com',
    connectapi: 'https://connectapi.garmin.com',
    grantType: 'https://connectapi.garmin.com/di-oauth2-service/oauth/grant/service_ticket',
    serviceUrl: 'https://sso.garmin.com/sso/embed',
  },
  cn: {
    sso: 'https://sso.garmin.cn',
    diauth: 'https://diauth.garmin.cn',
    connectapi: 'https://connectapi.garmin.cn',
    grantType: 'https://connectapi.garmin.cn/di-oauth2-service/oauth/grant/service_ticket',
    serviceUrl: 'https://sso.garmin.cn/sso/embed',
  },
}

/** The client ids Garmin's own phone apps sign in with, newest first: a ticket is only good for one of them. */
export const GARMIN_DI_CLIENT_IDS = ['GARMIN_CONNECT_MOBILE_ANDROID_DI_2025Q2', 'GARMIN_CONNECT_MOBILE_ANDROID_DI_2024Q4', 'GARMIN_CONNECT_MOBILE_ANDROID_DI', 'GARMIN_CONNECT_MOBILE_IOS_DI']

const TOKEN_PATH = '/di-oauth2-service/oauth/token'
const TIMEOUT = 10_000
const TICKET = /^ST-[A-Za-z0-9._~-]+$/
const TICKET_MAX = 2048
const BASE64URL = /^[A-Za-z0-9_-]+$/
const SSO_HOSTS = new Set(Object.values(GARMIN_HOSTS).map((h) => new URL(h.sso).host))

const badTicket = () => new HttpError(400, 'garmin_bad_ticket', 'That is not a Garmin sign-in ticket')
const unavailable = () => new HttpError(502, 'garmin_token_unavailable', 'Garmin handed out no token')
const rejected = () => new HttpError(401, 'garmin_session_rejected', 'Garmin no longer accepts this session')

/** A moment a caller can hand on: null when the milliseconds are not a real date. */
function moment(ms: number): Date | null {
  const at = new Date(ms)
  return Number.isNaN(at.getTime()) ? null : at
}

/** Where the user signs in: Garmin's own page, in the embed widget its phone apps use. */
export function signInUrl(region: GarminRegion): string {
  const sso = GARMIN_HOSTS[region].sso
  const embed = `${sso}/sso/embed`
  return `${sso}/sso/signin?id=gauth-widget&embedWidget=true&gauthHost=${sso}/sso&service=${embed}&source=${embed}&redirectAfterAccountLoginUrl=${embed}&redirectAfterAccountCreationUrl=${embed}`
}

/**
 * The ticket the user pasted: the ticket itself, or the address Garmin sent the browser back to.
 * That address has to be one of Garmin's own sign-in hosts (intl or cn, this takes no region) over
 * https, since a ticket is a bearer secret and anything else is somebody else's page asking us to
 * spend it. Surrounding whitespace is not part of what the user meant to paste, so it is dropped
 * before anything is decided.
 */
export function extractTicket(input: string): string {
  let ticket = input.trim()
  if (!ticket.startsWith('ST-')) {
    let url: URL
    try {
      url = new URL(ticket)
    } catch {
      throw badTicket()
    }
    if (url.protocol !== 'https:' || !SSO_HOSTS.has(url.host)) throw badTicket()
    ticket = url.searchParams.get('ticket') ?? ''
  }
  if (ticket.length > TICKET_MAX || !TICKET.test(ticket)) throw badTicket()
  return ticket
}

/** One POST to Garmin's token endpoint. No answer at all is an upstream failure, never a refused ticket. */
async function ask(region: GarminRegion, diClientId: string, form: URLSearchParams, fetchImpl: typeof fetch): Promise<Response> {
  try {
    return await fetchImpl(`${GARMIN_HOSTS[region].diauth}${TOKEN_PATH}`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${Buffer.from(`${diClientId}:`, 'utf8').toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
      redirect: 'error', // the basic auth and the ticket must never follow a redirect to another host
      signal: AbortSignal.timeout(TIMEOUT),
    })
  } catch {
    throw unavailable()
  }
}

/** A token is only a token when it is a string with something in it: an empty one is no pair at all. */
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.length > 0

/**
 * The pair and its expiry out of a 2xx answer; anything else in there is no token at all. An empty
 * token is no token: it would only be refused later, by a module that owes its caller a typed
 * refusal rather than a plain error. `expires_in` is only seconds: when it is missing, or names no
 * real date, the token's own `exp` is the expiry, and a pair with no expiry anywhere is refused
 * rather than kept.
 */
async function readTokens(res: Response, diClientId: string): Promise<{ session: GarminSession; expiresAt: Date }> {
  let data: unknown
  try {
    data = await res.json()
  } catch {
    throw unavailable()
  }
  const answer = data as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown } | null
  const diToken = answer?.access_token
  const diRefreshToken = answer?.refresh_token
  if (!nonEmpty(diToken) || !nonEmpty(diRefreshToken)) throw unavailable()
  const expiresIn = answer?.expires_in
  const fromSeconds = typeof expiresIn === 'number' && Number.isFinite(expiresIn) ? moment(Date.now() + expiresIn * 1000) : null
  const expiresAt = fromSeconds ?? tokenExpiry(diToken)
  if (!expiresAt) throw unavailable()
  return { session: { diToken, diRefreshToken, diClientId }, expiresAt }
}

/**
 * The ticket for a token pair. Garmin issues a ticket to one of its client ids and does not say
 * which, so each id is tried once, in order, until one answers. A refusal (400/401/403: RFC 6749
 * answers `invalid_grant` with 400) moves on to the next id; an endpoint that is down (5xx) or silent
 * ends the call, because trying again would only hammer it.
 */
export async function exchangeTicket(o: { region: GarminRegion; ticket: string; fetchImpl?: typeof fetch }): Promise<{ session: GarminSession; expiresAt: Date }> {
  const { grantType, serviceUrl } = GARMIN_HOSTS[o.region]
  const fetchImpl = o.fetchImpl ?? fetch
  for (const diClientId of GARMIN_DI_CLIENT_IDS) {
    const res = await ask(o.region, diClientId, new URLSearchParams({ grant_type: grantType, service_ticket: o.ticket, service_url: serviceUrl }), fetchImpl)
    if (res.ok) return readTokens(res, diClientId) // the first 2xx is the answer, whatever it carries
    if (res.status !== 400 && res.status !== 401 && res.status !== 403) throw unavailable()
  }
  throw new HttpError(401, 'garmin_ticket_rejected', 'Garmin did not accept that sign-in ticket')
}

/**
 * A fresh pair for a session that is about to expire. One request: a refusal means the user signs in
 * again, and a 400 is a refusal (a revoked refresh token comes back as `invalid_grant`).
 */
export async function refreshSession(o: { region: GarminRegion; session: GarminSession; fetchImpl?: typeof fetch }): Promise<{ session: GarminSession; expiresAt: Date }> {
  const { diClientId, diRefreshToken } = o.session
  const form = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: diRefreshToken, client_id: diClientId })
  const res = await ask(o.region, diClientId, form, o.fetchImpl ?? fetch)
  if (res.status === 400 || res.status === 401 || res.status === 403) throw rejected()
  if (!res.ok) throw unavailable()
  return readTokens(res, diClientId)
}

/**
 * When a token expires, read out of its JWT payload. The signature is not checked: this only tells
 * the caller when to refresh, it never decides whether the token is to be trusted. An unsigned or
 * unreadable token has no expiry, and neither does one whose `exp` is no real date.
 */
export function tokenExpiry(jwt: string): Date | null {
  const parts = jwt.split('.')
  if (parts.length !== 3) return null
  const [header, payload, signature] = parts
  if (!BASE64URL.test(header) || !BASE64URL.test(payload) || !BASE64URL.test(signature)) return null
  try {
    const head = JSON.parse(Buffer.from(header, 'base64url').toString('utf8')) as { alg?: unknown } | null
    if (typeof head?.alg !== 'string' || head.alg.toLowerCase() === 'none') return null
    const body = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { exp?: unknown } | null
    return typeof body?.exp === 'number' && Number.isFinite(body.exp) ? moment(body.exp * 1000) : null
  } catch {
    return null
  }
}
