import { randomBytes, scrypt as scryptCallback, timingSafeEqual, createHash } from 'node:crypto'
import { promisify } from 'node:util'

const scrypt = promisify(scryptCallback)
const keyLength = 64

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(32)
  const hash = await scrypt(password, salt, keyLength) as Buffer
  return `scrypt:${salt.toString('hex')}:${hash.toString('hex')}`
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const [algorithm, saltHex, hashHex] = encoded.split(':')
  if (algorithm !== 'scrypt' || !saltHex || !hashHex) return false
  const expected = Buffer.from(hashHex, 'hex')
  if (expected.length !== keyLength) return false
  const actual = await scrypt(password, Buffer.from(saltHex, 'hex'), keyLength) as Buffer
  return timingSafeEqual(actual, expected)
}

export function newSessionToken(): string { return randomBytes(32).toString('base64url') }
export function tokenHash(token: string): string { return createHash('sha256').update(token).digest('hex') }
