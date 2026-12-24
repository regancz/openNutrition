// The Garmin session is kept sealed in garmin_links.session_cipher. AES-256-GCM with a server-wide key
// created once in app_config (no environment variable to set up), so a database dump alone gives no tokens.
// The seal is bound to the account it was made for, so a cipher copied from one row into another does not open.
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { createDb, type Db } from '@/db'
import { appConfig } from '@/db/schema'
import { GarminSecretError, garminSecret, openSession, sealSession, type GarminSession } from '@/modules/integration/garmin/session'

const secret = randomBytes(32)
const session: GarminSession = { diToken: 'di-token-value', diRefreshToken: 'di-refresh-value', diClientId: 'di-client-id' }
const USER = '0f7a1b2c-3d4e-5f60-8791-a2b3c4d5e6f7'
const OTHER_USER = '9a8b7c6d-5e4f-3021-8192-a3b4c5d6e7f8'

describe('sealed session', () => {
  it('opens what it sealed', () => {
    expect(openSession(secret, sealSession(secret, session, USER), USER)).toEqual(session)
  })

  it('refuses a ciphertext with one byte flipped', () => {
    const raw = Buffer.from(sealSession(secret, session, USER), 'base64')
    raw[raw.length - 1] ^= 0x01
    expect(() => openSession(secret, raw.toString('base64'), USER)).toThrow()
  })

  it('refuses another 32-byte secret', () => {
    expect(() => openSession(randomBytes(32), sealSession(secret, session, USER), USER)).toThrow()
  })

  it('refuses a seal copied from another account, and says nothing of what it holds', () => {
    const copied = sealSession(secret, session, USER)
    expect(() => openSession(secret, copied, OTHER_USER)).toThrow('The stored Garmin session could not be opened')
    expect(() => openSession(secret, copied, '')).toThrow()
  })

  it('refuses a cipher that is too short to hold an iv, a tag and a body', () => {
    const truncated = [
      '',
      Buffer.alloc(10).toString('base64'), // fewer bytes than iv (12) + tag (16)
      Buffer.alloc(28).toString('base64'), // iv and tag, and not one byte of body
    ]
    for (const cipher of truncated) expect(() => openSession(secret, cipher, USER), JSON.stringify(cipher)).toThrow('The stored Garmin session could not be opened')
  })

  it('refuses to seal anything that is not a session', () => {
    const broken: unknown[] = [
      { ...session, diToken: '' },
      { ...session, diRefreshToken: '' },
      { ...session, diClientId: '' },
      { ...session, diToken: 42 },
      { diToken: session.diToken, diRefreshToken: session.diRefreshToken },
      null,
      undefined,
      'di-token-value',
    ]
    for (const s of broken) expect(() => sealSession(secret, s as GarminSession, USER), JSON.stringify(s) ?? 'undefined').toThrow(/needs a token/)
    expect(() => sealSession(secret, session, '')).toThrow(/needs a token/)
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

  it('refuses a stored value that is not a 32-byte key, by name', async () => {
    for (const bad of ['', 'not-a-key', Buffer.alloc(31).toString('base64'), Buffer.alloc(64).toString('base64'), 32]) {
      await h.db.update(appConfig).set({ value: bad }).where(eq(appConfig.key, 'garmin-secret'))
      await expect(garminSecret(h.db), JSON.stringify(bad)).rejects.toThrow(GarminSecretError)
      await expect(garminSecret(h.db)).rejects.toMatchObject({ name: 'GarminSecretError', message: expect.stringContaining('32-byte') })
    }

    // put a usable key back, so nothing after this sees the broken one
    await h.db.update(appConfig).set({ value: randomBytes(32).toString('base64') }).where(eq(appConfig.key, 'garmin-secret'))
    expect(await garminSecret(h.db)).toHaveLength(32)
  })

  it('refuses to hand out a key that is not in app_config', async () => {
    // a database that reads nothing and keeps nothing: the insert-then-read race gone wrong
    const silent = {
      select: () => ({ from: () => ({ where: () => Promise.resolve([]) }) }),
      insert: () => ({ values: () => ({ onConflictDoNothing: () => Promise.resolve(undefined) }) }),
    } as unknown as Db

    await expect(garminSecret(silent)).rejects.toThrow(GarminSecretError)
    await expect(garminSecret(silent)).rejects.toThrow(/could not be created/)
  })
})
