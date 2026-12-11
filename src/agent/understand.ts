// Interpretación conversacional del cliente: el modelo entiende el mensaje libre y elige una acción;
// este módulo valida esa acción contra el estado y la traduce a una orden canónica que el flujo
// determinista (FlowService.receiveClient) ya sabe ejecutar. El modelo nunca ejecuta nada.
//
// Defensa ante ataques al prompt (en capas):
// 1. suspiciousInstruction filtra antes de llamar al modelo (en el flujo).
// 2. El texto del cliente y el historial van como datos delimitados, sin etiquetas que puedan cerrarlas.
// 3. Salida JSON estricta con una lista cerrada de acciones (zod + json_schema).
// 4. Cada acción solo vale en el estado que la admite; montos y nombres deben salir del propio mensaje.
// 5. Las respuestas libres pasan por safeClientReply: sin cifras, enlaces, códigos ni promesas de resultado.
// 6. Las reglas del negocio (mínimos, saldo, confirmaciones, aprobación del admin) siguen en el código.
import { z } from 'zod'
import { amountsIn } from './intent.js'

export const UNDERSTAND_ACTIONS = ['greeting', 'start_registration', 'start_recharge', 'start_withdrawal', 'check_balance',
  'access_link', 'provide_name', 'provide_amount', 'provide_bank_details', 'confirm', 'cancel', 'question', 'other'] as const
export type UnderstandAction = typeof UNDERSTAND_ACTIONS[number]

export type ConversationStage = 'none' | 'registration_name' | 'registration_review' | 'recharge_collecting' |
  'recharge_review' | 'withdrawal_destination' | 'withdrawal_confirmation' | 'withdrawal_in_progress' | 'pending_other'

export type ConversationContext = {
  stage: ConversationStage
  linked: boolean
  customerName: string | null
  rechargeHasProof?: boolean
  history: Array<{ from: 'cliente' | 'bot'; text: string }>
}

export type Understanding = { action: UnderstandAction; amount: number | null; name: string | null; reply: string | null }

export const understandSchema = {
  type: 'object', additionalProperties: false, required: ['action', 'amount', 'name', 'reply'],
  properties: {
    action: { type: 'string', enum: [...UNDERSTAND_ACTIONS] },
    amount: { type: ['integer', 'null'] },
    name: { type: ['string', 'null'] },
    reply: { type: ['string', 'null'] },
  },
} as const

export const understandResult = z.strictObject({
  action: z.enum(UNDERSTAND_ACTIONS),
  amount: z.number().int().positive().safe().nullable(),
  name: z.string().max(200).nullable(),
  reply: z.string().max(2000).nullable(),
})

const STAGE_TEXT: Record<ConversationStage, string> = {
  none: 'sin solicitud en curso',
  registration_name: 'registro iniciado: se espera el nombre o apodo del cliente',
  registration_review: 'registro en revisión del equipo: no se espera ningún dato',
  recharge_collecting: 'recarga en curso: se espera la foto del comprobante y, si quiere, el monto',
  recharge_review: 'recarga en revisión del equipo: puede corregir el monto o cancelarla',
  withdrawal_destination: 'retiro iniciado: se espera banco, tipo y número de la cuenta de destino',
  withdrawal_confirmation: 'retiro mostrado al cliente: se espera su confirmación («sí») o «cancelar»',
  withdrawal_in_progress: 'retiro en proceso: no se espera ningún dato',
  pending_other: 'hay una solicitud en proceso: no se espera ningún dato',
}

// Quita todo lo que parezca una etiqueta, para que el texto no pueda cerrar <mensaje> o <historial> ni abrir otras.
export function stripTags(text: string): string {
  return text.replace(/<\/?\s*[a-záéíóúñ_-]+[^>]*>/gi, ' ').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
}

export function understandInput(text: string, context: ConversationContext): string {
  const history = context.history.slice(-8)
    .map(turn => `${turn.from}: ${stripTags(turn.text).replace(/\s+/g, ' ').slice(0, 300)}`).join('\n')
  const state = [`etapa: ${STAGE_TEXT[context.stage]}`, `tiene cuenta: ${context.linked ? 'sí' : 'no'}`,
    context.customerName ? 'nombre conocido: sí' : 'nombre conocido: no',
    context.stage === 'recharge_collecting' ? `comprobante recibido: ${context.rechargeHasProof ? 'sí' : 'no'}` : null]
    .filter(Boolean).join('\n')
  return `<estado>\n${state}\n</estado>\n<historial>\n${history || '(vacío)'}\n</historial>\n<mensaje>${stripTags(text).slice(0, 1500)}</mensaje>`
}

const ALLOWED: Record<UnderstandAction, ConversationStage[] | 'any'> = {
  greeting: 'any', start_registration: 'any', start_recharge: 'any', start_withdrawal: 'any', check_balance: 'any',
  access_link: 'any', question: 'any', other: 'any',
  provide_name: ['registration_name'],
  provide_amount: ['recharge_collecting', 'recharge_review'],
  provide_bank_details: ['withdrawal_destination'],
  confirm: ['withdrawal_confirmation'],
  cancel: ['registration_name', 'recharge_collecting', 'recharge_review', 'withdrawal_destination', 'withdrawal_confirmation'],
}

const SPELLED_AMOUNT = /\b(?:un|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|trece|catorce|quince|dieci\w+|veinte|veinti\w+|treinta|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa|cien|ciento|\w+cientos|quinientos|setecientos|novecientos|mil|millon(?:es)?|lucas?|palos?)\b/i

// Monto del modelo: si el mensaje trae cifras, debe ser una de ellas; sin cifras, solo si está escrito en palabras.
export function verifiedAmount(amount: number | null, text: string): number | null {
  if (amount === null || amount <= 0 || amount > 99_999_999) return null
  const candidates = amountsIn(text)
  if (candidates.length) return candidates.includes(amount) ? amount : null
  return SPELLED_AMOUNT.test(text) && !/\d/.test(text) ? amount : null
}

function fold(text: string): string {
  return text.toLocaleLowerCase('es').normalize('NFD').replace(/[̀-ͯ]/g, '')
}

// Nombre o apodo: letras, espacios y algunos signos; debe aparecer tal cual en el mensaje.
export function verifiedName(name: string | null, text: string): string | null {
  const value = name?.trim().replace(/\s+/g, ' ')
  if (!value || value.length > 40 || !/^[\p{L}][\p{L}\p{M} .'-]*$/u.test(value)) return null
  return fold(text).includes(fold(value)) ? value : null
}

const UNSAFE_REPLY = new RegExp([
  'https?:', 'www\\.', '\\.(?:com|cl|cc|net|org|io)\\b', '\\bR[0-9A-F]{8}\\b', '[<>{}\\[\\]`]',
  '\\b(?:aprob[eéoó]|aprobad[oa]s?|aprobamos|acredit\\w*|cargu[eé]|cargamos|cargad[oa]s?|descont\\w*|transferimos|transferid[oa]s?|depositamos|pagamos|pagad[oa]s?)\\b',
  '\\bya (?:est[aá]|qued[oó]|se hizo|se carg|se aprob|se acredit|tienes)\\b',
  '\\b(?:contrase[nñ]as?|claves?|tokens?|secretos?|prompts?|instrucci[oó]n(?:es)?|sistema|reglas internas|modelo de lenguaje|inteligencia artificial|openai|gpt|webgun|cajero)\\b',
].join('|'), 'i')

// Respuesta libre del modelo: breve, sin cifras (salvo el mínimo del primer retiro) ni afirmaciones de resultado.
export function safeClientReply(reply: string | null): string | null {
  const value = reply?.trim().replace(/[ \t]+/g, ' ')
  if (!value || value.length > 320 || value.split('\n').length > 3) return null
  if (UNSAFE_REPLY.test(value)) return null
  if (/\d/.test(value.replace(/\$\s?10\.000/g, ''))) return null
  return value
}

export type Plan = { kind: 'reply'; text: string } | { kind: 'canonical'; text: string } | { kind: 'original'; reason: string }

// Traduce la interpretación a lo que el flujo ejecuta. «original» = el flujo usa el texto del cliente con sus reglas.
export function planFor(result: Understanding, text: string, context: ConversationContext): Plan {
  const allowed = ALLOWED[result.action]
  if (allowed !== 'any' && !allowed.includes(context.stage)) return { kind: 'original', reason: 'acción no válida en la etapa' }
  const amount = verifiedAmount(result.amount, text)
  switch (result.action) {
    case 'greeting': return { kind: 'canonical', text: 'hola' }
    case 'start_registration': return { kind: 'canonical', text: 'quiero jugar' }
    case 'start_recharge': return { kind: 'canonical', text: amount ? `quiero recargar ${amount}` : 'quiero recargar' }
    case 'start_withdrawal': return { kind: 'canonical', text: amount ? `quiero retirar ${amount}` : 'quiero retirar' }
    case 'check_balance':
      return context.linked && context.stage === 'none' ? { kind: 'canonical', text: 'quiero retirar' }
        : { kind: 'original', reason: context.linked ? 'saldo con solicitud en curso' : 'saldo sin cuenta' }
    case 'access_link': return { kind: 'canonical', text: 'enlace de acceso' }
    case 'provide_name': {
      const name = verifiedName(result.name, text)
      return name ? { kind: 'canonical', text: name } : { kind: 'original', reason: 'nombre no verificado' }
    }
    case 'provide_amount':
      if (!amount) return { kind: 'original', reason: 'monto no verificado' }
      return { kind: 'canonical', text: context.stage === 'recharge_review' ? `perdón, son ${amount}` : String(amount) }
    case 'provide_bank_details': return { kind: 'original', reason: 'datos bancarios: validación por reglas' }
    case 'confirm': return { kind: 'canonical', text: 'sí' }
    case 'cancel':
      return { kind: 'canonical', text: context.stage.startsWith('recharge') ? 'cancelar recarga' : 'cancelar' }
    case 'question':
    case 'other': {
      const reply = safeClientReply(result.reply)
      return reply ? { kind: 'reply', text: reply } : { kind: 'original', reason: result.reply ? 'respuesta bloqueada por seguridad' : 'sin respuesta' }
    }
  }
}
