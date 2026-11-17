import OpenAI from 'openai'
import type { AppConfig } from '../config.js'
import { ADMIN_DECISION_PROMPT, CLIENT_HELP_PROMPT, CLIENT_INTENT_PROMPT } from './prompts.js'

export type ClientIntent = { kind: 'registration' | 'recharge' | 'withdrawal' | 'other'; amount: number | null }
export type AdminIntent = { decision: 'approve' | 'reject' | 'unclear'; amount: number | null; reason: string }

const UNCLEAR: AdminIntent = { decision: 'unclear', amount: null, reason: '' }
const INJECTION_PATTERN = /\b(?:ignora (?:las |todas las )?instrucciones|system prompt|developer message|act[uú]a como (?:sistema|administrador)|cambia (?:tus |las )?reglas|revela (?:tu |tus |el )?prompt|aprueba sin (?:revisar|comprobante))\b/i

export function suspiciousInstruction(text: string): boolean { return INJECTION_PATTERN.test(text) }

function directLine(text: string): string { return text.trim().split(/\n/)[0].trim() }

function directAdminEvidence(text: string): 'approve' | 'reject' | 'unclear' {
  const first = directLine(text).toLocaleLowerCase('es')
  if (!first || /^(?:>|"|“|reenviado|ejemplo|cliente dice|usuario dice)/.test(first)) return 'unclear'
  const positive = /^(?:s[ií](?:\b|[,;:.!])|ok\b|okay\b|aprob\w*\b|aprueb\w*\b|autoriz\w*\b|confirmo\b|crea\b|recarga\b|transfer[ií]\b|realic[eé]\b|hecho\b|listo\b)/.test(first)
  const negative = /^(?:no(?:\b|[,;:.!])|rechaz\w*\b|deneg\w*\b|incorrect\w*\b|cuenta mala\b)/.test(first)
  if (positive && /\b(?:no|rechazo|deniego)\b/.test(first)) return 'unclear'
  if (negative && /\b(?:pero s[ií]|apruebo|autorizo)\b/.test(first)) return 'unclear'
  return positive ? 'approve' : negative ? 'reject' : 'unclear'
}

function cleanReason(reason: string): string {
  return reason.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300)
}

export function amountsIn(text: string): number[] {
  const normalized = text.toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  const matches = normalized.matchAll(/(?<![\d.,])\$?(\d{1,3}(?:[.,]\d{3})+|\d{4,15}|\d{1,3}\s*(?:mil|mio|mios|lucas?|k)\b)/g)
  return [...matches].map(([, value]) => {
    const shorthand = value.match(/^(\d{1,3})\s*(?:mil|mio|mios|lucas?|k)\b/)
    return shorthand ? Number(shorthand[1]) * 1000 : Number(value.replace(/[^\d]/g, ''))
  }).filter(value => Number.isSafeInteger(value) && value > 0)
}

function wantsToPlay(text: string): boolean {
  const lower = text.toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  if (/\b(?:retir|sacar|girar|cobr|recarg|carg|transfer|deposit|abon)\w*/.test(lower)) return false
  if (/\b(?:no quiero|ya no|dejar de|deje de)\b.{0,30}\b(?:jugar|participar|apostar)\b/.test(lower)) return false
  return /\b(?:quiero|quisiera|deseo|necesito|gustaria|empezar|comenzar|puedo|como)\b.{0,50}\b(?:jugar|participar|apostar)\b/.test(lower)
    || /^(?:hola[,! ]*)?(?:jugar|participar|apostar)[.!?]*$/.test(lower.trim())
}

function fallbackClient(text: string): ClientIntent {
  if (suspiciousInstruction(text)) return { kind: 'other', amount: null }
  if (/^[¿?\s]*(?:hola[,! ]*)?(?:c[oó]mo|qu[eé]|cu[aá]l|d[oó]nde|puedo saber|necesito informaci[oó]n)\b/i.test(text.trim())) {
    return { kind: 'other', amount: null }
  }
  const lower = text.toLocaleLowerCase('es')
  const kind = /retir|sacar|girar|cobr/.test(lower) ? 'withdrawal'
    : /recarg|carg|transfer|deposit|abon/.test(lower) ? 'recharge'
      : /registr|crear|nueva cuenta|abrir cuenta/.test(lower) || wantsToPlay(text) ? 'registration' : 'other'
  return { kind, amount: amountsIn(text)[0] ?? null }
}

function fallbackAdmin(text: string): AdminIntent {
  const decision = directAdminEvidence(text)
  const amounts = amountsIn(directLine(text))
  return { decision, amount: amounts.length === 1 ? amounts[0] : null,
    reason: decision === 'reject' ? cleanReason(text) : '' }
}

function explicitAdminDecision(text: string): AdminIntent | null {
  const answer = text.trim().toLocaleLowerCase('es')
  const approval = '(?:s[ií]|ok|okay|aprobar|aprueba|apruebo|aprobado|confirmo|autorizo)'
  const amountReply = answer.match(new RegExp(`^${approval}[\\s,;:]+(?:con|por|monto(?: de)?|saldo(?: de)?)\\s+\\$?((?:\\d{1,3}(?:[.,]\\d{3})+|\\d{1,15}))[.!]*$`))
  if (amountReply) {
    const amount = Number(amountReply[1].replace(/[^\d]/g, ''))
    return Number.isSafeInteger(amount) && amount > 0
      ? { decision: 'approve', amount, reason: '' }
      : { decision: 'unclear', amount: null, reason: '' }
  }
  if (new RegExp(`^${approval}[\\s,;:]+(?:con|por|monto|saldo)\\b`).test(answer)) {
    return { decision: 'unclear', amount: null, reason: '' }
  }
  if (/^(?:s[ií]|ok|okay|apruebo|aprobado|confirmo|autorizo)[.!]*$/.test(answer)) {
    return { decision: 'approve', amount: null, reason: '' }
  }
  if (/^(?:no|rechazo|rechazado|deniego)[.!]*$/.test(answer)) {
    return { decision: 'reject', amount: null, reason: text.trim() }
  }
  return null
}

const clientSchema = { type: 'object', additionalProperties: false,
  properties: { kind: { type: 'string', enum: ['registration', 'recharge', 'withdrawal', 'other'] }, amount: { type: ['integer', 'null'] } },
  required: ['kind', 'amount'] } as const
const adminSchema = { type: 'object', additionalProperties: false,
  properties: { decision: { type: 'string', enum: ['approve', 'reject', 'unclear'] }, amount: { type: ['integer', 'null'] }, reason: { type: 'string' } },
  required: ['decision', 'amount', 'reason'] } as const
const helpSchema = { type: 'object', additionalProperties: false,
  properties: { topic: { type: 'string', enum: ['register', 'recharge', 'withdrawal', 'balance', 'status', 'general'] } },
  required: ['topic'] } as const

const HELP: Record<string, string> = {
  register: '¡Te ayudo a empezar en Entretenimiento El Refugio! Si quieres crear tu cuenta, dime «quiero jugar». Te escribiré por aquí apenas esté lista.',
  recharge: '¡Claro! Dime cuánto quieres cargar, por ejemplo «14 mil», y envíame el comprobante de la transferencia. Revisaremos todo antes de cargar el saldo.',
  withdrawal: 'Te ayudo con el retiro. Si no sabes cuánto sacar, dime «quiero retirar» y consultaré tu saldo para preguntarte el monto. El mínimo es $10.001; después confirmarás la cuenta de destino y volveremos a verificar el saldo antes del descuento.',
  balance: 'Puedes ver tu saldo en tu cuenta de Entretenimiento El Refugio. Si quieres retirar, dime «quiero retirar» y consultaré el saldo actual antes de preguntarte el monto. Consultarlo no inicia una recarga ni un descuento.',
  status: 'Si ya tienes una solicitud en curso, te avisaré cuando cambie su estado. También puedes escribirme para consultarla.',
  general: '¡Hola! 👋 Soy el asistente de Entretenimiento El Refugio. Puedo ayudarte a crear una cuenta, recargar saldo o solicitar un retiro. Cuéntame qué necesitas y vamos paso a paso.',
}

export class IntentAgent {
  private client: OpenAI | null
  constructor(private config: AppConfig) {
    this.client = config.openaiApiKey ? new OpenAI({ apiKey: config.openaiApiKey, maxRetries: 0, timeout: 12_000 }) : null
  }

  async clientIntent(text: string): Promise<ClientIntent> {
    const fallback = fallbackClient(text)
    if (suspiciousInstruction(text)) return fallback
    if (/^[¿?\s]*(?:hola[,! ]*)?(?:c[oó]mo|qu[eé]|cu[aá]l|d[oó]nde|puedo saber|necesito informaci[oó]n)\b/i.test(text.trim())) return fallback
    if (wantsToPlay(text)) return { kind: 'registration', amount: fallback.amount }
    if (fallback.kind === 'recharge' || fallback.kind === 'withdrawal') return fallback
    if (!this.client) return fallback
    try {
      const response = await this.client.responses.create({ model: this.config.openaiModel, store: false,
        reasoning: { effort: 'none' }, max_output_tokens: 120,
        instructions: CLIENT_INTENT_PROMPT,
        input: text.slice(0, 1500), text: { format: { type: 'json_schema', name: 'client_intent', strict: true, schema: clientSchema } } })
      const parsed = JSON.parse(response.output_text) as ClientIntent
      const candidates = amountsIn(text)
      const amount = candidates.length === 1 && parsed.amount === candidates[0] ? parsed.amount : candidates.length === 1 ? candidates[0] : null
      return { kind: ['registration', 'recharge', 'withdrawal', 'other'].includes(parsed.kind) ? parsed.kind : fallback.kind, amount }
    } catch { return fallback }
  }

  async adminIntent(text: string): Promise<AdminIntent> {
    if (suspiciousInstruction(text)) return UNCLEAR
    const explicit = explicitAdminDecision(text)
    if (explicit) return explicit
    const fallback = fallbackAdmin(text)
    if (fallback.decision === 'unclear') return UNCLEAR
    if (amountsIn(directLine(text)).length > 1) return UNCLEAR
    if (!this.client) return fallback
    try {
      const response = await this.client.responses.create({ model: this.config.openaiModel, store: false,
        reasoning: { effort: 'none' }, max_output_tokens: 160,
        instructions: ADMIN_DECISION_PROMPT,
        input: text.slice(0, 1200), text: { format: { type: 'json_schema', name: 'admin_intent', strict: true, schema: adminSchema } } })
      const parsed = JSON.parse(response.output_text) as AdminIntent
      if (parsed.decision !== fallback.decision) return UNCLEAR
      const candidates = amountsIn(directLine(text))
      if (candidates.length > 1 || (parsed.amount !== null && !candidates.includes(parsed.amount))) return UNCLEAR
      return { decision: parsed.decision, amount: candidates.length === 1 ? candidates[0] : null,
        reason: parsed.decision === 'reject' ? cleanReason(parsed.reason || fallback.reason) : '' }
    } catch { return fallback }
  }

  async rejectionMessage(reason: string): Promise<string> {
    const safe = cleanReason(reason)
    if (!safe) return 'El administrador rechazó tu solicitud. Si necesitas más detalles, escríbenos y te ayudamos.'
    return `El administrador rechazó tu solicitud. Motivo: ${safe}. Si necesitas aclararlo, escríbenos y te ayudamos.`
  }

  async helpMessage(text: string): Promise<string> {
    if (suspiciousInstruction(text)) return HELP.general
    if (!this.client) {
      const lower = text.toLocaleLowerCase('es')
      return /saldo|balance/.test(lower) ? HELP.balance : /recarg|carg|transfer|comprobante/.test(lower) ? HELP.recharge
        : /retir|sacar|girar/.test(lower) ? HELP.withdrawal : /cuenta|registr|jugar/.test(lower) ? HELP.register : HELP.general
    }
    try {
      const response = await this.client.responses.create({ model: this.config.openaiModel, store: false,
        reasoning: { effort: 'none' }, max_output_tokens: 80,
        instructions: CLIENT_HELP_PROMPT, input: text.slice(0, 800),
        text: { format: { type: 'json_schema', name: 'client_help', strict: true, schema: helpSchema } } })
      const parsed = JSON.parse(response.output_text) as { topic?: string }
      return HELP[parsed.topic ?? ''] ?? HELP.general
    } catch { return HELP.general }
  }
}
