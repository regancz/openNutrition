// What the Garmin settings section says about a refusal: the reasons a person can act on, and the
// shared error text for anything else. The mapping is pure, so it is checked without a browser.
import { describe, expect, it } from 'vitest'
import { translator } from '@/i18n'
import en from '@/i18n/en'
import { ApiError } from '@/lib/client/api'
import { refusal } from '@/app/(app)/settings/GarminSection'

const t = translator('en')

describe('a refusal from the Garmin routes', () => {
  it('says the pasted ticket is not one', () => {
    expect(refusal(new ApiError(400, 'garmin_bad_ticket', 'That is not a Garmin sign-in ticket'), t)).toBe(en['gm.error.ticket'])
  })
  it('says the account is busy while a sync or a connect holds it, and while it is being unlinked', () => {
    expect(refusal(new ApiError(409, 'garmin_sync_running', 'A Garmin sync or connect is already running for this account'), t)).toBe(en['gm.error.busy'])
    expect(refusal(new ApiError(409, 'garmin_sync_cancelled', 'This account is being unlinked'), t)).toBe(en['gm.error.busy'])
  })
  it('says the session has to be renewed', () => {
    expect(refusal(new ApiError(401, 'garmin_reauth', 'Garmin needs you to sign in again'), t)).toBe(en['gm.error.session'])
  })
  it('leaves anything it does not know to the shared error text', () => {
    expect(refusal(new ApiError(500, 'internal', 'Something went wrong'), t)).toBe(en['common.error'])
  })
})
