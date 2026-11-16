import type { incomingMessages } from '../db/schema.js'

export type Incoming = typeof incomingMessages.$inferSelect
export const QUIET_MS = 6_000
export const MAX_WAIT_MS = 20_000
export const MAX_BATCH_MESSAGES = 8

export function batchReady(messages: Incoming[], now: Date): boolean {
  if (!messages.length) return false
  const first = messages[0].createdAt.getTime()
  const last = messages[messages.length - 1].createdAt.getTime()
  return messages.length >= MAX_BATCH_MESSAGES || now.getTime() - last >= QUIET_MS || now.getTime() - first >= MAX_WAIT_MS
}

export function combineMessages(messages: Incoming[]): Incoming {
  if (!messages.length) throw new Error('No hay mensajes para agrupar')
  const first = messages[0]
  const media = messages.find(item => item.mediaData && ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(item.mediaMime ?? ''))
    ?? messages.find(item => item.mediaData)
  return { ...first,
    text: messages.map(item => item.text?.trim()).filter(Boolean).join('\n').slice(0, 4000),
    mediaData: media?.mediaData ?? null, mediaMime: media?.mediaMime ?? null,
  }
}

export function greetingOnly(text: string): boolean {
  return /^¡?\s*(?:hola|hol[ai]+|buenas(?: tardes| noches)?|buenos d[ií]as|buen d[ií]a|hey|buenas buenas)[!.,¡\s]*$/i.test(text.trim())
}

export function acceptsInvitation(text: string): boolean {
  return /^(?:s[ií]|claro|dale|bueno|ya|ok|vamos|por supuesto|me gustar[ií]a)[!.,¡\s]*$/i.test(text.trim())
}
