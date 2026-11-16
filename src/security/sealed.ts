import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto'

function key(secret: string): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, 'entretenimiento-refugio', 'webgun-credentials-v1', 32))
}

export function seal(plainText: string, secret: string): string {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(secret), nonce)
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()])
  return `v1.${nonce.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`
}

export function unseal(value: string, secret: string): string {
  const parts = value.split('.')
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('Mensaje cifrado inválido')
  const nonce = Buffer.from(parts[1], 'base64url')
  const tag = Buffer.from(parts[2], 'base64url')
  if (nonce.length !== 12 || tag.length !== 16) throw new Error('Mensaje cifrado inválido')
  const decipher = createDecipheriv('aes-256-gcm', key(secret), nonce)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(Buffer.from(parts[3], 'base64url')), decipher.final()]).toString('utf8')
}
