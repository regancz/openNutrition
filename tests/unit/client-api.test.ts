// A 401 from the API ends the session and sends the person to the login page, except when it is
// Garmin's own "sign in again" refusal (a ticket or a session Garmin no longer takes): that one has
// to stay on the settings page, which says what to do about it and must not lose a pasted ticket.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, api } from '@/lib/client/api'

let events: string[] = []

/** A refusal as server/http.ts answers it, and the window the client dispatches on. */
function answering(status: number, code: string) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code, message: 'refused' } }), { status, headers: { 'content-type': 'application/json' } })))
}

beforeEach(() => {
  events = []
  vi.stubGlobal('window', { dispatchEvent: (e: { type: string }) => void events.push(e.type) })
  vi.stubGlobal('CustomEvent', class {
    constructor(public type: string) {}
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('a 401 from the API', () => {
  it('keeps the person where they are for a Garmin refusal', async () => {
    answering(401, 'garmin_reauth')
    await expect(api('/api/v1/integration/garmin/sync', { method: 'POST' })).rejects.toMatchObject({ status: 401, code: 'garmin_reauth' })
    expect(events).toEqual([])
  })
  it('still ends the session for any other 401', async () => {
    answering(401, 'unauthenticated')
    await expect(api('/api/v1/me')).rejects.toBeInstanceOf(ApiError)
    expect(events).toEqual(['on:unauthenticated'])
  })
})
