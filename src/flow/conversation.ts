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

// Reenvío del enlace de acceso: mucha gente borra el chat y pierde el enlace del alta.
export const ACCESS_RESEND_MS = 3 * 60 * 60 * 1000

export function asksForAccess(text: string): boolean {
  const value = text.toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  return /\b(?:link|enlace|acceso|acceder|entrar|entro|ingresar|ingreso|iniciar sesion|login|url|pagina|direccion)\b/.test(value)
}

export function mentionsPlaying(text: string): boolean {
  return /\bjugar\b/i.test(text)
}

// Al saludar el enlace se reenvía como máximo una vez cada pocas horas; si lo pide, siempre.
export function accessLinkDue(lastSentAt: Date | null | undefined, now: Date): boolean {
  return !lastSentAt || now.getTime() - lastSentAt.getTime() >= ACCESS_RESEND_MS
}

// Nombre o apodo declarado por el cliente. No se valida contra nada: solo se limpia.
export function customerNameFrom(text: string): string | null {
  let value = text.replace(/\s+/g, ' ').trim()
  value = value.replace(/^(?:¡?hola[,!.\s]*)?(?:me llamo|mi nombre es|mi apodo es|soy|me dicen|d[ií]me|ll[aá]mame)\s+/i, '')
  value = value.replace(/[.!¡¿?,;:]+$/, '').trim()
  if (!value || value.length > 60 || /[<>{}[\]\\]|https?:\/\/|www\./i.test(value) || /\d{5,}/.test(value)) return null
  return value
}
