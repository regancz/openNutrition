// The Garmin session is kept sealed in garmin_links.session_cipher. AES-256-GCM with a server-wide key
// created once in app_config (no environment variable to set up), so a database dump alone gives no tokens.
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { createDb } from '@/db'
import { appConfig } from '@/db/schema'
import { garminSecret, openSession, sealSession, type GarminSession } from '@/modules/integration/garmin/session'

const secret = randomBytes(32)
const session: GarminSession = { diToken: 'di-token-value', diRefreshToken: 'di-refresh-value', diClientId: 'di-client-id' }

describe('sealed session', () => {
  it('opens what it sealed', () => {
    expect(openSession(secret, sealSession(secret, session))).toEqual(session)
  })

  it('refuses a ciphertext with one byte flipped', () => {
    const raw = Buffer.from(sealSession(secret, session), 'base64')
    raw[raw.length - 1] ^= 0x01
    expect(() => openSession(secret, raw.toString('base64'))).toThrow()
  })

  it('refuses another 32-byte secret', () => {
    expect(() => openSession(randomBytes(32), sealSession(secret, session))).toThrow()
  })
})

describe('server secret', () => {
  let h: Awaited<ReturnType<typeof createDb>>
  beforeAll(async () => {
    h = await createDb('pglite:memory')
  })
  afterAll(() => h.close())

  it('is 32 bytes, kept in app_config, and the same on the next call', async () => {
    const first = await garminSecret(h.db)
    expect(first).toBeInstanceOf(Buffer)
    expect(first).toHaveLength(32)

    const [row] = await h.db.select().from(appConfig).where(eq(appConfig.key, 'garmin-secret'))
    expect(Buffer.from(String(row.value), 'base64')).toEqual(first)

    expect(await garminSecret(h.db)).toEqual(first)
  })
})
