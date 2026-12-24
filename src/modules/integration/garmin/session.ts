// The Garmin session, sealed for the database.
//
// A session is the trio of values a signed-in Garmin client carries. It is stored in
// garmin_links.session_cipher as AES-256-GCM: base64 of iv (12 bytes) | authTag (16 bytes) | ciphertext.
// The key is 32 random bytes the server creates for itself once and keeps in app_config, so a fresh
// server needs no setup. That key is in the same database as the seals it opens, so it is a secret
// like any other and has to be treated like a password: a dump of garmin_links on its own gives no
// tokens, and a seal copied into another account's row does not open, but whoever holds the key can
// open every seal. Each seal is bound to the account it was made for: the user id goes in as
// additional authenticated data. Nothing here ever logs, returns or quotes a token: opening a seal
// that was tampered with, or with the wrong key, fails with one plain message that says no more than
// that.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import type { Db } from '@/db'
import { appConfig } from '@/db/schema'

export interface GarminSession {
  diToken: string
  diRefreshToken: string
  diClientId: string
}

const ALGORITHM = 'aes-256-gcm'
const KEY_BYTES = 32
const IV_BYTES = 12
const TAG_BYTES = 16
const SECRET_KEY = 'garmin-secret'
const UNREADABLE = 'The stored Garmin session could not be opened'
const UNSEALABLE = 'A Garmin session needs a token, a refresh token, a client id and the account it belongs to'

/** The server key is not usable: app_config holds something that is not 32 bytes, or holds nothing at all. */
export class GarminSecretError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GarminSecretError'
  }
}

/** A session is three non-empty strings: a token, a refresh token and a client id. */
function complete(s: unknown): s is GarminSession {
  if (typeof s !== 'object' || s === null) return false
  const { diToken, diRefreshToken, diClientId } = s as Partial<Record<keyof GarminSession, unknown>>
  return [diToken, diRefreshToken, diClientId].every((v) => typeof v === 'string' && v.length > 0)
}

/**
 * The key out of an app_config value: base64, and exactly 32 bytes. Anything else is refused here,
 * with a message that says what is wrong, rather than later as node's opaque `Invalid key length`.
 */
function secretFrom(value: unknown): Buffer {
  const bytes = typeof value === 'string' ? Buffer.from(value, 'base64') : Buffer.alloc(0)
  if (bytes.length !== KEY_BYTES) throw new GarminSecretError(`app_config.${SECRET_KEY} does not hold a ${KEY_BYTES}-byte key`)
  return bytes
}

/**
 * The server-wide key the sessions are sealed with: read from app_config, created (32 random bytes,
 * base64) when there is none yet. A second process racing the first loses the insert and reads the
 * winner's key, so every process ends up with the same one. A key that is not in app_config is never
 * handed out: sessions sealed with it could not be opened after a restart, and nothing would say why.
 */
export async function garminSecret(db: Db): Promise<Buffer> {
  const [row] = await db.select().from(appConfig).where(eq(appConfig.key, SECRET_KEY))
  if (row) return secretFrom(row.value)
  const secret = randomBytes(KEY_BYTES)
  await db.insert(appConfig).values({ key: SECRET_KEY, value: secret.toString('base64') }).onConflictDoNothing()
  const [again] = await db.select().from(appConfig).where(eq(appConfig.key, SECRET_KEY))
  if (!again) throw new GarminSecretError(`app_config.${SECRET_KEY} could not be created`)
  return secretFrom(again.value)
}

/**
 * Seal a session for one account. The user id is the additional authenticated data, so the seal only
 * opens for the row it was made for. Refuses anything that is not a session.
 */
export function sealSession(secret: Buffer, s: GarminSession, userId: string): string {
  if (!complete(s) || typeof userId !== 'string' || !userId) throw new Error(UNSEALABLE)
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv(ALGORITHM, secret, iv)
  cipher.setAAD(Buffer.from(userId, 'utf8'))
  const body = Buffer.concat([cipher.update(JSON.stringify(s), 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')
}

/** Throws when the seal was tampered with, or made for another account, or with a key that is not the one it was sealed with. */
export function openSession(secret: Buffer, cipher: string, userId: string): GarminSession {
  const raw = Buffer.from(cipher, 'base64')
  const iv = raw.subarray(0, IV_BYTES)
  const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES)
  const body = raw.subarray(IV_BYTES + TAG_BYTES)
  if (!body.length || typeof userId !== 'string' || !userId) throw new Error(UNREADABLE)
  try {
    const decipher = createDecipheriv(ALGORITHM, secret, iv)
    decipher.setAAD(Buffer.from(userId, 'utf8'))
    decipher.setAuthTag(tag)
    const s = JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8')) as GarminSession
    if (!complete(s)) throw new Error(UNREADABLE)
    return { diToken: s.diToken, diRefreshToken: s.diRefreshToken, diClientId: s.diClientId }
  } catch {
    // the cipher's own message could quote what it tried to read: say only that it did not open
    throw new Error(UNREADABLE)
  }
}
