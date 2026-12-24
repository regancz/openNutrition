// The Garmin session, sealed for the database.
//
// A session is the trio of values a signed-in Garmin client carries. It is stored in
// garmin_links.session_cipher as AES-256-GCM: base64 of iv (12 bytes) | authTag (16 bytes) | ciphertext.
// The key is 32 random bytes the server creates for itself once and keeps in app_config, so a fresh
// server needs no setup and a database dump alone gives no tokens. Nothing here ever logs, returns or
// quotes a token: opening a seal that was tampered with, or with the wrong key, fails with one plain
// message that says no more than that.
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

/**
 * The server-wide key the sessions are sealed with: read from app_config, created (32 random bytes,
 * base64) when there is none yet. A second process racing the first loses the insert and reads the
 * winner's key, so every process ends up with the same one.
 */
export async function garminSecret(db: Db): Promise<Buffer> {
  const [row] = await db.select().from(appConfig).where(eq(appConfig.key, SECRET_KEY))
  if (row) return Buffer.from(String(row.value), 'base64')
  const secret = randomBytes(KEY_BYTES)
  await db.insert(appConfig).values({ key: SECRET_KEY, value: secret.toString('base64') }).onConflictDoNothing()
  const [again] = await db.select().from(appConfig).where(eq(appConfig.key, SECRET_KEY))
  return again ? Buffer.from(String(again.value), 'base64') : secret
}

export function sealSession(secret: Buffer, s: GarminSession): string {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv(ALGORITHM, secret, iv)
  const body = Buffer.concat([cipher.update(JSON.stringify(s), 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64')
}

/** Throws when the seal was tampered with or the key is not the one it was sealed with. */
export function openSession(secret: Buffer, cipher: string): GarminSession {
  const raw = Buffer.from(cipher, 'base64')
  const iv = raw.subarray(0, IV_BYTES)
  const tag = raw.subarray(IV_BYTES, IV_BYTES + TAG_BYTES)
  const body = raw.subarray(IV_BYTES + TAG_BYTES)
  if (!body.length) throw new Error(UNREADABLE)
  try {
    const decipher = createDecipheriv(ALGORITHM, secret, iv)
    decipher.setAuthTag(tag)
    const s = JSON.parse(Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8')) as GarminSession
    if (typeof s?.diToken !== 'string' || typeof s?.diRefreshToken !== 'string' || typeof s?.diClientId !== 'string') throw new Error(UNREADABLE)
    return { diToken: s.diToken, diRefreshToken: s.diRefreshToken, diClientId: s.diClientId }
  } catch {
    // the cipher's own message could quote what it tried to read: say only that it did not open
    throw new Error(UNREADABLE)
  }
}
