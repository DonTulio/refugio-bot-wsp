import { amountsIn } from '../agent/intent.js'

export function latestRechargeAmount(text: string): number | null {
  const lines = text.split(/\r?\n/).map(line => line.trim())
    .filter(line => !!line && !/^(?:>|["“]|reenviado\s*:|ejemplo\s*:|cita\s*:)/i.test(line))
  for (const line of lines.reverse()) {
    const bankDetails = /\b(?:cuenta|banco|rut|usuario|clave)\b/i.test(line)
    const hasMoneyCue = /\$|\b(?:clp|peso|monto|mil|mio|lucas?|recarg|carg|transfer)\w*/i.test(line)
    if (bankDetails && !hasMoneyCue) continue
    const currency = [...line.matchAll(/\$\s*(\d{1,3}(?:[.,]\d{3})+|\d{1,8})/g)]
    const values = bankDetails && currency.length ? amountsIn(currency.at(-1)![0]) : amountsIn(line)
    if (values.length > 1 && !/\b(?:perd[oó]n|corrij|correcci[oó]n|quise decir|en realidad|mejor|son)\b/i.test(line)) return null
    const value = values.at(-1)
    if (value && value <= 99_999_999) return value
    const small = line.match(/^\$?(\d{1,3})$/)
    if (small) return Number(small[1])
  }
  return null
}

export function soundsLikeRechargeCorrection(text: string): boolean {
  const value = text.trim()
  return /^\$?\d[\d.,\s]*(?:mil|mio|lucas?|k)?$/i.test(value) ||
    /\b(?:recarg|carg|transfer|monto|corrij|correcci[oó]n|perd[oó]n|quise decir|en realidad|son)\w*/i.test(value)
}

export function soundsLikeAmountReply(text: string): boolean {
  const value = text.trim()
  return /^(?:monto(?: de)?\s+)?\$?\d[\d.,\s]*(?:mil|mio|lucas?|k)?$/i.test(value) ||
    /^(?:quiero |deseo )?(?:retirar|sacar|cobrar)\b.*$/i.test(value)
}

// Si el cliente cambió el monto después del aviso, el admin debe responder al último aviso
// o aprobar escribiendo él mismo el monto (en la recarga manda el monto del admin).
export function updatedRechargeDecisionAllowed(update: { status: string; remoteMessageId: string | null } | undefined,
  quotedMessageId: string | null, decision: 'approve' | 'reject', replyAmount: number | null): boolean {
  if (!update) return true
  const repliedToLatest = update.status === 'sent' && !!update.remoteMessageId && quotedMessageId === update.remoteMessageId
  return repliedToLatest || (decision === 'approve' && replyAmount !== null)
}

export function correctedProofDecisionAllowed(update: { status: string; remoteMessageId: string | null } | undefined,
  quotedMessageId: string | null): boolean {
  return !update || update.status === 'sent' && !!update.remoteMessageId && quotedMessageId === update.remoteMessageId
}
