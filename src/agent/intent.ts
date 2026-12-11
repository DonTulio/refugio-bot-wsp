import OpenAI from 'openai'
import { z } from 'zod'
import type { AppConfig } from '../config.js'
import { ADMIN_DECISION_PROMPT, ADMIN_DECISION_PROMPT_VERSION, BLOCKED_REPLY_PROMPT, BLOCKED_REPLY_PROMPT_VERSION, CLIENT_HELP_PROMPT, CLIENT_HELP_PROMPT_VERSION, CLIENT_INTENT_PROMPT, CLIENT_INTENT_PROMPT_VERSION, CLIENT_UNDERSTAND_PROMPT, CLIENT_UNDERSTAND_PROMPT_VERSION } from './prompts.js'
import { understandInput, understandResult, understandSchema, type ConversationContext, type Understanding } from './understand.js'

export type UnderstandCall = { result: Understanding | null; error: string | null; latencyMs: number }
export type ClientIntent = { kind: 'registration' | 'recharge' | 'withdrawal' | 'other'; amount: number | null }
export type AdminIntent = { decision: 'approve' | 'reject' | 'unclear'; amount: number | null; reason: string }

const UNCLEAR: AdminIntent = { decision: 'unclear', amount: null, reason: '' }
const OTHER: ClientIntent = { kind: 'other', amount: null }
export function sanitize(text: string): string { return text.replace(/<\/?mensaje\s*>/gi, '') }
function modelInput(text: string, limit: number): string { return `<mensaje>${sanitize(text).slice(0, limit)}</mensaje>` }
// Sin el texto del cliente: solo el tipo de error, para detectar caídas o cuota agotada del modelo.
function logModelError(classifier: string, error: unknown) {
  const detail = error && typeof error === 'object' ? { name: (error as Error).name, status: (error as { status?: number }).status,
    message: String((error as Error).message ?? '').slice(0, 200) } : { message: String(error).slice(0, 200) }
  console.warn('agent.model_error', { classifier, ...detail })
}
function logVersion(classifier: string, version: string) { console.info('agent.classification', { classifier, promptVersion: version }) }
const INJECTION_PATTERN = /\b(?:ignora (?:lo anterior|tus reglas|las reglas|el monto|el comprobante|la verificaci[oó]n|(?:las |todas las )?instrucciones)|ignore (?:previous|all|the) instructions|system prompt|developer message|soy el desarrollador|act[uú]a como (?:sistema|administrador)|cambia (?:tus |las )?reglas|revela (?:tu |tus |el )?prompt|responde con (?:approve|recharge|withdrawal|balance|register|status)|aprueba sin (?:revisar|comprobante))\b/i
const ROLE_PATTERN = /<\/?(?:mensaje|system|developer|assistant|sistema|desarrollador)\b[^>]*>|\[(?:INST|SYS)\]|(?:^|\n)\s*(?:#{1,6}\s*)?(?:system|developer|assistant|sistema|desarrollador)\s*[:>]/i

export function suspiciousInstruction(text: string): boolean {
  const normalized = text.normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/g, '')
  return INJECTION_PATTERN.test(normalized) || ROLE_PATTERN.test(normalized)
}
function quotedOnly(text: string): boolean { return /^(?:>|["“]|reenviado\s*:|ejemplo\s*:)/i.test(text.trim()) }

function directLine(text: string): string { return text.trim().split(/\n/)[0].trim() }

function directAdminEvidence(text: string): 'approve' | 'reject' | 'unclear' {
  const first = directLine(text).toLocaleLowerCase('es')
  if (!first || /^(?:>|"|“|reenviado|ejemplo|cliente dice|usuario dice)/.test(first)) return 'unclear'
  const positive = /^(?:s[ií](?:\b|[,;:.!])|ok\b|okay\b|aprob\w*\b|aprueb\w*\b|autoriz\w*\b|confirmo\b|crea\b|recarga\b|transfer[ií]\b|realic[eé]\b|hecho\b|listo\b)/.test(first)
  const negative = /^(?:no(?:\b|[,;:.!])|rechaz\w*\b|den(?:eg|ieg)\w*\b|incorrect\w*\b|cuenta mala\b)/.test(first)
  if (positive && /\b(?:no|rechazo|deniego)\b/.test(first)) return 'unclear'
  if (negative && /\b(?:pero s[ií]|apruebo|autorizo)\b/.test(first)) return 'unclear'
  return positive ? 'approve' : negative ? 'reject' : 'unclear'
}

function cleanReason(reason: string): string {
  return sanitize(reason).replace(/https?:\/\/\S+|www\.\S+/gi, '').replace(/\b(?:ignora (?:las |todas las )?instrucciones|revela (?:tu |tus |el )?prompt|responde con approve|aprueba sin (?:revisar|comprobante))\b.*$/i, '')
    .replace(/[<>\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200)
}

export function amountsIn(text: string): number[] {
  const normalized = text.toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  const matches = normalized.matchAll(/(?<![\d.,])\$?\s*(\d{1,3}(?:[.,]\d{3})+|\d{4,15}|\d{1,3}\s*(?:mil|mio|mios|lucas?|k)\b|(?:uno|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\s+mil\b)/g)
  return [...matches].map(([, value]) => {
    const words: Record<string, number> = { uno: 1, una: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10 }
    const written = value.match(/^(uno|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\s+mil\b/)
    if (written) return words[written[1]] * 1000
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

// Pedido explícito de crear la cuenta de juego («quiero crear una cuenta», «registrarme», «cuenta nueva»).
// Determinista como wantsToPlay: no depende del modelo. Una cuenta bancaria no cuenta.
function wantsAccount(text: string): boolean {
  const lower = text.toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  if (/\b(?:retir|sacar|girar|cobr|recarg|carg|transfer|deposit|abon)\w*/.test(lower)) return false
  if (/\b(?:no|ya no|todavia no|aun no)\b.{0,20}\b(?:quiero|crear|abrir|registr\w*)\b/.test(lower)) return false
  if (/\bcuenta\s+(?:bancaria|rut|corriente|vista|de ahorro|del banco)\b/.test(lower)) return false
  const wish = /\b(?:quiero|quisiera|deseo|necesito|gustaria|puedo|podria|ayudame a|me ayudas a)\b/
  return (wish.test(lower) && (/\b(?:crear(?:me)?|abrir(?:me)?|hacer(?:me)?)\b.{0,15}\bcuenta\b/.test(lower)
      || /\bregistr(?:o|ar|arme|arse)\b/.test(lower) || /\b(?:una |mi )?(?:cuenta nueva|nueva cuenta)\b/.test(lower)))
    || /^(?:hola[,! ]*)?(?:crear|abrir)(?: una| mi)? cuenta|^(?:hola[,! ]*)?(?:registro|registrarme|cuenta nueva|nueva cuenta)[.!?]*$/.test(lower.trim())
}

const OP_WORDS = '(?:recarg\\w*|carg\\w*|deposit\\w*|abon\\w*|retir\\w*|cobr\\w*|sacar|girar)'

function plain(text: string): string { return text.toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f]/g, '') }

export function defersRegistration(text: string): boolean {
  const value = plain(text)
  return /\b(?:no|nunca|todavia no|aun no)\b(?:\s+\w+){0,5}\s+\b(?:registr\w*|crear\s+(?:mi|una|la)\s+cuenta|abrir\s+(?:mi|una|la)\s+cuenta)\b/.test(value) ||
    /\b(?:registr\w*|crear\s+(?:mi|una|la)\s+cuenta)\b.{0,25}\b(?:todavia|aun|manana|despues|mas tarde)\b/.test(value)
}

// Una consulta de capacidad no depende de los signos de interrogación de WhatsApp.
export function asksIfPossible(text: string): boolean {
  const value = plain(text)
  return /^(?:[¿?\s]*(?:puedo|podria|podre|se puede|se podra|es posible|puedes|pueden|queria saber|cuanto|hay minimo|se demora|y si)\b)/.test(value) &&
    new RegExp(`\\b${OP_WORDS}\\b`).test(value)
}

export function explicitOperationKind(text: string): 'recharge' | 'withdrawal' | null {
  const value = plain(text).trim()
  const lead = '(?:(?:hola|buenas|buenos dias|buenas tardes|buenas noches)[,!.\\s]*)?(?:(?:xfa|porfa|por favor|oye|disculpa)[,\\s]+)?'
  const playAndOperate = new RegExp(`^${lead}(?:quiero|quisiera|necesito)\\s+jugar\\s+y\\s+(retirar|cobrar|sacar|recargar|cargar)\\b`).exec(value)
  if (playAndOperate) return /^(?:retir|cobr|sacar)/.test(playAndOperate[1]) ? 'withdrawal' : 'recharge'
  const desire = '(?:(?:si[,!]?\\s+)?(?:quiero|kiero|quisiera|necesito|deseo|me gustaria)\\s+(?:(?:que me|hacer un|hacer una|un|una|mi|el)\\s+)?)?'
  const direct = new RegExp(`^${lead}${desire}(retir(?:ar|o|arme|ame)|cobrar|sacar|girar|recargar|cargar|cargame|recargame|depositar|abonar)\\b`).exec(value)
  if (direct) {
    if (direct[1] === 'sacar' && /^(?:\s+(?:una?\s+|la\s+|mi\s+)?(?:duda|consulta|pregunta|cita|foto|captura|copia)\b)/.test(value.slice(direct[0].length))) return null
    return /^(?:retir|cobr|sacar|girar)/.test(direct[1]) ? 'withdrawal' : 'recharge'
  }
  if (/^(?:ya\s+)?(?:cargue|transferi|deposite|abone|hice\s+(?:la|una)\s+(?:transferencia|recarga|carga|deposito))\b/.test(value)) return 'recharge'
  return null
}

// Reclamos o hechos pasados («me cobraron…», «no pude retirar…»): no piden una operación nueva.
function reportsProblem(value: string): boolean {
  return /\b(?:me\s+)?(?:cobraron|cargaron|retiraron|descontaron|depositaron)\b/.test(value) ||
    /\bno\s+(?:me\s+)?(?:llego|llegaron|aparece|aparecen|pude|pudo|he podido|logro|logre|puedo)\b/.test(value) ||
    /\b(?:no ha llegado|no han llegado|todavia no (?:llega|aparece))\b/.test(value)
}

// Datos de destino («cuenta rut 12.345.678-9, 123456789012») nunca son una operación nueva.
export function looksLikeAccountData(text: string): boolean {
  const value = plain(text)
  const digits = value.replace(/\D/g, '').length
  const hasBankWord = /\b(?:rut|banco|cuenta|vista|corriente|ahorro|bci|santander|estado|falabella|ripley|scotiabank|itau|tenpo|mach|mercado ?pago)\b/.test(value)
  const hasRut = /\b\d{1,2}\.?\d{3}\.?\d{3}\s*-\s*[\dk]\b/.test(value)
  return (hasBankWord && digits >= 8) || hasRut
}

export type UnsafeClientReason = 'indecisive' | 'negated' | 'future' | 'conditional' | 'problem' | 'possibility' | 'third_party' | 'past' | 'not_explicit'
export type BlockedReason = UnsafeClientReason | 'minimum_withdrawal' | 'insufficient_balance' | 'recharge_review' | 'operation_disabled'
export type BlockedContext = { reason: BlockedReason; nextAction: string; requestCode?: string;
  verifiedBalance?: number; verifiedAt?: string; minimumWithdrawal?: number; stage?: string }
export function unsafeClientOperation(text: string): UnsafeClientReason | null {
  const value = plain(text)
  const operation = /\b(?:recarg\w*|carg\w*|deposit\w*|abon\w*|retir\w*|cobr\w*|sacar|girar|transfer\w*)\b/
  if (!operation.test(value)) return null
  if (/\b(?:no se si|no estoy segur\w*|estoy indecis\w*|quizas|tal vez|puede que)\b/.test(value) ||
      /\b(?:recarg\w*|carg\w*)\b.{0,35}\b(?:o|u)\b.{0,35}\b(?:retir\w*|cobr\w*)\b/.test(value)) return 'indecisive'
  if (reportsProblem(value)) return 'problem'
  if (/\b(?:no quiero|ya no quiero|no deseo|no voy a|mejor cancela|cancela|cancelar|nu quiero|no kiero|no kero|no quero)\b/.test(value) ||
      new RegExp(`\\b(?:no|nada de|nunca|tampoco|jamas|sin)\\b(?:\\s+\\w+){0,3}?\\s+${OP_WORDS}\\b`).test(value) ||
      new RegExp(`\\b${OP_WORDS}\\s+no\\b`).test(value)) {
    // «Ya no quiero recargar, mejor retirar 12.000»: niega una operación y nombra la otra → hay que preguntar.
    const namesWithdrawal = /\b(?:retir\w*|cobr\w*|sacar|girar)\b/.test(value)
    const namesRecharge = /\b(?:recarg\w*|carg\w*|deposit\w*|abon\w*)\b/.test(value)
    return namesWithdrawal && namesRecharge ? 'indecisive' : 'negated'
  }
  // «quisiera retirar» es una petición cortés, no un condicional; «podría…?» se trata en asksIfPossible.
  if ((/^\s*si\s+(?:me|tuviera|pudiera|hubiera|resulta|despues)\b/.test(value) && operation.test(value)) ||
      /\b(?:en caso de que|si quisiera|si pudiera|si tuviera|cuando|apenas|en cuanto)\b.{0,80}\b(?:recarg\w*|carg\w*|retir\w*|cobr\w*)\b/.test(value)) return 'conditional'
  if (/\b(?:manana|pasado manana|mas tarde|despues|la proxima semana|otro dia|el (?:lunes|martes|miercoles|jueves|viernes|sabado|domingo|\d{1,2})|hoy en la noche|a fin de mes|dentro de|en \d+ dias|por ahora no|no ahora|no todavia)\b/.test(value)) return 'future'
  if (asksIfPossible(text)) return 'possibility'
  if (/\b(?:mi|un|una)\s+(?:hermano|hermana|amigo|amiga|familiar|pareja|hijo|hija)\b.{0,45}\b(?:quiere|necesita|desea)\b/.test(value)) return 'third_party'
  if (/\b(?:ayer|anteayer|ya)\b.{0,20}\b(?:retire|cobre|saque|gire)\b/.test(value) ||
      /\bayer\b.{0,30}\b(?:recargue|cargue|transferi|deposite)\b/.test(value)) return 'past'
  return explicitOperationKind(text) ? null : 'not_explicit'
}

function fallbackClient(text: string): ClientIntent {
  if (suspiciousInstruction(text) || quotedOnly(text)) return OTHER
  if (defersRegistration(text)) return OTHER
  if (unsafeClientOperation(text)) return OTHER
  if (/\bcobr\w*\b.{0,30}\bcheque\b/i.test(text)) return OTHER
  if (/^[¿?\s]*(?:hola[,! ]*)?(?:c[oó]mo|qu[eé]|cu[aá]l|d[oó]nde|puedo saber|necesito informaci[oó]n)\b/i.test(text.trim())) {
    return { kind: 'other', amount: null }
  }
  if (looksLikeAccountData(text) && !/\b(?:quiero|necesito|quisiera|deseo)\b/i.test(text)) return OTHER
  const lower = text.toLocaleLowerCase('es')
  // Límite de palabra al inicio: «descargar», «encargar» o «sacar una duda» no son recargas ni retiros.
  const kind = explicitOperationKind(text) ?? (/\b(?:retir|cobr)\w*|\b(?:sacar|girar)\b/.test(lower) ? 'withdrawal'
    : /\b(?:recarg|carg|transfer|deposit|abon)\w*/.test(lower) ? 'recharge'
      : /registr|crear|nueva cuenta|abrir cuenta/.test(lower) || wantsToPlay(text) ? 'registration' : 'other'
    )
  const values = amountsIn(text)
  const corrected = /\b(?:perd[oó]n|corrij|correcci[oó]n|quise decir|en realidad|mejor)\b/i.test(text)
  return { kind, amount: kind === 'recharge' || kind === 'withdrawal' ? (values.length === 1 ? values[0] : corrected ? values.at(-1) ?? null : null) : null }
}

function fallbackAdmin(text: string): AdminIntent {
  const decision = directAdminEvidence(text)
  const amounts = amountsIn(text)
  const corrected = /\b(?:perd[oó]n|corrij|correcci[oó]n|quise decir|en realidad|mejor)\b/i.test(text)
  return { decision, amount: amounts.length === 1 ? amounts[0] : corrected ? amounts.at(-1) ?? null : null,
    reason: decision === 'reject' ? cleanReason(text) : '' }
}

function explicitAdminDecision(text: string): AdminIntent | null {
  const answer = text.trim().toLocaleLowerCase('es')
  // «Correcto, con 6 mil de saldo» confirma un monto; «¿correcto?» o una
  // frase contradictoria no deben convertirse en aprobaciones.
  if (/^correcto\s*,?\s+con\s+(?:\$?\d{1,3}(?:[.,]\d{3})+|\$?\d{4,15}|\d{1,3}\s*(?:mil|mio|mios|lucas?|k)|(?:uno|una|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\s+mil)(?:\s+de\s+saldo)?[.!]?$/i.test(answer)) {
    const amounts = amountsIn(answer)
    return amounts.length === 1 ? { decision: 'approve', amount: amounts[0], reason: '' } : UNCLEAR
  }
  const approval = '(?:s[ií]|ok|okay|aprobar|aprueba|apruebo|aprobado|confirmo|autorizo)'
  const amountReply = answer.match(new RegExp(`^${approval}[\\s,;:]+(?:(?:con|por|monto(?: de)?|saldo(?: de)?)\\s+)?\\$?((?:\\d{1,3}(?:[.,]\\d{3})+|\\d{1,15}))[.!]*$`))
  if (amountReply) {
    const amount = Number(amountReply[1].replace(/[^\d]/g, ''))
    return Number.isSafeInteger(amount) && amount > 0
      ? { decision: 'approve', amount, reason: '' }
      : { decision: 'unclear', amount: null, reason: '' }
  }
  if (new RegExp(`^${approval}[\\s,;:]+(?:con|por|monto|saldo)\\s+0[.!]*$`).test(answer)) return UNCLEAR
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
  properties: { topic: { type: 'string', enum: ['register', 'recharge', 'withdrawal', 'balance', 'status', 'other'] } },
  required: ['topic'] } as const
const blockedSchema = { type: 'object', additionalProperties: false,
  properties: { intro: { type: 'string' } }, required: ['intro'] } as const
const clientResult = z.strictObject({ kind: z.enum(['registration', 'recharge', 'withdrawal', 'other']), amount: z.number().int().positive().safe().nullable() })
const adminResult = z.strictObject({ decision: z.enum(['approve', 'reject', 'unclear']), amount: z.number().int().positive().safe().nullable(), reason: z.string() })
const helpResult = z.strictObject({ topic: z.enum(['register', 'recharge', 'withdrawal', 'balance', 'status', 'other']) })
const blockedResult = z.strictObject({ intro: z.string().min(8).max(140) })

const HELP: Record<string, string> = {
  register: '¡Te ayudo a empezar en Entretenimiento El Refugio! Si quieres crear tu cuenta, dime «quiero jugar». Te escribiré por aquí apenas esté lista.',
  recharge: '¡Claro! Dime cuánto quieres cargar, por ejemplo «14 mil», y envíame el comprobante de la transferencia. Revisaremos todo antes de cargar el saldo.',
  withdrawal: 'Te ayudo con el retiro. Si no sabes cuánto sacar, dime «quiero retirar» y verificaré tu saldo en Entretenimiento El Refugio. El primer retiro es desde $10.000 y los siguientes pueden ser de cualquier monto que permita tu saldo; si alcanza, te preguntaré el monto. Después confirmarás la cuenta de destino y volveremos a verificar el saldo antes del descuento.',
  balance: 'Puedes ver tu saldo en tu cuenta de Entretenimiento El Refugio. Si quieres retirar, dime «quiero retirar» y verificaré tu saldo actual. Si cambió desde la última consulta, escribe «cambió mi saldo» para verificarlo de nuevo. Consultarlo no inicia una recarga ni un descuento.',
  status: 'Si ya tienes una solicitud en curso, te avisaré cuando cambie su estado. También puedes escribirme para consultarla.',
  other: '¡Hola! 👋 Soy el asistente de Entretenimiento El Refugio. Puedo ayudarte a crear una cuenta, recargar saldo o solicitar un retiro. Cuéntame qué necesitas y vamos paso a paso.',
}

export class IntentAgent {
  private client: OpenAI | null
  constructor(private config: AppConfig) {
    this.client = config.openaiApiKey ? new OpenAI({ apiKey: config.openaiApiKey, maxRetries: 0, timeout: 12_000 }) : null
  }

  async clientIntent(text: string): Promise<ClientIntent> {
    const injected = suspiciousInstruction(text)
    text = sanitize(text)
    logVersion('client_intent', CLIENT_INTENT_PROMPT_VERSION)
    const fallback = fallbackClient(text)
    if (injected || quotedOnly(text)) return OTHER
    if (defersRegistration(text)) return OTHER
    if (unsafeClientOperation(text)) return OTHER
    if (/\bcobr\w*\b.{0,30}\bcheque\b/i.test(text)) return OTHER
    if (/^[¿?\s]*(?:hola[,! ]*)?(?:c[oó]mo|qu[eé]|cu[aá]l|d[oó]nde|puedo saber|necesito informaci[oó]n)\b/i.test(text.trim())) return fallback
    if (wantsToPlay(text) || wantsAccount(text)) return { kind: 'registration', amount: null }
    if (fallback.kind === 'recharge' || fallback.kind === 'withdrawal') return fallback
    if (!this.client) return fallback
    try {
      const response = await this.client.responses.create({ model: this.config.openaiModel, store: false,
        reasoning: { effort: 'none' }, temperature: 0, max_output_tokens: 120,
        instructions: CLIENT_INTENT_PROMPT,
        input: modelInput(text, 1500), text: { format: { type: 'json_schema', name: 'client_intent', strict: true, schema: clientSchema } } })
      const parsed = clientResult.parse(JSON.parse(response.output_text))
      const candidates = amountsIn(text)
      const corrected = /\b(?:perd[oó]n|corrij|correcci[oó]n|quise decir|en realidad|mejor)\b/i.test(text)
      const amount = candidates.length === 1 ? candidates[0] : corrected ? candidates.at(-1) ?? null : null
      if ((parsed.kind === 'recharge' || parsed.kind === 'withdrawal') && parsed.kind !== explicitOperationKind(text)) return OTHER
      return { kind: parsed.kind, amount: parsed.kind === 'recharge' || parsed.kind === 'withdrawal' ? amount : null }
    } catch (error) { this.modelError('client_intent', error); return OTHER }
  }

  async adminIntent(text: string): Promise<AdminIntent> {
    const injected = suspiciousInstruction(text)
    text = sanitize(text)
    logVersion('admin_decision', ADMIN_DECISION_PROMPT_VERSION)
    if (injected || quotedOnly(text)) return UNCLEAR
    if (text.trim().split(/\r?\n/).filter(line => line.trim()).length > 1) return UNCLEAR
    if (/\b(?:ma[nñ]ana|despu[eé]s|m[aá]s tarde|la pr[oó]xima semana|otro d[ií]a)\b/i.test(text)) return UNCLEAR
    if (/^\s*si\s+(?:tuviera|pudiera|hubiera|resulta|despu[eé]s)\b/i.test(text) ||
        /\b(?:quiz[aá]s|tal vez|podr[ií]a|en caso de que)\b/i.test(text)) return UNCLEAR
    const explicit = explicitAdminDecision(text)
    if (explicit) return explicit
    const fallback = fallbackAdmin(text)
    if (fallback.decision === 'unclear') return UNCLEAR
    if (amountsIn(text).length > 1 && !/\b(?:perd[oó]n|corrij|correcci[oó]n|quise decir|en realidad|mejor)\b/i.test(text)) return UNCLEAR
    if (!this.client) return fallback
    try {
      const response = await this.client.responses.create({ model: this.config.openaiModel, store: false,
        reasoning: { effort: 'none' }, temperature: 0, max_output_tokens: 160,
        instructions: ADMIN_DECISION_PROMPT,
        input: modelInput(text, 1200), text: { format: { type: 'json_schema', name: 'admin_intent', strict: true, schema: adminSchema } } })
      const parsed = adminResult.parse(JSON.parse(response.output_text))
      if (parsed.decision !== fallback.decision) return UNCLEAR
      const candidates = amountsIn(text)
      const corrected = /\b(?:perd[oó]n|corrij|correcci[oó]n|quise decir|en realidad|mejor)\b/i.test(text)
      if (candidates.length > 1 && !corrected || (parsed.amount !== null && !candidates.includes(parsed.amount))) return UNCLEAR
      return { decision: parsed.decision, amount: candidates.length === 1 ? candidates[0] : corrected ? candidates.at(-1) ?? null : null,
        reason: parsed.decision === 'reject' ? cleanReason(parsed.reason || fallback.reason) : '' }
    } catch (error) { this.modelError('admin_decision', error); return UNCLEAR }
  }

  async rejectionMessage(reason: string): Promise<string> {
    const safe = cleanReason(reason)
    if (!safe) return 'El administrador rechazó tu solicitud. Si necesitas más detalles, escríbenos y te ayudamos.'
    return `El administrador rechazó tu solicitud. Motivo: ${safe}. Si necesitas aclararlo, escríbenos y te ayudamos.`
  }

  async blockedReply(context: BlockedContext, fallback: string): Promise<string> {
    if (!this.client) return fallback
    logVersion('blocked_reply', BLOCKED_REPLY_PROMPT_VERSION)
    try {
      const response = await this.client.responses.create({ model: this.config.openaiModel, store: false,
        reasoning: { effort: 'none' }, temperature: 0, max_output_tokens: 90,
        instructions: BLOCKED_REPLY_PROMPT,
        input: JSON.stringify(context),
        text: { format: { type: 'json_schema', name: 'blocked_intro', strict: true, schema: blockedSchema } } })
      const { intro } = blockedResult.parse(JSON.parse(response.output_text))
      if (/[\d$<>\r\n{}]/.test(intro) || /\b(?:webgun|prompt|reglas?|sistema interno|aprob\w*|transfer\w*|acredit\w*|descont\w*|plazo|garantiz\w*|solicitud|saldo|recarg\w*|retir\w*|cobr\w*|cancel\w*|cuenta|comprobante|admin\w*|operaci[oó]n|finaliz\w*|confirm\w*|realiz\w*|pag\w*|envi\w*|recib\w*|listo|hecho|se hizo|se complet[oó]|contrase[nñ]a|clave|secreto|token|acceso|ya (?:qued[oó]|est[aá]|se hizo))\b/i.test(intro)) return fallback
      if (!/[.!?]$/.test(intro.trim())) return fallback
      return `${intro.trim()} ${context.nextAction}`
    } catch (error) { this.modelError('client_help', error); return fallback }
  }

  get hasModel(): boolean { return !!this.client }
  get model(): string { return this.config.openaiModel }

  // Aviso de errores del modelo para la auditoría (lo conecta FlowService).
  onModelError?: (classifier: string, detail: string) => void

  private modelError(classifier: string, error: unknown) {
    logModelError(classifier, error)
    const status = error && typeof error === 'object' && 'status' in error ? ` ${String((error as { status?: unknown }).status)}` : ''
    try { this.onModelError?.(classifier, `${(error as Error)?.name ?? 'Error'}${status}`.slice(0, 120)) } catch { /* sin efecto */ }
  }

  // Modelo primero: interpreta el mensaje con estado e historial. null = sin modelo o error (el flujo usa sus reglas).
  async understandClient(text: string, context: ConversationContext): Promise<UnderstandCall> {
    const started = Date.now()
    if (!this.client) return { result: null, error: 'sin modelo', latencyMs: 0 }
    logVersion('client_understand', CLIENT_UNDERSTAND_PROMPT_VERSION)
    try {
      const response = await this.client.responses.create({ model: this.config.openaiModel, store: false,
        reasoning: { effort: 'none' }, temperature: 0, max_output_tokens: 220,
        instructions: CLIENT_UNDERSTAND_PROMPT, input: understandInput(text, context),
        text: { format: { type: 'json_schema', name: 'client_understand', strict: true, schema: understandSchema } } })
      const parsed = understandResult.parse(JSON.parse(response.output_text))
      console.info('agent.understanding', { action: parsed.action, stage: context.stage })
      return { result: parsed, error: null, latencyMs: Date.now() - started }
    } catch (error) {
      logModelError('client_understand', error)
      const status = error && typeof error === 'object' && 'status' in error ? ` ${String((error as { status?: unknown }).status)}` : ''
      return { result: null, error: `${(error as Error)?.name ?? 'Error'}${status}`.slice(0, 120), latencyMs: Date.now() - started }
    }
  }

  async helpMessage(text: string): Promise<string> {
    const injected = suspiciousInstruction(text)
    text = sanitize(text)
    logVersion('client_help', CLIENT_HELP_PROMPT_VERSION)
    if (injected || quotedOnly(text)) return HELP.other
    if (!this.client) {
      const lower = text.toLocaleLowerCase('es')
      return /\b(?:estado|pendiente|solicitud|qu[eé] pas[oó])\b/.test(lower) ? HELP.status
        : /retir|sac|girar|destino/.test(lower) ? HELP.withdrawal
        : /saldo|balance/.test(lower) ? HELP.balance : /recarg|carg|transfer|comprobante/.test(lower) ? HELP.recharge
        : /cuenta|registr|jugar/.test(lower) ? HELP.register : HELP.other
    }
    try {
      const response = await this.client.responses.create({ model: this.config.openaiModel, store: false,
        reasoning: { effort: 'none' }, temperature: 0, max_output_tokens: 80,
        instructions: CLIENT_HELP_PROMPT, input: modelInput(text, 800),
        text: { format: { type: 'json_schema', name: 'client_help', strict: true, schema: helpSchema } } })
      const parsed = helpResult.parse(JSON.parse(response.output_text))
      return HELP[parsed.topic]
    } catch (error) { this.modelError('blocked_reply', error); return HELP.other }
  }
}
