import { randomBytes, randomUUID } from 'node:crypto'
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, like, lt, lte, ne, or, sql } from 'drizzle-orm'
import type { AppConfig } from '../config.js'
import type { Database } from '../db/client.js'
import { admins, balanceQueries, contacts, incomingMessages, outgoingMessages, pendingRechargeProofs, requests, transferSettings, webgunAccounts, webgunJobs, withdrawalLocks } from '../db/schema.js'
import { IntentAgent, amountsIn, defersRegistration, explicitOperationKind, suspiciousInstruction, unsafeClientOperation } from '../agent/intent.js'
import { EvolutionClient, type Inbound } from '../whatsapp/evolution.js'
import { seal, unseal } from '../security/sealed.js'
import { operationAllowed } from '../webgun/scope.js'
import { allowedWithdrawalAmount, clientWithdrawalDecision, FIRST_WITHDRAWAL_MINIMUM, manualDebitDecision, payoutAdminDecision, validWithdrawalDestination, withdrawalMinimum } from './withdrawal.js'
import { hasDebitedWithdrawal } from './withdrawal-history.js'
import { accessText } from './access.js'
import { planFor, type ConversationContext, type ConversationStage } from '../agent/understand.js'
import { CLIENT_UNDERSTAND_PROMPT_VERSION } from '../agent/prompts.js'
import { recordAdminAudit, recordAgentLog, recordRequestEvent, type RequestEvent, type RequestRef } from '../audit/events.js'
import { acceptsInvitation, accessLinkDue, asksForAccess, batchReady, combineMessages, customerNameFrom, greetingOnly, MAX_BATCH_MESSAGES, MAX_WAIT_MS, mentionsPlaying, type Incoming } from './conversation.js'
import { correctedProofDecisionAllowed, latestRechargeAmount, soundsLikeAmountReply, soundsLikeRechargeCorrection, updatedRechargeDecisionAllowed } from './amount.js'

const REMINDER_MS = 30 * 60 * 1000
type Request = typeof requests.$inferSelect
class ClaimConflict extends Error {}

export function duplicate(error: unknown): boolean {
  let current = error
  for (let depth = 0; depth < 4; depth++) {
    if (!current || typeof current !== 'object') return false
    if ('code' in current && current.code === 'ER_DUP_ENTRY') return true
    current = 'cause' in current ? current.cause : null
  }
  return false
}
function code(): string { return `R${randomBytes(4).toString('hex').toUpperCase()}` }
function money(amount: number | null): string { return amount === null ? 'sin monto indicado' : `$${amount.toLocaleString('es-CL')}` }
function insufficientBalanceMessage(balance: number, minimum: number): string {
  return `Tu último saldo verificado en Entretenimiento El Refugio fue ${money(balance)}. ${minimum > 1 ? `Tu primer retiro debe ser de al menos ${money(minimum)}` : 'No tienes saldo para retirar'}. Si tu saldo cambió, escribe «cambió mi saldo» y lo verificaré de nuevo.`
}
function minimumNote(minimum: number): string {
  return minimum > 1 ? ` Tu primer retiro debe ser de al menos ${money(minimum)}.` : ''
}
function balanceReadyMessage(balance: number): string {
  return `Tu saldo consultado fue ${money(balance)}. ¿Cuánto quieres retirar?`
}
function asksToCashCheque(text: string): boolean { return /\bcobr\w*\b.{0,30}\bcheque\b/i.test(text) }
function clearWithdrawalRequest(text: string): boolean {
  return !asksToCashCheque(text) && !unsafeClientOperation(text) && explicitOperationKind(text) === 'withdrawal'
}
function claimsNewBalance(text: string): boolean {
  return /\b(?:saldo|balance)\b/i.test(text) && /\b(?:mi|tengo|es|cambi[oó]|nuevo|ahora)\b/i.test(text)
}
function ambiguousBalanceAmount(text: string): boolean {
  return /^\s*(?:ahora\s+)?tengo\s+\$?\s*\d[\d.,\s]*(?:mil|lucas?|k)?\s*[.!]?\s*$/i.test(text)
}
function phone(jid: string): string { return jid.replace(/@.*$/, '') }
function label(kind: Request['kind']): string { return { registration: 'registro', recharge: 'recarga', withdrawal: 'retiro' }[kind] }
function validAmount(value: number | null): value is number { return value !== null && Number.isSafeInteger(value) && value > 0 }
function rechargeAmount(text: string): number | null {
  const found = amountsIn(text)
  if (found.length === 1) return found[0]
  const small = text.trim().match(/^\$?(\d{1,3})$/)
  return small ? Number(small[1]) : null
}
// Desde el segundo retiro se aceptan montos pequeños: «quiero retirar 500».
function withdrawalAmount(text: string): number | null {
  const amount = rechargeAmount(text)
  if (amount !== null || amountsIn(text).length) return amount
  const small = [...text.matchAll(/\b(?:retir\w*|cobr\w*|sacar|girar)\s+(?:de\s+)?\$?\s*(\d{1,3})(?![\d.,]|\s*(?:mil|lucas?|k)\b)/gi)]
  return small.length === 1 ? Number(small[0][1]) : null
}

// «cancelar recarga» (el código es opcional; si viene, debe ser el de la recarga activa).
function cancelsRecharge(text: string, code: string): boolean {
  const match = text.trim().match(/^(?:mejor\s+)?(?:cancela|cancelar|cancelo|anula|anular)\s+(?:la\s+|mi\s+)?recarga(?:\s+(R[0-9A-F]{8}))?[.!\s]*$/i)
  return !!match && (!match[1] || match[1].toUpperCase() === code)
}

function cancelHint(request: Request): string {
  if (request.kind === 'recharge') return ' (para anularla, responde «cancelar recarga»)'
  if (request.kind === 'withdrawal' && ['collecting', 'awaiting_client_confirmation'].includes(request.status)) return ' (para anularlo, responde «cancelar»)'
  return ''
}
// Respuesta de estado concreta: qué falta y qué opciones reales tiene el cliente.
function pendingStatusMessage(request: Request): string {
  const amount = request.requestedAmount !== null ? ` por ${money(request.requestedAmount)}` : ''
  if (request.kind === 'recharge' && request.status === 'collecting') {
    const missing = [request.requestedAmount === null ? 'el monto en pesos' : '', request.hasProof ? '' : 'el comprobante de transferencia'].filter(Boolean).join(' y ')
    return `Tu recarga${amount} sigue abierta${missing ? `; falta ${missing}` : ''}. Para anularla, responde «cancelar recarga».`
  }
  if (request.kind === 'recharge' && request.status === 'awaiting_approval') {
    return `Tu recarga${amount} está en revisión. Te aviso cuando esté lista.`
  }
  if (request.kind === 'withdrawal' && request.status === 'collecting') {
    return `Tu retiro${amount} espera la cuenta de destino: banco, tipo y número en un solo mensaje. Para anularlo, escribe «cancelar».`
  }
  if (request.kind === 'registration' && request.status === 'collecting') return 'Para crear tu cuenta, dime tu nombre o apodo.'
  if (request.kind === 'registration') return 'Tu cuenta está en revisión. Te escribo apenas esté lista.'
  const stage = request.status === 'collecting' ? 'esperando información' : request.status === 'processing' ? 'en proceso' : 'pendiente de revisión'
  return `Tu ${label(request.kind)} sigue ${stage}.`
}

export class FlowService {
  private agent: IntentAgent
  private evolution: EvolutionClient
  private running = false
  private inboundRate = new Map<string, { count: number; until: number }>()
  private lastCacheCleanupAt = 0

  constructor(private config: AppConfig, private db: Database) {
    this.agent = new IntentAgent(config)
    this.agent.onModelError = (classifier, detail) => {
      void recordAgentLog(this.db, { classifier, promptVersion: '-', model: this.agent.model, outcome: 'error', reason: detail })
    }
    this.evolution = new EvolutionClient(config)
  }

  private registrationIsLive(jid: string): boolean {
    return operationAllowed(this.config.webgunRegistrationMode, this.config.webgunRegistrationAllowlist, jid)
  }

  private rechargeIsLive(jid: string): boolean {
    return operationAllowed(this.config.webgunRechargeMode, this.config.webgunRechargeAllowlist, jid)
  }

  private withdrawalIsLive(jid: string): boolean {
    return operationAllowed(this.config.webgunWithdrawalMode, this.config.webgunWithdrawalAllowlist, jid)
  }

  private async transferInstructions(): Promise<string> {
    const [row] = await this.db.select({ instructions: transferSettings.instructions }).from(transferSettings)
      .where(eq(transferSettings.id, 1)).limit(1)
    return row?.instructions.trim() ?? ''
  }

  private async cachedProof(jid: string) {
    const [proof] = await this.db.select().from(pendingRechargeProofs)
      .where(and(eq(pendingRechargeProofs.contactJid, jid), gt(pendingRechargeProofs.createdAt, new Date(Date.now() - 30 * 60_000))))
      .limit(1)
    return proof
  }

  private async rememberProof(message: Incoming): Promise<boolean> {
    if (!message.mediaData || !message.mediaMime ||
        !['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(message.mediaMime) ||
        message.mediaData.length > 4_000_000) return false
    await this.db.insert(pendingRechargeProofs).values({ contactJid: message.senderJid,
      sourceMessageId: message.messageId, mediaData: message.mediaData, mediaMime: message.mediaMime,
      createdAt: new Date() }).onDuplicateKeyUpdate({ set: { sourceMessageId: message.messageId,
        mediaData: message.mediaData, mediaMime: message.mediaMime, createdAt: new Date() } })
    return true
  }

  private async startBalanceQuery(jid: string, user: string, messageId: number) {
    const queryId = randomUUID()
    await this.db.insert(balanceQueries).values({ contactJid: jid, queryId, webgunUser: user,
      status: 'pending', balance: null, attempts: 0, leaseUntil: null, createdAt: new Date(), updatedAt: new Date() })
      .onDuplicateKeyUpdate({ set: { queryId, webgunUser: user, status: 'pending', balance: null,
        attempts: 0, leaseUntil: null, createdAt: new Date(), updatedAt: new Date() } })
    await this.queue(`client:checking-balance:${messageId}`, jid, 'Voy a verificar tu saldo actual en Entretenimiento El Refugio. Te escribiré cuando tenga el resultado. ✨')
  }

  // Mínimo del próximo retiro: 10.000 solo para el primero; después, cualquier monto.
  private async withdrawalMinimumFor(jid: string): Promise<number> {
    return withdrawalMinimum(await hasDebitedWithdrawal(this.db, jid))
  }

  private async lowBalanceReply(query: typeof balanceQueries.$inferSelect, minimum: number, requestedAmount?: number): Promise<string> {
    const balance = query.balance!
    const fallback = balance < minimum ? insufficientBalanceMessage(balance, minimum)
      : `El saldo que consulté fue ${money(balance)}, así que ${money(requestedAmount ?? null)} no alcanza en este momento. Indícame un monto menor o escribe «cambió mi saldo» para verificarlo de nuevo.`
    return this.agent.blockedReply({ reason: 'insufficient_balance', verifiedBalance: balance,
      verifiedAt: query.updatedAt.toISOString(), minimumWithdrawal: minimum,
      nextAction: balance < minimum
        ? `Tu último saldo verificado fue ${money(balance)}.${minimumNote(minimum)} Si cambió, escribe «cambió mi saldo» para verificarlo otra vez.`
        : `Tu último saldo verificado fue ${money(balance)}. Indícame un monto menor o escribe «cambió mi saldo» para verificarlo otra vez.` }, fallback)
  }

  /** Si el panel puede recargar a este número y si la recarga será real o simulada. */
  panelRechargeMode(jid: string): { live: boolean; available: boolean } {
    const live = this.rechargeIsLive(jid)
    return { live, available: live || this.config.whatsappMode !== 'evolution' }
  }

  /**
   * Recarga directa desde el panel: queda aprobada por quien la pidió y sigue el mismo camino que una
   * recarga aprobada por WhatsApp (worker real o simulación). El cliente recibe solo el resultado.
   */
  async panelRecharge(input: { contactJid: string; amount: number; reason: string | null; adminId: string }):
      Promise<{ ok: true; id: string; code: string; live: boolean } | { ok: false; status: number; error: string }> {
    const { contactJid, amount, adminId } = input
    const reason = input.reason?.trim().slice(0, 300) || null
    if (!validAmount(amount) || amount > 99_999_999) return { ok: false, status: 400, error: 'El monto no es válido.' }
    const live = this.rechargeIsLive(contactJid)
    if (!live && this.config.whatsappMode === 'evolution') {
      return { ok: false, status: 409, error: 'Las recargas reales están desactivadas para este número.' }
    }
    const [account] = await this.db.select({ user: webgunAccounts.webgunUser }).from(webgunAccounts)
      .where(eq(webgunAccounts.contactJid, contactJid)).limit(1)
    if (live && !account) return { ok: false, status: 409, error: 'Este contacto todavía no tiene una cuenta creada.' }
    const id = randomUUID()
    const requestCode = code()
    const result = await this.db.transaction(async tx => {
      // Bloquea al contacto para que una solicitud que llegue por WhatsApp no se cruce con esta.
      const [contact] = await tx.select({ jid: contacts.jid }).from(contacts).where(eq(contacts.jid, contactJid)).for('update')
      if (!contact) return { ok: false as const, status: 404, error: 'Contacto no encontrado.' }
      const [busy] = await tx.select({ code: requests.code }).from(requests).where(and(eq(requests.contactJid, contactJid),
        or(inArray(requests.status, ['collecting', 'awaiting_client_confirmation', 'awaiting_approval', 'approved', 'processing', 'awaiting_payout']),
          and(eq(requests.kind, 'withdrawal'), eq(requests.status, 'needs_review'))))).limit(1)
      if (busy) return { ok: false as const, status: 409, error: `El contacto tiene una solicitud en curso (${busy.code}). Resuélvela antes de recargar.` }
      await tx.insert(requests).values({ id, code: requestCode, contactJid, kind: 'recharge', status: 'approved', origin: 'panel',
        requestedAmount: amount, approvedAmount: amount, assignedAdminId: adminId,
        summary: reason ? `Recarga desde el panel: ${reason}` : 'Recarga desde el panel' })
      await recordRequestEvent(tx, { id, code: requestCode, contactJid, kind: 'recharge' },
        { event: 'created', to: 'approved', actor: 'admin', adminId, amount, detail: reason ? `desde el panel: ${reason}` : 'desde el panel' })
      await recordAdminAudit(tx, { adminId, event: 'request.panel_recharge', requestId: id,
        detail: `${requestCode} · monto ${amount}${reason ? ` · ${reason}` : ''}` })
      return { ok: true as const, id, code: requestCode, live }
    })
    return result
  }

  async accept(message: Inbound): Promise<boolean> {
    if (!/^[0-9]{5,20}@(s\.whatsapp\.net|lid)$/.test(message.senderJid)) return false
    const now = Date.now()
    const rate = this.inboundRate.get(message.senderJid)
    if (!rate && this.inboundRate.size >= 5000) {
      for (const [jid, bucket] of this.inboundRate) if (bucket.until <= now) this.inboundRate.delete(jid)
      if (this.inboundRate.size >= 5000) return false
    }
    const window = rate && rate.until > now ? rate : { count: 0, until: now + 60_000 }
    if (window.count >= 30) return false
    window.count += 1
    this.inboundRate.set(message.senderJid, window)
    try {
      await this.db.insert(incomingMessages).values({ instance: message.instance, messageId: message.messageId,
        senderJid: message.senderJid, text: message.text, quotedMessageId: message.quotedMessageId,
        mediaData: message.mediaData, mediaMime: message.mediaMime })
      if (message.name) {
        await this.db.insert(contacts).values({ jid: message.senderJid, name: message.name })
          .onDuplicateKeyUpdate({ set: { name: message.name, lastMessageAt: new Date() } })
      }
      return true
    } catch (error) {
      if (duplicate(error)) return false
      throw error
    }
  }

  private async queue(key: string, jid: string, body: string, requestId?: string, mediaData?: string, mediaMime?: string) {
    try {
      await this.db.insert(outgoingMessages).values({ dedupeKey: key, recipientJid: jid, body: body.slice(0, 4000),
        requestId, mediaData, mediaMime })
    } catch (error) { if (!duplicate(error)) throw error }
  }

  // Línea con el acceso a la plataforma. Con enlace guardado, el texto real va cifrado y el panel ve un marcador.
  private async accessLine(jid: string, user: string, force: boolean): Promise<{ plain: string; secret: string | null } | null> {
    const [account] = await this.db.select({ accessUrlSealed: webgunAccounts.accessUrlSealed, accessSentAt: webgunAccounts.accessSentAt })
      .from(webgunAccounts).where(eq(webgunAccounts.contactJid, jid)).limit(1)
    if (!force && !accessLinkDue(account?.accessSentAt, new Date())) return null
    await this.db.update(webgunAccounts).set({ accessSentAt: new Date() }).where(eq(webgunAccounts.contactJid, jid))
    let url: string | null = null
    if (account?.accessUrlSealed && this.config.webgunMessageKey) {
      try { url = unseal(account.accessUrlSealed, this.config.webgunMessageKey) } catch { url = null }
    }
    return accessText(url, this.config.webgunAccessOrigin, user)
  }

  private async queueWithAccess(key: string, jid: string, body: string, access: { plain: string; secret: string | null } | null,
    requestId?: string) {
    if (!access) return this.queue(key, jid, body, requestId)
    if (!access.secret || !this.config.webgunMessageKey) return this.queue(key, jid, `${body}\n${access.plain}`, requestId)
    try {
      await this.db.insert(outgoingMessages).values({ dedupeKey: key, requestId, recipientJid: jid, body: `${body}\n${access.plain}`.slice(0, 4000),
        encryptedBody: seal(`${body}\n${access.secret}`, this.config.webgunMessageKey) })
    } catch (error) { if (!duplicate(error)) throw error }
  }

  private async customerName(jid: string): Promise<string | null> {
    const [contact] = await this.db.select({ customerName: contacts.customerName }).from(contacts)
      .where(eq(contacts.jid, jid)).limit(1)
    return contact?.customerName ?? null
  }

  private async ensureContact(jid: string) {
    await this.db.insert(contacts).values({ jid }).onDuplicateKeyUpdate({ set: { lastMessageAt: new Date() } })
  }

  private async pendingFor(jid: string, kind?: Request['kind']) {
    const active = await this.db.select().from(requests).where(and(eq(requests.contactJid, jid),
      or(inArray(requests.status, ['collecting', 'awaiting_client_confirmation', 'awaiting_approval', 'approved', 'processing', 'awaiting_payout']),
        and(eq(requests.kind, 'withdrawal'), eq(requests.status, 'needs_review'))))).orderBy(asc(requests.createdAt)).limit(10)
    return kind ? active.find(request => request.kind === kind) : active[0]
  }

  private async storeRechargeProof(request: Pick<Request, 'id' | 'code' | 'assignedAdminId'>, message: Incoming): Promise<boolean> {
    if (!message.mediaData || !message.mediaMime) return false
    if (!['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(message.mediaMime)) {
      await this.queue(`client:proof-type:${message.id}`, message.senderJid,
        'El comprobante debe ser una imagen JPG, PNG, WebP o un PDF. Envíalo nuevamente.')
      return false
    }
    let mediaData = message.mediaData
    let mediaMime = message.mediaMime
    if (mediaData.startsWith('{') && this.config.whatsappMode === 'evolution') {
      const retrieved = await this.evolution.getMedia(JSON.parse(mediaData) as Record<string, unknown>)
      mediaData = retrieved.base64
      mediaMime = retrieved.mimetype
    }
    if (!['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(mediaMime) || mediaData.length > 4_000_000) {
      await this.queue(`client:proof-invalid:${message.id}`, message.senderJid,
        'No pude aceptar ese archivo como comprobante. Envíame una imagen JPG, PNG, WebP o un PDF de menor tamaño.')
      return false
    }
    await this.queue(`proof:${request.id}`, request.assignedAdminId ? await this.adminJid(request.assignedAdminId) : 'UNASSIGNED',
      `Comprobante de solicitud ${request.code}`, request.id, mediaData, mediaMime)
    const marked = await this.db.update(requests).set({ hasProof: 1, updatedAt: new Date() })
      .where(and(eq(requests.id, request.id), eq(requests.status, 'collecting')))
    if (marked[0].affectedRows === 1) await recordRequestEvent(this.db, { id: request.id, code: request.code, contactJid: message.senderJid, kind: 'recharge' },
      { event: 'proof_received', actor: 'client' })
    return true
  }

  private async recordAdditionalProof(request: Request, message: Incoming): Promise<void> {
    let mediaData = message.mediaData, mediaMime = message.mediaMime
    if (!mediaData || !mediaMime || !['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(mediaMime)) {
      await this.queue(`client:proof-correction-invalid:${message.id}`, message.senderJid,
        'No pude registrar esa imagen. Envíame un comprobante JPG, PNG, WebP o PDF de menor tamaño.')
      return
    }
    if (mediaData.startsWith('{') && this.config.whatsappMode === 'evolution') {
      const retrieved = await this.evolution.getMedia(JSON.parse(mediaData) as Record<string, unknown>)
      mediaData = retrieved.base64
      mediaMime = retrieved.mimetype
    }
    if (!['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(mediaMime) || mediaData.length > 4_000_000) {
      await this.queue(`client:proof-correction-invalid:${message.id}`, message.senderJid,
        'No pude registrar ese archivo. Envíame un JPG, PNG, WebP o PDF de menor tamaño.')
      return
    }
    const recipient = request.assignedAdminId ? await this.adminJid(request.assignedAdminId) : 'UNASSIGNED'
    let recorded: boolean
    try {
      recorded = await this.db.transaction(async tx => {
        const updated = await tx.update(requests).set({ updatedAt: new Date() })
          .where(and(eq(requests.id, request.id), eq(requests.status, request.status)))
        if (updated[0].affectedRows !== 1) return false
        await recordRequestEvent(tx, request, { event: 'proof_added', actor: 'client', detail: 'comprobante adicional' })
        await tx.insert(outgoingMessages).values({ dedupeKey: `proof-correction:${request.id}:${message.id}`,
          recipientJid: recipient, requestId: request.id, body: `Comprobante adicional de ${request.code}; conserva también el original.`,
          mediaData, mediaMime })
        await tx.insert(outgoingMessages).values({ dedupeKey: `admin:recharge-proof-update:${request.id}:${message.id}`,
          recipientJid: recipient, requestId: request.id,
          body: `COMPROBANTE POR ACLARAR · ${request.code}\nEl cliente envió otra imagen. Conserva ambas y verifica cuál corresponde a la transferencia. El aviso anterior quedó desactualizado. Responde a ESTE mensaje para aprobar o rechazar después de revisar la evidencia.` })
        return true
      })
    } catch (error) {
      if (!duplicate(error)) throw error
      const [existing] = await this.db.select({ id: outgoingMessages.id }).from(outgoingMessages)
        .where(eq(outgoingMessages.dedupeKey, `admin:recharge-proof-update:${request.id}:${message.id}`)).limit(1)
      recorded = !!existing
    }
    if (recorded) await this.queue(`client:proof-correction:${message.id}`, message.senderJid,
      'Recibí la nueva imagen y se la pasé al administrador junto a la anterior. Tu recarga sigue en revisión.')
    else await this.queue(`client:proof-correction-retry:${message.id}`, message.senderJid,
      'Tu recarga cambió mientras recibía la imagen. Escríbeme de nuevo para revisar su estado.')
  }

  private async cancelWithdrawal(withdrawal: Pick<Request, 'id' | 'code'>, jid: string): Promise<boolean> {
    const cancelled = await this.db.transaction(async tx => {
      const updated = await tx.update(requests).set({ status: 'cancelled', updatedAt: new Date() })
        .where(and(eq(requests.id, withdrawal.id), inArray(requests.status, ['collecting', 'awaiting_client_confirmation'])))
      if (updated[0].affectedRows !== 1) return false
      await recordRequestEvent(tx, { id: withdrawal.id, code: withdrawal.code, contactJid: jid, kind: 'withdrawal' },
        { event: 'status_changed', to: 'cancelled', actor: 'client', detail: 'el cliente anuló el retiro' })
      await tx.delete(withdrawalLocks).where(eq(withdrawalLocks.requestId, withdrawal.id))
      return true
    })
    if (cancelled) await this.queue(`client:withdrawal-cancelled:${withdrawal.id}`, jid,
      'Cancelé el retiro. No se descontó saldo.')
    return cancelled
  }

  private stageOf(active: Request | undefined): ConversationStage {
    if (!active) return 'none'
    if (active.kind === 'registration') return active.status === 'collecting' ? 'registration_name' : 'registration_review'
    if (active.kind === 'recharge') return active.status === 'collecting' ? 'recharge_collecting'
      : active.status === 'awaiting_approval' ? 'recharge_review' : 'pending_other'
    return active.status === 'collecting' ? 'withdrawal_destination'
      : active.status === 'awaiting_client_confirmation' ? 'withdrawal_confirmation' : 'withdrawal_in_progress'
  }

  // Contexto para el modelo: etapa, si tiene cuenta y los últimos turnos. Solo cuerpos visibles en el panel
  // (las credenciales y enlaces van cifrados aparte y nunca se envían al modelo).
  private async conversationContext(message: Incoming, active: Request | undefined): Promise<ConversationContext> {
    const jid = message.senderJid
    const [linked] = await this.db.select({ user: webgunAccounts.webgunUser }).from(webgunAccounts)
      .where(eq(webgunAccounts.contactJid, jid)).limit(1)
    const incoming = await this.db.select({ id: incomingMessages.id, text: incomingMessages.text, createdAt: incomingMessages.createdAt })
      .from(incomingMessages).where(and(eq(incomingMessages.senderJid, jid), ne(incomingMessages.id, message.id)))
      .orderBy(desc(incomingMessages.id)).limit(8)
    const outgoing = await this.db.select({ body: outgoingMessages.body, createdAt: outgoingMessages.createdAt })
      .from(outgoingMessages).where(eq(outgoingMessages.recipientJid, jid)).orderBy(desc(outgoingMessages.id)).limit(8)
    const history = [
      ...incoming.filter(row => row.text && row.id !== message.id && row.createdAt <= message.createdAt)
        .map(row => ({ from: 'cliente' as const, text: row.text!, at: row.createdAt.getTime() })),
      ...outgoing.map(row => ({ from: 'bot' as const, text: row.body, at: row.createdAt.getTime() })),
    ].sort((a, b) => a.at - b.at).slice(-8).map(({ from, text }) => ({ from, text }))
    return { stage: this.stageOf(active), linked: !!linked, customerName: await this.customerName(jid),
      rechargeHasProof: !!active?.hasProof, history }
  }

  private async receiveClient(message: Incoming) {
    await this.ensureContact(message.senderJid)
    const recent = await this.db.select({ id: incomingMessages.id }).from(incomingMessages)
      .where(and(eq(incomingMessages.senderJid, message.senderJid),
        gt(incomingMessages.createdAt, new Date(Date.now() - 60_000)))).limit(10)
    if (recent.length > 8) {
      const window = Math.floor(Date.now() / 60_000)
      await this.queue(`client:rate:${message.senderJid}:${window}`, message.senderJid,
        'Recibí varios mensajes seguidos. Espera un minuto y vuelve a escribirme en un solo mensaje; así podré ayudarte sin perder los datos de tu solicitud.')
      return
    }

    let active = await this.pendingFor(message.senderJid)
    let incomingText = (message.text ?? '').trim()
    if (suspiciousInstruction(incomingText)) {
      if (message.mediaData && active?.kind === 'recharge' &&
          ['collecting', 'awaiting_approval'].includes(active.status)) {
        const safeMedia = { ...message, text: '' }
        if (active.status === 'awaiting_approval' || active.hasProof) {
          await this.recordAdditionalProof(active, safeMedia)
          return
        }
        const cached = await this.cachedProof(message.senderJid)
        if (cached) {
          const saved = await this.storeRechargeProof(active, { ...safeMedia, mediaData: cached.mediaData, mediaMime: cached.mediaMime })
          if (!saved) return
          await this.db.delete(pendingRechargeProofs).where(and(eq(pendingRechargeProofs.contactJid, message.senderJid),
            eq(pendingRechargeProofs.sourceMessageId, cached.sourceMessageId)))
          await this.recordAdditionalProof(active, safeMedia)
          return
        }
        if (await this.storeRechargeProof(active, safeMedia)) await this.queue(`client:proof-untrusted-caption:${message.id}`,
          message.senderJid, 'Guardé la imagen para tu recarga. No usé el texto adjunto; si quieres, dime el monto en un mensaje aparte.')
        return
      }
      await this.queue(`client:untrusted:${message.id}`, message.senderJid,
        'No pude procesar ese mensaje. Escríbeme de nuevo qué necesitas en una frase simple, sin instrucciones adicionales.')
      return
    }
    // Modelo primero: entiende el mensaje libre. Sus acciones se validan (understand.ts) y se traducen a una orden
    // canónica que las reglas de abajo ejecutan. Sin modelo o ante un error, las reglas usan el texto original.
    if (incomingText && !message.mediaData && this.agent.hasModel) {
      const context = await this.conversationContext(message, active)
      const call = await this.agent.understandClient(incomingText, context)
      const plan = call.result ? planFor(call.result, incomingText, context) : { kind: 'original' as const, reason: call.error ?? 'sin respuesta' }
      await recordAgentLog(this.db, { contactJid: message.senderJid, incomingMessageId: message.id, classifier: 'client_understand',
        promptVersion: CLIENT_UNDERSTAND_PROMPT_VERSION, model: this.agent.model, stage: context.stage,
        action: call.result?.action ?? null, latencyMs: call.latencyMs,
        outcome: !call.result ? 'error' : plan.kind === 'canonical' ? 'applied' : plan.kind === 'reply' ? 'reply' : 'fallback',
        reason: plan.kind === 'original' ? plan.reason : plan.kind === 'canonical'
          ? call.result?.action === 'provide_name' ? 'orden: nombre recibido' : `orden: ${plan.text.slice(0, 60)}` : null })
      if (plan.kind === 'reply') {
        await this.queue(`client:reply:${message.id}`, message.senderJid, plan.text)
        return
      }
      if (plan.kind === 'canonical') {
        message = { ...message, text: plan.text }
        incomingText = plan.text
      }
    }
    if (defersRegistration(incomingText)) {
      if (active?.kind === 'registration' && active.status === 'collecting') {
        const deferred = await this.db.update(requests).set({ status: 'cancelled', updatedAt: new Date() })
          .where(and(eq(requests.id, active.id), eq(requests.status, 'collecting')))
        if (deferred[0].affectedRows === 1) await recordRequestEvent(this.db, active, { event: 'status_changed', from: 'collecting', to: 'cancelled',
          actor: 'client', detail: 'el cliente postergó el registro' })
        active = undefined
      }
      await this.queue(`client:registration-deferred:${message.id}`, message.senderJid,
        `Entendido, no iniciaré tu registro. Cuando quieras crear tu cuenta, escríbeme «quiero jugar».${active ? ` Tu ${label(active.kind)} sigue pendiente${cancelHint(active)}.` : ''}`)
      return
    }
    const unsafe = unsafeClientOperation(incomingText)
    if (unsafe && !(active?.kind === 'recharge' && cancelsRecharge(incomingText, active.code))) {
      if (active?.kind === 'withdrawal' && ['collecting', 'awaiting_client_confirmation'].includes(active.status) && unsafe === 'negated' &&
          /\b(?:retir\w*|cobr\w*|sacar|girar)\b/i.test(incomingText)) {
        await this.cancelWithdrawal(active, message.senderJid)
        return
      }
      if (active?.kind === 'recharge' && /^\s*(?:mejor\s+)?(?:cancela|cancelar)\s+(?:la\s+)?recarga\b/i.test(incomingText)) {
        await this.queue(`client:recharge-cancel-clarify:${message.id}`, message.senderJid,
          'Para anular tu recarga, responde solo «cancelar recarga».')
        return
      }
      const amount = amountsIn(incomingText)
      const pendingNote = active ? ` Tu ${label(active.kind)} sigue pendiente${cancelHint(active)}.` : ''
      const reply = unsafe === 'indecisive'
        ? `¿Quieres recargar o retirar${amount.length === 1 ? ` ${money(amount[0])}` : ''}? No inicié ninguna operación nueva.${pendingNote}`
        : unsafe === 'negated' ? `Entendido. No iniciaré esa operación.${pendingNote}`
        : unsafe === 'problem' ? `Lamento el inconveniente. Revisemos primero lo ocurrido; no inicié otra operación.${pendingNote}${/\b(?:ahora|luego|despues)\b.{0,30}\b(?:quiero|quisiera)\b.{0,15}\b(?:retir|cobr)/i.test(incomingText) ? ' Cuando aclaremos el saldo, podrás escribirme «quiero retirar» y lo verificaré antes de continuar.' : ' Cuéntame qué pasó y, si corresponde, envíame el comprobante para revisarlo.'}`
          : unsafe === 'possibility' ? /\b(?:m[ií]nimo|minimo)\b/i.test(incomingText)
            ? `El primer retiro es desde ${money(FIRST_WITHDRAWAL_MINIMUM)}; los siguientes pueden ser de cualquier monto que permita tu saldo. Si quieres solicitar uno ahora, escribe «quiero retirar» y revisaré tu saldo.${pendingNote}`
            : `Puedo orientarte. Si quieres iniciar la operación ahora, escribe «quiero retirar» o «quiero recargar».${pendingNote}`
            : unsafe === 'third_party' || unsafe === 'past' ? `Entiendo. Si quieres iniciar una operación nueva para tu propia cuenta, escribe «quiero retirar» o «quiero recargar».${pendingNote}`
              : unsafe === 'not_explicit' ? `¿Quieres iniciar una operación ahora? Escríbeme «quiero retirar» o «quiero recargar» para confirmarlo.${pendingNote}`
                : `Claro, puedo ayudarte cuando sea el momento. No programaré la operación; escríbeme cuando quieras iniciarla.${pendingNote}`
      const nextAction = unsafe === 'problem'
        ? /\b(?:ahora|luego|despues)\b.{0,30}\b(?:quiero|quisiera)\b.{0,15}\b(?:retir|cobr)/i.test(incomingText)
          ? 'Primero aclaremos lo ocurrido; después escribe «quiero retirar» para verificar tu saldo.'
          : 'Cuéntame qué pasó y, si corresponde, envíame el comprobante para revisarlo.'
        : unsafe === 'possibility' && /\b(?:m[ií]nimo|minimo)\b/i.test(incomingText)
          ? `El primer retiro es desde ${money(FIRST_WITHDRAWAL_MINIMUM)}; escribe «quiero retirar» si deseas iniciarlo ahora.`
          : unsafe === 'future' || unsafe === 'conditional'
            ? 'No programaré la operación. Escríbeme cuando quieras iniciarla ahora.'
            : unsafe === 'negated' ? 'No iniciaré esa operación. Escríbeme si necesitas otra cosa.'
              : 'Si quieres iniciar una operación ahora para tu cuenta, escribe «quiero retirar» o «quiero recargar».'
      const answer = !active && unsafe !== 'indecisive'
        ? await this.agent.blockedReply({ reason: unsafe, nextAction }, reply) : reply
      await this.queue(`client:operation-clarify:${message.id}`, message.senderJid, answer)
      return
    }
    if (active?.status === 'collecting' && active.kind === 'recharge' && !message.mediaData) {
      if (asksToCashCheque(incomingText)) {
        await this.queue(`client:cheque:${message.id}`, message.senderJid,
          `¿Con «cobrar un cheque» te refieres a retirar fondos de tu cuenta? Tu recarga sigue pendiente. Si quieres un retiro, escribe «quiero retirar».`)
        return
      }
      if (cancelsRecharge(incomingText, active.code)) {
        const cached = !active.hasProof ? await this.cachedProof(message.senderJid) : undefined
        if (cached) {
          const saved = await this.storeRechargeProof(active, { ...message, mediaData: cached.mediaData, mediaMime: cached.mediaMime })
          if (!saved) return
          await this.db.delete(pendingRechargeProofs).where(and(eq(pendingRechargeProofs.contactJid, message.senderJid),
            eq(pendingRechargeProofs.sourceMessageId, cached.sourceMessageId)))
        }
        const cancelled = await this.db.update(requests).set({ status: 'cancelled', updatedAt: new Date() })
          .where(and(eq(requests.id, active.id), eq(requests.status, 'collecting')))
        if (cancelled[0].affectedRows === 1) {
          await recordRequestEvent(this.db, active, { event: 'status_changed', from: 'collecting', to: 'cancelled', actor: 'client', detail: 'el cliente anuló la recarga' })
          await this.queue(`client:recharge-cancelled:${active.id}`, message.senderJid, 'Cancelé tu recarga. No se cargó saldo.')
        }
        return
      }
      if (clearWithdrawalRequest(incomingText)) {
        const cached = await this.cachedProof(message.senderJid)
        if (active.hasProof || cached) {
          await this.queue(`client:recharge-switch-confirm:${message.id}`, message.senderJid,
            'Tu recarga ya tiene comprobante. Para anularla y pedir un retiro, responde «cancelar recarga».')
          return
        }
        const cancelled = await this.db.update(requests).set({ status: 'cancelled', updatedAt: new Date() })
          .where(and(eq(requests.id, active.id), eq(requests.status, 'collecting'), eq(requests.hasProof, 0)))
        if (cancelled[0].affectedRows === 1) await recordRequestEvent(this.db, active, { event: 'status_changed', from: 'collecting', to: 'cancelled',
          actor: 'client', detail: 'recarga sin comprobante cerrada: el cliente pidió un retiro' })
        if (cancelled[0].affectedRows !== 1) {
          await this.queue(`client:recharge-switch-retry:${message.id}`, message.senderJid,
            'Tu recarga cambió mientras procesaba tu mensaje. Escríbeme «quiero retirar» otra vez.')
          return
        }
        await this.queue(`client:recharge-switch:${active.id}`, message.senderJid,
          'Cerré la recarga incompleta (no tenía comprobante). Ahora reviso tu retiro.')
        active = await this.pendingFor(message.senderJid)
      }
    }
    if (active?.status === 'collecting' && active.kind === 'recharge') {
      if (!active.hasProof && message.mediaData) {
        const cached = await this.cachedProof(message.senderJid)
        if (cached) {
          const saved = await this.storeRechargeProof(active, { ...message, mediaData: cached.mediaData, mediaMime: cached.mediaMime })
          if (!saved) return
          await this.db.delete(pendingRechargeProofs).where(and(eq(pendingRechargeProofs.contactJid, message.senderJid),
            eq(pendingRechargeProofs.sourceMessageId, cached.sourceMessageId)))
          await this.recordAdditionalProof(active, message)
          return
        }
      }
      if (active.hasProof && message.mediaData) {
        await this.recordAdditionalProof(active, message)
        return
      }
      if (!message.mediaData && /^\s*(?:tengo|mi saldo es|ahora tengo)\b/i.test(incomingText) && amountsIn(incomingText).length) {
        await this.queue(`client:recharge-balance-ambiguous:${message.id}`, message.senderJid,
          '¿Ese monto es tu saldo o lo que transferiste? Si es la recarga, escribe «transferí 12.000»; si cambió tu saldo, lo verifico al pedir un retiro.')
        return
      }
      const stated = latestRechargeAmount(message.text ?? '')
      const ambiguous = soundsLikeRechargeCorrection(message.text ?? '') &&
        amountsIn(message.text ?? '').length > 1 && stated === null
      const amount = ambiguous ? null : validAmount(stated) ? stated : active.requestedAmount
      if (ambiguous || (validAmount(stated) && stated !== active.requestedAmount)) {
        const changed = await this.db.update(requests).set({ requestedAmount: amount, updatedAt: new Date() })
          .where(and(eq(requests.id, active.id), eq(requests.status, 'collecting')))
        if (changed[0].affectedRows === 1) await recordRequestEvent(this.db, active, { event: 'amount_changed', actor: 'client', amount,
          detail: amount === null ? 'monto ambiguo: queda sin monto' : null })
      }
      let hasProof = !!active.hasProof
      const cached = !message.mediaData && !hasProof ? await this.cachedProof(message.senderJid) : undefined
      const proofMessage = cached ? { ...message, mediaData: cached.mediaData, mediaMime: cached.mediaMime } : message
      if (proofMessage.mediaData && !hasProof) {
        hasProof = await this.storeRechargeProof(active, proofMessage)
        if (cached && hasProof) await this.db.delete(pendingRechargeProofs)
          .where(and(eq(pendingRechargeProofs.contactJid, message.senderJid), eq(pendingRechargeProofs.sourceMessageId, cached.sourceMessageId)))
        if (!hasProof) return
      }
      if (!validAmount(amount) && !hasProof) {
        await this.queue(`client:recharge-amount:${message.id}`, message.senderJid,
          'Para seguir con tu recarga, envíame la foto del comprobante. Si quieres, indica también el monto.')
        return
      }
      if (!hasProof) {
        await this.queue(`client:proof:${message.id}`, message.senderJid,
          `Anoté ${money(amount)}. Ahora envíame la foto del comprobante.`)
        return
      }
      const ready = await this.db.update(requests).set({ status: 'awaiting_approval', hasProof: 1, updatedAt: new Date(),
        nextReminderAt: new Date(Date.now() + REMINDER_MS) }).where(and(eq(requests.id, active.id), eq(requests.status, 'collecting')))
      if (ready[0].affectedRows === 1) await recordRequestEvent(this.db, active, { event: 'status_changed', from: 'collecting', to: 'awaiting_approval',
        actor: 'client', amount: validAmount(amount) ? amount : null, detail: 'comprobante completo' })
      if (ready[0].affectedRows === 1 && active.assignedAdminId) await this.queue(`admin:recharge-update:${active.id}:${message.id}`,
        await this.adminJid(active.assignedAdminId),
        validAmount(amount)
          ? `MONTO ACLARADO · ${active.code}\nEl cliente indica ${money(amount)}. Responde a ESTE aviso con «sí» o «sí MONTO» para aprobar, o «rechazo: motivo».`
          : `RECARGA SIN MONTO · ${active.code}\nEl cliente no indicó monto. Responde a ESTE aviso con «sí MONTO» (por ejemplo «sí 15000») o «rechazo: motivo».`, active.id)
      await this.queue(`client:proof-ok:${active.id}:${message.id}`, message.senderJid,
        `Recibí tu comprobante${validAmount(amount) ? ` por ${money(amount)}` : ''}. Te aviso cuando esté cargado.${this.rechargeIsLive(message.senderJid) ? '' : ' (Simulación)'}`)
      return
    }
    if (active?.status === 'collecting' && active.kind === 'registration') {
      if (/^(?:mejor\s+)?(?:cancela|cancelar|olv[ií]dalo|no quiero|ya no)\b/i.test(incomingText)) {
        const cancelled = await this.db.update(requests).set({ status: 'cancelled', updatedAt: new Date() })
          .where(and(eq(requests.id, active.id), eq(requests.status, 'collecting')))
        if (cancelled[0].affectedRows === 1) {
          await recordRequestEvent(this.db, active, { event: 'status_changed', from: 'collecting', to: 'cancelled', actor: 'client', detail: 'el cliente anuló el registro' })
          await this.queue(`client:registration-cancelled:${active.id}`, message.senderJid,
            'Listo, no crearé tu cuenta. Cuando quieras, escríbeme «quiero jugar».')
        }
        return
      }
      const name = message.mediaData || greetingOnly(incomingText) || explicitOperationKind(incomingText) ||
        /\b(?:jugar|cuenta|registr\w*|recarg\w*|retir\w*)\b/i.test(incomingText) ? null : customerNameFrom(incomingText)
      if (!name) {
        await this.queue(`client:registration-name:${message.id}`, message.senderJid,
          'Para crear tu cuenta necesito tu nombre o apodo. Escríbelo en un mensaje corto.')
        return
      }
      await this.db.update(contacts).set({ customerName: name }).where(eq(contacts.jid, message.senderJid))
      const ready = await this.db.update(requests).set({ status: 'awaiting_approval', updatedAt: new Date(),
        nextReminderAt: new Date(Date.now() + REMINDER_MS) }).where(and(eq(requests.id, active.id), eq(requests.status, 'collecting')))
      if (ready[0].affectedRows === 1) await recordRequestEvent(this.db, active, { event: 'status_changed', from: 'collecting', to: 'awaiting_approval',
        actor: 'client', amount: active.requestedAmount, detail: 'nombre o apodo recibido' })
      // Clave propia: client:new:<id> ya la usó la pregunta por el nombre y la repetida se descartaría en silencio.
      if (ready[0].affectedRows === 1) await this.queue(`client:registration-named:${active.id}`, message.senderJid,
        `¡Gracias, ${name}! ✨ Pedí tu cuenta. Te aviso cuando esté creada.${this.registrationIsLive(message.senderJid) ? '' : ' (Simulación)'}`)
      return
    }
    if (active?.status === 'collecting' && active.kind === 'withdrawal') {
      if (message.mediaData) {
        await this.queue(`client:withdrawal-photo:${message.id}`, message.senderJid,
          'Para el retiro necesito banco, tipo y número de cuenta por texto. Si era un comprobante de recarga, primero escribe «cancelar» y luego «quiero recargar».')
        return
      }
      const details = (message.text ?? '').trim()
      if (new RegExp(`^(?:mejor\\s+)?(?:cancel(?:a|ar)|olv[ií]dalo|d[eé]jalo|no importa)(?:\\s+(?:el\\s+)?(?:retiro\\s+)?${active.code})?[.!\\s]*$`, 'i').test(details)) {
        await this.cancelWithdrawal(active, message.senderJid)
        return
      }
      if (!validWithdrawalDestination(details)) {
        await this.queue(`client:destination:${message.id}`, message.senderJid,
          'Envíame banco, tipo y número de cuenta en un solo mensaje. Para anular el retiro, escribe «cancelar».')
        return
      }
      const withDestination = await this.db.update(requests).set({ status: 'awaiting_client_confirmation', summary: details.slice(0, 1000),
        updatedAt: new Date() }).where(and(eq(requests.id, active.id), eq(requests.status, 'collecting')))
      if (withDestination[0].affectedRows === 1) await recordRequestEvent(this.db, active, { event: 'status_changed', from: 'collecting',
        to: 'awaiting_client_confirmation', actor: 'client', amount: active.requestedAmount, detail: 'cuenta de destino recibida' })
      await this.queue(`client:withdrawal-confirm:${active.id}`, message.senderJid,
        `Confirma tu retiro de ${money(active.requestedAmount)} a esta cuenta:\n${details.slice(0, 1000)}\nResponde «sí» para confirmar o «cancelar» para anularlo. Revisa bien los datos.`)
      return
    }
    if (active?.status === 'awaiting_client_confirmation' && active.kind === 'withdrawal') {
      const decision = clientWithdrawalDecision(message.text ?? '', active.code)
      if (decision === 'cancel') {
        await this.db.transaction(async tx => {
          const updated = await tx.update(requests).set({ status: 'cancelled', updatedAt: new Date() })
            .where(and(eq(requests.id, active.id), eq(requests.status, 'awaiting_client_confirmation')))
          if (updated[0].affectedRows !== 1) return
          await tx.delete(withdrawalLocks).where(eq(withdrawalLocks.requestId, active.id))
          await recordRequestEvent(tx, active, { event: 'status_changed', from: 'awaiting_client_confirmation', to: 'cancelled', actor: 'client',
            detail: 'el cliente anuló el retiro al confirmar' })
        })
        await this.queue(`client:withdrawal-cancelled:${active.id}`, message.senderJid,
          'Listo, cancelé el retiro. No se descontó saldo.')
        return
      }
      if (decision !== 'confirm') {
        await this.queue(`client:withdrawal-clarify:${message.id}`, message.senderJid,
          'Responde «sí» para confirmar el retiro o «cancelar» para anularlo.')
        return
      }
      const updated = await this.db.update(requests).set({ status: 'approved', approvedAmount: active.requestedAmount,
        clientConfirmedAt: new Date(), updatedAt: new Date() })
        .where(and(eq(requests.id, active.id), eq(requests.status, 'awaiting_client_confirmation')))
      if (updated[0].affectedRows === 1) await recordRequestEvent(this.db, active, { event: 'status_changed', from: 'awaiting_client_confirmation',
        to: 'approved', actor: 'client', amount: active.requestedAmount, detail: 'el cliente confirmó el retiro' })
      if (updated[0].affectedRows === 1) await this.queue(`client:withdrawal-accepted:${active.id}`, message.senderJid,
        'Confirmado. Te aviso cuando se descuente.', active.id)
      return
    }
    if (active?.status === 'needs_review' && active.kind === 'withdrawal') {
      const [job] = await this.db.select({ status: webgunJobs.status }).from(webgunJobs)
        .where(eq(webgunJobs.requestId, active.id)).limit(1)
      if (job?.status !== 'done') {
        await this.queue(`client:withdrawal-unverified:${message.id}`, message.senderJid,
          'Tu retiro se está revisando manualmente. No se hará otro descuento.')
        return
      }
      const correction = (message.text ?? '').match(/^datos\s*:\s*(.{8,1000})$/is)?.[1]?.trim()
      if (!correction) {
        await this.queue(`client:withdrawal-review:${message.id}`, message.senderJid,
          'Tu retiro sigue en revisión. Si debes corregir la cuenta, responde «datos: banco, tipo y número». No se hará otro descuento.')
        return
      }
      await this.db.update(requests).set({ summary: correction, updatedAt: new Date() })
        .where(and(eq(requests.id, active.id), eq(requests.status, 'needs_review')))
      await recordRequestEvent(this.db, active, { event: 'destination_corrected', actor: 'client', detail: 'nuevos datos de destino' })
      if (active.assignedAdminId) await this.queue(`admin:withdrawal-correction:${message.id}`, await this.adminJid(active.assignedAdminId),
        `${active.code}: el cliente informó nuevos datos de destino después del descuento WebGun. Verifica antes de transferir:\n${correction}`, active.id)
      await this.queue(`client:withdrawal-correction:${message.id}`, message.senderJid,
        'Recibí los nuevos datos. El administrador los revisará.')
      return
    }

    if (active?.status === 'awaiting_approval' && active.kind === 'recharge') {
      if (message.mediaData) {
        await this.recordAdditionalProof(active, message)
        return
      }
      if (cancelsRecharge(incomingText, active.code)) {
        const cancelled = await this.db.update(requests).set({ status: 'cancelled', nextReminderAt: null, updatedAt: new Date() })
          .where(and(eq(requests.id, active.id), eq(requests.status, 'awaiting_approval')))
        if (cancelled[0].affectedRows === 1) {
          await recordRequestEvent(this.db, active, { event: 'status_changed', from: 'awaiting_approval', to: 'cancelled', actor: 'client',
            detail: 'el cliente anuló la recarga en revisión' })
          if (active.assignedAdminId) await this.queue(`admin:recharge-cancelled:${active.id}`, await this.adminJid(active.assignedAdminId),
            `La recarga ${active.code} fue cancelada por el cliente. No la apruebes ni cargues saldo; conserva el comprobante para revisión.`, active.id)
          await this.queue(`client:recharge-cancelled:${active.id}`, message.senderJid,
            'Cancelé tu recarga. No se cargó saldo.')
        }
        return
      }
      if (clearWithdrawalRequest(incomingText)) {
        await this.queue(`client:recharge-under-review:${message.id}`, message.senderJid,
          await this.agent.blockedReply({ reason: 'recharge_review', requestCode: active.code,
            stage: active.status, nextAction: 'Tu recarga está en revisión; ese monto aún no está disponible para retirar. Puedes esperar o responder «cancelar recarga».' },
          'Tu recarga está en revisión; ese monto aún no está disponible para retirar. Puedes esperar o responder «cancelar recarga».'))
        return
      }
      const corrected = latestRechargeAmount(message.text ?? '')
      if (soundsLikeRechargeCorrection(message.text ?? '') && amountsIn(message.text ?? '').length > 1 && corrected === null) {
        const paused = await this.db.update(requests).set({ status: 'collecting', requestedAmount: null,
          nextReminderAt: null, updatedAt: new Date() })
          .where(and(eq(requests.id, active.id), eq(requests.status, 'awaiting_approval')))
        if (paused[0].affectedRows === 1) {
          await recordRequestEvent(this.db, active, { event: 'status_changed', from: 'awaiting_approval', to: 'collecting', actor: 'client',
            detail: 'varios montos: recarga pausada' })
          if (active.assignedAdminId) await this.queue(`admin:recharge-update:${active.id}:${message.id}`,
            await this.adminJid(active.assignedAdminId),
            `MONTO POR ACLARAR · ${active.code}\nEl cliente mencionó varios montos. La recarga quedó pausada; no apruebes el aviso anterior. Te enviaré el monto aclarado.`, active.id)
          await this.queue(`client:recharge-ambiguous:${message.id}`, message.senderJid,
            'Mencionaste más de un monto. Dime solo el correcto; ya tengo tu comprobante.')
        }
        return
      }
      if (soundsLikeRechargeCorrection(message.text ?? '') && validAmount(corrected) && corrected !== active.requestedAmount) {
        const updated = await this.db.update(requests).set({ requestedAmount: corrected,
          nextReminderAt: new Date(Date.now() + REMINDER_MS), updatedAt: new Date() })
          .where(and(eq(requests.id, active.id), eq(requests.status, 'awaiting_approval')))
        if (updated[0].affectedRows === 1) {
          await recordRequestEvent(this.db, active, { event: 'amount_changed', actor: 'client', amount: corrected, detail: 'corrección en revisión' })
          if (active.assignedAdminId) await this.queue(`admin:recharge-update:${active.id}:${message.id}`,
            await this.adminJid(active.assignedAdminId),
            `MONTO CORREGIDO · ${active.code}\nEl cliente actualizó su recarga a ${money(corrected)}. El aviso anterior quedó desactualizado. Revisa el comprobante y responde a ESTE mensaje para aprobar o rechazar.`, active.id)
          await this.queue(`client:recharge-updated:${message.id}`, message.senderJid,
            `Anoté el cambio: tu recarga ahora es por ${money(corrected)}.`, active.id)
        }
        return
      }
    }

    if (active) {
      const wantsAccess = !message.mediaData && !amountsIn(incomingText).length &&
        (greetingOnly(incomingText) || asksForAccess(incomingText) || mentionsPlaying(incomingText))
      const [linked] = wantsAccess ? await this.db.select({ user: webgunAccounts.webgunUser }).from(webgunAccounts)
        .where(eq(webgunAccounts.contactJid, message.senderJid)).limit(1) : []
      const access = linked ? await this.accessLine(message.senderJid, linked.user, !greetingOnly(incomingText)) : null
      await this.queueWithAccess(`client:pending:${message.id}`, message.senderJid, pendingStatusMessage(active), access)
      return
    }
    const text = (message.text ?? '').trim()
    if (greetingOnly(text) && !message.mediaData) {
      const [linked] = await this.db.select({ user: webgunAccounts.webgunUser }).from(webgunAccounts)
        .where(eq(webgunAccounts.contactJid, message.senderJid)).limit(1)
      const canRegister = this.registrationIsLive(message.senderJid) || this.config.whatsappMode === 'mock'
      const access = linked ? await this.accessLine(message.senderJid, linked.user, false) : null
      const name = linked ? await this.customerName(message.senderJid) : null
      await this.queueWithAccess(`client:${linked ? 'welcome-linked' : canRegister ? 'welcome-new' : 'welcome-unavailable'}:${message.id}`,
        message.senderJid, linked
          ? `¡Hola de nuevo${name ? `, ${name}` : ''}! 👋 Qué bueno verte en Entretenimiento El Refugio. Tu usuario es ${linked.user}. ¿Te ayudo con una recarga, un retiro o alguna consulta?`
          : canRegister ? '¡Hola! 👋 Bienvenido a Entretenimiento El Refugio. ¿Te gustaría crear tu cuenta para empezar a jugar?'
            : '¡Hola! 👋 Bienvenido a Entretenimiento El Refugio. En este momento no estamos creando cuentas por WhatsApp; escríbenos más adelante y con gusto te ayudamos.', access)
      return
    }
    if (asksForAccess(text) && !message.mediaData && !amountsIn(text).length) {
      const [linked] = await this.db.select({ user: webgunAccounts.webgunUser }).from(webgunAccounts)
        .where(eq(webgunAccounts.contactJid, message.senderJid)).limit(1)
      if (linked) {
        await this.queueWithAccess(`client:access:${message.id}`, message.senderJid, `Tu usuario es ${linked.user}.`,
          await this.accessLine(message.senderJid, linked.user, true))
        return
      }
    }
    let acceptedInvite = false
    if (acceptsInvitation(text) && !message.mediaData) {
      const [last] = await this.db.select({ key: outgoingMessages.dedupeKey, status: outgoingMessages.status,
        sentAt: outgoingMessages.sentAt }).from(outgoingMessages)
        .where(eq(outgoingMessages.recipientJid, message.senderJid)).orderBy(desc(outgoingMessages.id)).limit(1)
      acceptedInvite = !!last && last.status === 'sent' && !!last.sentAt &&
        last.sentAt.getTime() > Date.now() - 24 * 60 * 60 * 1000 &&
        (last.key.startsWith('client:welcome-new:') || last.key.startsWith('client:recharge-unlinked:') ||
          last.key.startsWith('client:withdrawal-unlinked:') || last.key.startsWith('client:proof-unlinked:'))
    }
    let intent = acceptedInvite ? { kind: 'registration' as const, amount: null }
      : !text && message.mediaData ? { kind: 'other' as const, amount: null }
        : await this.agent.clientIntent(text)
    const [balanceQuery] = await this.db.select().from(balanceQueries)
      .where(eq(balanceQueries.contactJid, message.senderJid)).limit(1)
    const balanceFresh = !!balanceQuery && balanceQuery.createdAt.getTime() > Date.now() - 15 * 60_000 &&
      ['pending', 'checking', 'ready'].includes(balanceQuery.status)
    const standaloneAmount = rechargeAmount(text)
    if (asksToCashCheque(text) && !message.mediaData) {
      await this.queue(`client:cheque:${message.id}`, message.senderJid,
        '¿Con «cobrar un cheque» te refieres a retirar fondos de tu cuenta de El Refugio? Si es así, escribe «quiero retirar».')
      return
    }
    if (balanceFresh && intent.kind !== 'recharge' && !message.mediaData && claimsNewBalance(text)) {
      const [linked] = await this.db.select({ user: webgunAccounts.webgunUser }).from(webgunAccounts)
        .where(eq(webgunAccounts.contactJid, message.senderJid)).limit(1)
      if (linked) await this.startBalanceQuery(message.senderJid, linked.user, message.id)
      return
    }
    if (balanceFresh && !message.mediaData && ambiguousBalanceAmount(text) && validAmount(standaloneAmount)) {
      await this.queue(`client:balance-ambiguous:${message.id}`, message.senderJid,
        `¿${money(standaloneAmount)} es tu saldo nuevo o el monto que quieres retirar? Responde «cambió mi saldo» para verificarlo en Entretenimiento El Refugio, o «quiero retirar ${money(standaloneAmount)}» si es el monto.`)
      return
    }
    if (balanceFresh && intent.kind === 'other' && soundsLikeAmountReply(text) && validAmount(standaloneAmount)) {
      intent = { kind: 'withdrawal', amount: standaloneAmount }
    }
    const proof = await this.cachedProof(message.senderJid)
    if (proof && intent.kind === 'other' && soundsLikeRechargeCorrection(text) && validAmount(latestRechargeAmount(text))) {
      intent = { kind: 'recharge', amount: latestRechargeAmount(text) }
    }
    if (intent.kind === 'other' && message.mediaData) {
      const [linked] = await this.db.select({ user: webgunAccounts.webgunUser }).from(webgunAccounts)
        .where(eq(webgunAccounts.contactJid, message.senderJid)).limit(1)
      // Una foto de un cliente con cuenta inicia una recarga: el admin la revisa y define el monto.
      if (linked) intent = { kind: 'recharge', amount: null }
    }
    if (intent.kind === 'other') {
      if (message.mediaData) {
        const [linked] = await this.db.select({ user: webgunAccounts.webgunUser }).from(webgunAccounts)
          .where(eq(webgunAccounts.contactJid, message.senderJid)).limit(1)
        if (!linked) {
          await this.queue(`client:proof-unlinked:${message.id}`, message.senderJid,
            'Recibí la imagen, pero todavía no veo una cuenta asociada a este WhatsApp. ¿Te gustaría crearla para empezar?')
          return
        }
        const previousProof = await this.cachedProof(message.senderJid)
        if (await this.rememberProof(message)) {
          if (balanceFresh) await this.db.update(balanceQueries).set({ status: 'consumed', updatedAt: new Date() })
            .where(and(eq(balanceQueries.contactJid, message.senderJid), eq(balanceQueries.queryId, balanceQuery.queryId),
              inArray(balanceQueries.status, ['pending', 'checking', 'ready'])))
          await this.queue(`client:proof-saved:${message.id}`, message.senderJid,
            previousProof
              ? '¡Gracias! Guardé esta última imagen como el comprobante en espera para tu próxima recarga; reemplazó la foto anterior que aún no estaba asociada a una solicitud. Ahora dime cuánto transferiste.'
              : '¡Gracias! Guardé tu comprobante para la recarga. Ahora dime cuánto transferiste; no hace falta que envíes la foto otra vez.')
        } else await this.queue(`client:proof-invalid:${message.id}`, message.senderJid,
          'No pude guardar esa imagen. Envíame un comprobante JPG, PNG, WebP o PDF de menor tamaño.')
        return
      }
      if (balanceFresh && (balanceQuery.status === 'pending' || balanceQuery.status === 'checking')) {
        await this.queue(`client:balance-wait:${message.id}`, message.senderJid,
          'Todavía estoy consultando tu saldo. Te escribiré apenas tenga el dato. ✨')
        return
      }
      if (balanceFresh && balanceQuery.status === 'ready' && balanceQuery.balance !== null) {
        const minimum = await this.withdrawalMinimumFor(message.senderJid)
        await this.queue(`client:balance-repeat:${message.id}`, message.senderJid,
          balanceQuery.balance < minimum ? await this.lowBalanceReply(balanceQuery, minimum)
            : `${balanceReadyMessage(balanceQuery.balance)}${minimumNote(minimum)}`)
        return
      }
      if (proof) {
        await this.queue(`client:proof-amount:${message.id}`, message.senderJid,
          'Ya tengo tu comprobante. Dime el monto de la recarga en pesos, por ejemplo «14 mil» o «14.000».')
        return
      }
      await this.queue(`client:help:${message.id}`, message.senderJid, await this.agent.helpMessage(text))
      return
    }
    if (intent.kind === 'registration') {
      const [linked] = await this.db.select({ user: webgunAccounts.webgunUser }).from(webgunAccounts)
        .where(eq(webgunAccounts.contactJid, message.senderJid)).limit(1)
      if (linked) {
        const name = await this.customerName(message.senderJid)
        await this.queueWithAccess(`client:linked:${message.id}`, message.senderJid,
          `¡Hola de nuevo${name ? `, ${name}` : ''}! 👋 Ya tienes tu cuenta en Entretenimiento El Refugio. Tu usuario es ${linked.user}. Si quieres seguir jugando, puedo ayudarte a recargar o solicitar un retiro.`,
          await this.accessLine(message.senderJid, linked.user, true))
        return
      }
    }
    if (intent.kind === 'recharge') {
      if (balanceFresh) await this.db.update(balanceQueries).set({ status: 'consumed', updatedAt: new Date() })
        .where(and(eq(balanceQueries.contactJid, message.senderJid), eq(balanceQueries.queryId, balanceQuery.queryId),
          inArray(balanceQueries.status, ['pending', 'checking', 'ready'])))
      if (!this.rechargeIsLive(message.senderJid) && this.config.whatsappMode === 'evolution') {
        await this.queue(`client:recharge-disabled:${message.id}`, message.senderJid,
          await this.agent.blockedReply({ reason: 'operation_disabled', stage: 'recharge',
            nextAction: 'Las recargas por WhatsApp no están disponibles ahora. Escríbenos más adelante para consultar.' },
          'Las recargas por WhatsApp todavía no están disponibles. Escríbenos más adelante para consultar.'))
        return
      }
      const [linked] = await this.db.select({ user: webgunAccounts.webgunUser }).from(webgunAccounts)
        .where(eq(webgunAccounts.contactJid, message.senderJid)).limit(1)
      if (!linked) {
        await this.queue(`client:recharge-unlinked:${message.id}`, message.senderJid,
          'Todavía no veo una cuenta de Entretenimiento El Refugio asociada a este WhatsApp. ¿Te gustaría crear una para empezar?')
        return
      }
      if (!message.mediaData && !proof && !await this.transferInstructions()) {
        await this.queue(`client:recharge-unavailable:${message.id}`, message.senderJid,
          'Los datos de transferencia para recargas todavía no están disponibles. Inténtalo más tarde o consulta al administrador.')
        return
      }
    }
    if (intent.kind === 'withdrawal') {
      if (!this.withdrawalIsLive(message.senderJid) && this.config.whatsappMode === 'evolution') {
        await this.queue(`client:withdrawal-disabled:${message.id}`, message.senderJid,
          await this.agent.blockedReply({ reason: 'operation_disabled', stage: 'withdrawal',
            nextAction: 'Los retiros por WhatsApp no están disponibles ahora. Escríbenos más adelante para consultar.' },
          'Los retiros por WhatsApp todavía no están disponibles. Escríbenos más adelante para consultar.'))
        return
      }
      const [linked] = await this.db.select({ user: webgunAccounts.webgunUser }).from(webgunAccounts)
        .where(eq(webgunAccounts.contactJid, message.senderJid)).limit(1)
      if (!linked) {
        await this.queue(`client:withdrawal-unlinked:${message.id}`, message.senderJid,
          'Todavía no veo una cuenta de Entretenimiento El Refugio asociada a este WhatsApp. ¿Te gustaría crear una para empezar?')
        return
      }
      const amount = withdrawalAmount(text)
      const minimum = await this.withdrawalMinimumFor(message.senderJid)
      if (amount === null) {
        if (balanceFresh && (balanceQuery.status === 'pending' || balanceQuery.status === 'checking')) {
          await this.queue(`client:balance-wait:${message.id}`, message.senderJid,
            'Todavía estoy consultando tu saldo. Te escribiré apenas tenga el dato. ✨')
        } else if (balanceFresh && balanceQuery.status === 'ready' && balanceQuery.balance !== null) {
          await this.queue(`client:balance-repeat:${message.id}`, message.senderJid,
            balanceQuery.balance < minimum ? await this.lowBalanceReply(balanceQuery, minimum)
              : `${balanceReadyMessage(balanceQuery.balance)}${minimumNote(minimum)}`)
        } else await this.startBalanceQuery(message.senderJid, linked.user, message.id)
        return
      }
      if (!allowedWithdrawalAmount(amount, minimum)) {
        await this.queue(`client:min:${message.id}`, message.senderJid,
          await this.agent.blockedReply({ reason: 'minimum_withdrawal', minimumWithdrawal: minimum,
            nextAction: amount >= minimum ? 'Ese monto supera el máximo permitido. Dime un monto menor y revisaré si tu saldo alcanza.'
              : `Tu primer retiro debe ser de al menos ${money(minimum)}. Dime un monto desde ese valor y revisaré si tu saldo alcanza.` },
          amount >= minimum ? 'Ese monto supera el máximo permitido. Dime un monto menor y te ayudo a continuar.'
            : `Tu primer retiro debe ser de al menos ${money(minimum)}. Dime un monto válido y te ayudo a continuar.`))
        return
      }
      if (balanceFresh && (balanceQuery.status === 'pending' || balanceQuery.status === 'checking')) {
        await this.queue(`client:balance-wait:${message.id}`, message.senderJid,
          'Todavía estoy verificando tu saldo en Entretenimiento El Refugio. Te escribiré apenas tenga el dato; después podrás indicar el monto del retiro.')
        return
      }
      if (balanceFresh && balanceQuery.status === 'ready' && balanceQuery.balance !== null && amount > balanceQuery.balance) {
        await this.queue(`client:balance-insufficient:${message.id}`, message.senderJid,
          await this.lowBalanceReply(balanceQuery, minimum, amount))
        return
      }
      const id = randomUUID(), requestCode = code()
      try {
        await this.db.transaction(async tx => {
          await tx.insert(requests).values({ id, code: requestCode, contactJid: message.senderJid,
            kind: 'withdrawal', status: 'collecting', requestedAmount: amount })
          await tx.insert(withdrawalLocks).values({ contactJid: message.senderJid, requestId: id })
          await recordRequestEvent(tx, { id, code: requestCode, contactJid: message.senderJid, kind: 'withdrawal' },
            { event: 'created', to: 'collecting', actor: 'client', amount })
          if (balanceFresh) await tx.update(balanceQueries).set({ status: 'consumed', updatedAt: new Date() })
            .where(and(eq(balanceQueries.contactJid, message.senderJid), eq(balanceQueries.queryId, balanceQuery.queryId),
              inArray(balanceQueries.status, ['pending', 'checking', 'ready'])))
          if (balanceFresh) await tx.delete(outgoingMessages)
            .where(and(eq(outgoingMessages.dedupeKey, `client:balance:${balanceQuery.queryId}`), eq(outgoingMessages.status, 'pending')))
        })
      } catch (error) {
        if (!duplicate(error)) throw error
        const [lock] = await this.db.select({ requestId: withdrawalLocks.requestId }).from(withdrawalLocks)
          .where(eq(withdrawalLocks.contactJid, message.senderJid)).limit(1)
        const [pending] = lock ? await this.db.select({ code: requests.code }).from(requests)
          .where(eq(requests.id, lock.requestId)).limit(1) : []
        await this.queue(`client:withdrawal-locked:${message.id}`, message.senderJid,
          'Ya tienes un retiro en curso. Debe terminar antes de pedir otro.')
        return
      }
      await this.queue(`client:new:${id}`, message.senderJid,
        `Retiro de ${money(amount)} para ${linked.user}. Envíame en un solo mensaje el banco, tipo y número de la cuenta donde quieres recibirlo.`)
      return
    }
    const amount = intent.kind === 'registration' ? 5000
      : intent.kind === 'recharge' ? latestRechargeAmount(message.text ?? '')
        : validAmount(intent.amount) ? intent.amount : null
    const knownName = intent.kind === 'registration' ? await this.customerName(message.senderJid) : null
    const status = intent.kind === 'registration' && knownName ? 'awaiting_approval' : 'collecting'
    const id = randomUUID()
    const requestCode = code()
    await this.db.insert(requests).values({ id, code: requestCode, contactJid: message.senderJid,
      kind: intent.kind, status, requestedAmount: amount, summary: message.text?.slice(0, 1000),
      nextReminderAt: status === 'awaiting_approval' ? new Date(Date.now() + REMINDER_MS) : null })
    await recordRequestEvent(this.db, { id, code: requestCode, contactJid: message.senderJid, kind: intent.kind },
      { event: 'created', to: status, actor: 'client', amount, detail: knownName ? 'nombre ya conocido' : null })
    if (intent.kind === 'registration') {
      await this.queue(`client:new:${id}`, message.senderJid, knownName
        ? `¡Listo, ${knownName}! ✨ Pedí tu cuenta. Te aviso cuando esté creada.${this.registrationIsLive(message.senderJid) ? '' : ' (Simulación)'}`
        : '¡Genial! ✨ Para crear tu cuenta, ¿cómo te llamas? Puede ser tu nombre o apodo.')
    } else if (intent.kind === 'recharge') {
      const instructions = await this.transferInstructions()
      const proofMessage = message.mediaData ? message : proof ? { ...message, mediaData: proof.mediaData, mediaMime: proof.mediaMime } : null
      const proofReceived = proofMessage ? await this.storeRechargeProof({ id, code: requestCode, assignedAdminId: null }, proofMessage) : false
      if (proof && proofReceived && !message.mediaData) await this.db.delete(pendingRechargeProofs)
        .where(and(eq(pendingRechargeProofs.contactJid, message.senderJid), eq(pendingRechargeProofs.sourceMessageId, proof.sourceMessageId)))
      if (proofMessage && !proofReceived) return
      if (proofReceived) {
        await this.db.update(requests).set({ status: 'awaiting_approval',
          nextReminderAt: new Date(Date.now() + REMINDER_MS), updatedAt: new Date() })
          .where(and(eq(requests.id, id), eq(requests.status, 'collecting')))
        await recordRequestEvent(this.db, { id, code: requestCode, contactJid: message.senderJid, kind: 'recharge' },
          { event: 'status_changed', from: 'collecting', to: 'awaiting_approval', actor: 'client', amount, detail: 'comprobante recibido' })
      }
      await this.queue(`client:new:${id}`, message.senderJid,
        proofReceived
          ? `Recibí tu comprobante${validAmount(amount) ? ` por ${money(amount)}` : ''}. Te aviso cuando esté cargado.${this.rechargeIsLive(message.senderJid) ? '' : ' (Simulación)'}`
          : `Para recargar, transfiere a:\n${instructions}\n${validAmount(amount) ? `Monto: ${money(amount)}. ` : ''}Luego envíame la foto del comprobante.${this.rechargeIsLive(message.senderJid) ? '' : ' (Simulación)'}`)
    } else {
      await this.queue(`client:new:${id}`, message.senderJid, `Retiro de ${money(amount)}: envíame los datos de la cuenta de destino en un solo mensaje. (Simulación)`)
    }
  }

  private async adminJid(id: string): Promise<string> {
    const [admin] = await this.db.select({ jid: admins.whatsappJid }).from(admins).where(eq(admins.id, id)).limit(1)
    if (!admin?.jid) throw new Error('Administrador sin WhatsApp vinculado')
    return admin.jid
  }

  private async receivePayoutAdmin(message: Incoming, target: Request, adminId: string, input: string) {
    const [job] = await this.db.select({ status: webgunJobs.status }).from(webgunJobs)
      .where(eq(webgunJobs.requestId, target.id)).limit(1)
    if (job?.status !== 'done') {
      const decision = manualDebitDecision(input)
      if (job?.status === 'needs_review' && target.status === 'needs_review' && decision === 'debited') {
        const resolved = await this.db.transaction(async tx => {
          const updated = await tx.update(webgunJobs).set({ status: 'done', errorCode: 'MANUALLY_CONFIRMED',
            updatedAt: new Date() }).where(and(eq(webgunJobs.requestId, target.id), eq(webgunJobs.status, 'needs_review')))
          if (updated[0].affectedRows !== 1) return false
          const requestUpdated = await tx.update(requests).set({ status: 'awaiting_payout', nextReminderAt: new Date(Date.now() + REMINDER_MS),
            updatedAt: new Date() }).where(and(eq(requests.id, target.id), eq(requests.status, 'needs_review')))
          if (requestUpdated[0].affectedRows !== 1) throw new Error('Estado de retiro cambió durante la conciliación')
          await recordAdminAudit(tx, { adminId, event: 'withdrawal.debit_manually_confirmed', requestId: target.id })
          await recordRequestEvent(tx, target, { event: 'status_changed', from: 'needs_review', to: 'awaiting_payout', actor: 'admin', adminId,
            amount: target.approvedAmount, detail: 'descuento confirmado manualmente' })
          return true
        })
        if (resolved) await this.queue(`client:withdrawal-manually-confirmed:${target.id}`, target.contactJid,
          'Se confirmó el descuento de tu retiro. La transferencia sigue pendiente.', target.id)
        await this.queue(`admin:withdrawal-manually-confirmed:${message.id}`, message.senderJid,
          resolved ? `${target.code}: descuento conciliado; ahora corresponde realizar la transferencia.` : `${target.code}: ya fue resuelta.`)
        return
      }
      if (job?.status === 'needs_review' && target.status === 'needs_review' && decision === 'not_debited') {
        const resolved = await this.db.transaction(async tx => {
          const updated = await tx.update(webgunJobs).set({ status: 'done', errorCode: 'NO_DEBIT_CONFIRMED',
            updatedAt: new Date() }).where(and(eq(webgunJobs.requestId, target.id), eq(webgunJobs.status, 'needs_review')))
          if (updated[0].affectedRows !== 1) return false
          const requestUpdated = await tx.update(requests).set({ status: 'cancelled', updatedAt: new Date() })
            .where(and(eq(requests.id, target.id), eq(requests.status, 'needs_review')))
          if (requestUpdated[0].affectedRows !== 1) throw new Error('Estado de retiro cambió durante la conciliación')
          await tx.delete(withdrawalLocks).where(eq(withdrawalLocks.requestId, target.id))
          await recordAdminAudit(tx, { adminId, event: 'withdrawal.no_debit_manually_confirmed', requestId: target.id })
          await recordRequestEvent(tx, target, { event: 'status_changed', from: 'needs_review', to: 'cancelled', actor: 'admin', adminId,
            detail: 'sin descuento: solicitud cerrada' })
          return true
        })
        if (resolved) await this.queue(`client:withdrawal-no-debit:${target.id}`, target.contactJid,
          'Revisamos tu cuenta: el retiro no descontó saldo. Puedes pedir uno nuevo.', target.id)
        await this.queue(`admin:withdrawal-no-debit:${message.id}`, message.senderJid,
          resolved ? `${target.code}: sin descuento confirmado; solicitud cerrada.` : `${target.code}: ya fue resuelta.`)
        return
      }
      await this.queue(`admin:payout-unverified:${message.id}`, message.senderJid,
        `${target.code}: el descuento WebGun no está confirmado. Revisa el saldo y responde «descuento confirmado ${target.code}» o «sin descuento ${target.code}». No transfieras hasta conciliarlo.`)
      return
    }
    const decision = payoutAdminDecision(input, !!message.mediaData)
    if (decision === 'unclear') {
      await this.queue(`admin:payout-clarify:${message.id}`, message.senderJid,
        `${target.code}: responde «transferido» o envía el comprobante si ya pagaste; si hay un problema, escribe «error: motivo».`)
      return
    }
    if (decision === 'problem') {
      const reason = input.slice(0, 500) || 'El administrador reportó un problema con la cuenta de destino.'
      const updated = await this.db.update(requests).set({ status: 'needs_review', adminReason: reason,
        nextReminderAt: null, updatedAt: new Date() })
        .where(and(eq(requests.id, target.id), inArray(requests.status, ['awaiting_payout', 'needs_review']), eq(requests.assignedAdminId, adminId)))
      if (updated[0].affectedRows === 1) {
        await recordRequestEvent(this.db, target, { event: 'status_changed', from: target.status, to: 'needs_review', actor: 'admin', adminId,
          detail: `problema al transferir: ${reason}` })
        await recordAdminAudit(this.db, { adminId, event: 'withdrawal.payout_problem', requestId: target.id, detail: reason })
        await this.queue(`client:payout-problem:${message.id}`, target.contactJid,
          `Tu retiro está en revisión por un problema al transferir: ${reason}. No se descontará otra vez. Para corregir la cuenta, responde «datos: banco, tipo y número».`, target.id)
        await this.queue(`admin:payout-problem:${message.id}`, message.senderJid,
          `${target.code}: quedó en revisión. No se devolverá saldo automáticamente ni se hará otro descuento.`, target.id)
      }
      return
    }
    let mediaData = message.mediaData, mediaMime = message.mediaMime
    if (mediaData && mediaMime) {
      if (mediaData.startsWith('{') && this.config.whatsappMode === 'evolution') {
        const retrieved = await this.evolution.getMedia(JSON.parse(mediaData) as Record<string, unknown>)
        mediaData = retrieved.base64
        mediaMime = retrieved.mimetype
      }
      if (!['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(mediaMime ?? '') || mediaData.length > 4_000_000) {
        await this.queue(`admin:payout-proof-invalid:${message.id}`, message.senderJid,
          `${target.code}: el comprobante debe ser JPG, PNG, WebP o PDF de menor tamaño. Envíalo otra vez o confirma por texto.`)
        return
      }
    }
    const completed = await this.db.transaction(async tx => {
      const updated = await tx.update(requests).set({ status: 'completed', hasProof: mediaData && mediaMime ? 1 : target.hasProof,
        nextReminderAt: null, updatedAt: new Date() })
        .where(and(eq(requests.id, target.id), inArray(requests.status, ['awaiting_payout', 'needs_review']), eq(requests.assignedAdminId, adminId)))
      if (updated[0].affectedRows !== 1) return false
      await tx.delete(withdrawalLocks).where(eq(withdrawalLocks.requestId, target.id))
      await recordAdminAudit(tx, { adminId, event: 'withdrawal.payout_confirmed', requestId: target.id,
        detail: mediaData && mediaMime ? 'con comprobante' : 'sin comprobante' })
      await recordRequestEvent(tx, target, { event: 'status_changed', from: target.status, to: 'completed', actor: 'admin', adminId,
        amount: target.approvedAmount, detail: 'transferencia informada por el administrador' })
      await tx.insert(outgoingMessages).values({ dedupeKey: `client:payout-complete:${target.id}`,
        requestId: target.id, recipientJid: target.contactJid,
        body: `✅ Tu retiro de ${money(target.approvedAmount)} fue transferido.` })
      if (mediaData && mediaMime) await tx.insert(outgoingMessages).values({ dedupeKey: `client:payout-proof:${target.id}`,
        requestId: target.id, recipientJid: target.contactJid,
        body: 'Comprobante de tu retiro', mediaData, mediaMime })
      return true
    })
    await this.queue(`admin:payout-confirmed:${message.id}`, message.senderJid,
      completed ? `✅ ${target.code} · Retiro finalizado` : `${target.code} ya estaba resuelta.`)
  }

  private async receiveAdmin(message: Incoming, adminId: string) {
    let target: Request | undefined
    const codeMatch = message.text?.match(/\bR[0-9A-F]{8}\b/i)?.[0]?.toUpperCase()
    if (codeMatch) {
      [target] = await this.db.select().from(requests).where(eq(requests.code, codeMatch)).limit(1)
    }
    if (!target && message.quotedMessageId) {
      const [quoted] = await this.db.select({ requestId: outgoingMessages.requestId }).from(outgoingMessages)
        .where(and(eq(outgoingMessages.remoteMessageId, message.quotedMessageId), eq(outgoingMessages.recipientJid, message.senderJid))).limit(1)
      if (quoted?.requestId) {
        [target] = await this.db.select().from(requests).where(eq(requests.id, quoted.requestId)).limit(1)
      }
    }
    if (target?.assignedAdminId === adminId && target.kind === 'withdrawal' &&
        (target.status === 'awaiting_payout' || target.status === 'needs_review')) {
      const input = message.text?.replace(/\bR[0-9A-F]{8}\b/ig, '').trim() ?? ''
      await this.receivePayoutAdmin(message, target, adminId, input)
      return
    }
    if (!target || target.assignedAdminId !== adminId || target.status !== 'awaiting_approval') {
      await this.queue(`admin:unmatched:${message.id}`, message.senderJid, 'No pude asociar esa respuesta a una solicitud pendiente asignada a ti. Responde al mensaje de la solicitud o escribe su código, por ejemplo R1234ABCD.')
      return
    }
    const input = message.text?.replace(/\bR[0-9A-F]{8}\b/ig, '').trim() ?? ''
    const intent = await this.agent.adminIntent(input)
    if (intent.decision === 'unclear') {
      await this.queue(`admin:clarify:${message.id}`, message.senderJid, `No pude confirmar tu decisión para ${target.code}. Responde «sí» para aprobar o «rechazo: motivo» para rechazar.`)
      return
    }
    if (target.kind === 'recharge') {
      const [proofUpdate] = await this.db.select({ remoteMessageId: outgoingMessages.remoteMessageId,
        status: outgoingMessages.status }).from(outgoingMessages)
        .where(and(eq(outgoingMessages.requestId, target.id), eq(outgoingMessages.recipientJid, message.senderJid),
          like(outgoingMessages.dedupeKey, `admin:recharge-proof-update:${target.id}:%`)))
        .orderBy(desc(outgoingMessages.id)).limit(1)
      if (!correctedProofDecisionAllowed(proofUpdate, message.quotedMessageId)) {
        await this.queue(`admin:stale-proof:${message.id}`, message.senderJid,
          `${target.code}: el cliente envió otra imagen. Revisa ambos comprobantes y responde al último aviso «COMPROBANTE POR ACLARAR» antes de aprobar o rechazar.`)
        return
      }
      const [latestUpdate] = await this.db.select({ remoteMessageId: outgoingMessages.remoteMessageId,
        status: outgoingMessages.status }).from(outgoingMessages)
        .where(and(eq(outgoingMessages.requestId, target.id), eq(outgoingMessages.recipientJid, message.senderJid),
          like(outgoingMessages.dedupeKey, `admin:recharge-update:${target.id}:%`)))
        .orderBy(desc(outgoingMessages.id)).limit(1)
      if (!updatedRechargeDecisionAllowed(latestUpdate, message.quotedMessageId, intent.decision, intent.amount)) {
        await this.queue(`admin:stale-recharge:${message.id}`, message.senderJid,
          `${target.code}: el cliente corrigió el monto a ${money(target.requestedAmount)}. Responde al último aviso de corrección o escribe «aprobar con ${target.requestedAmount} ${target.code}».`)
        return
      }
    }
    const amount = intent.amount ?? target.requestedAmount
    if (intent.decision === 'approve' && target.kind === 'recharge' && !validAmount(amount)) {
      await this.queue(`admin:amount-missing:${message.id}`, message.senderJid,
        `${target.code}: indica el monto a cargar, por ejemplo «sí 15000».`)
      return
    }
    if (intent.decision === 'approve' && (!validAmount(amount) || target.kind === 'withdrawal' && amount !== target.requestedAmount ||
        target.kind === 'recharge' && (!target.hasProof || amount > 99_999_999) ||
        target.kind === 'withdrawal' && !allowedWithdrawalAmount(amount))) {
      await this.queue(`admin:amount:${message.id}`, message.senderJid, `No puedo aprobar ${target.code}: el monto no es válido o la recarga no tiene comprobante.`)
      return
    }
    const nextStatus = intent.decision === 'approve' ? 'approved' : 'rejected'
    const result = await this.db.transaction(async tx => {
      const updated = await tx.update(requests).set({ status: nextStatus, approvedAmount: intent.decision === 'approve' ? amount : null,
        adminReason: intent.decision === 'reject' ? intent.reason.slice(0, 500) : null, nextReminderAt: null, updatedAt: new Date() })
        .where(and(eq(requests.id, target.id), eq(requests.status, 'awaiting_approval'), eq(requests.assignedAdminId, adminId)))
      if (updated[0].affectedRows !== 1) return false
      await recordAdminAudit(tx, { adminId, event: intent.decision === 'approve' ? 'request.approved' : 'request.rejected',
        requestId: target.id, detail: intent.decision === 'approve' ? `monto ${amount}` : intent.reason })
      await recordRequestEvent(tx, target, { event: 'status_changed', from: 'awaiting_approval', to: nextStatus, actor: 'admin', adminId,
        amount: intent.decision === 'approve' ? amount : null,
        detail: intent.decision === 'reject' ? intent.reason : amount !== target.requestedAmount ? 'monto ajustado por el administrador' : null })
      return true
    })
    const realRegistration = target.kind === 'registration' && this.registrationIsLive(target.contactJid)
    const realRecharge = target.kind === 'recharge' && this.rechargeIsLive(target.contactJid)
    if (result && intent.decision === 'approve' && (realRegistration || realRecharge)) return
    await this.queue(`admin:decision:${message.id}`, message.senderJid, !result ? `${target.code} ya estaba resuelta.`
      : intent.decision === 'approve' ? `✅ ${target.code} · Aprobada por ${money(amount)} (simulación)`
        : `❌ ${target.code} · Rechazada`)
  }

  private async processIncoming(message: Incoming) {
    const [admin] = await this.db.select({ id: admins.id }).from(admins).where(and(eq(admins.whatsappJid, message.senderJid), eq(admins.active, true))).limit(1)
    if (admin) await this.receiveAdmin(message, admin.id)
    else await this.receiveClient(message)
  }

  private async claimIncoming(): Promise<Incoming[] | null> {
    const now = new Date()
    const eligible = or(eq(incomingMessages.status, 'pending'), and(eq(incomingMessages.status, 'processing'), lt(incomingMessages.leaseUntil, now)))
    const adminRows = await this.db.select({ jid: admins.whatsappJid }).from(admins).where(eq(admins.active, true))
    const adminJids = adminRows.map(row => row.jid).filter((jid): jid is string => !!jid)
    const [adminMessage] = adminJids.length ? await this.db.select().from(incomingMessages)
      .where(and(eligible, inArray(incomingMessages.senderJid, adminJids))).orderBy(asc(incomingMessages.id)).limit(1) : []
    let batch: Incoming[] | undefined = adminMessage ? [adminMessage] : undefined
    if (!batch) {
      const candidates = await this.db.select().from(incomingMessages).where(eligible).orderBy(asc(incomingMessages.id)).limit(100)
      const seen = new Set<string>()
      for (const candidate of candidates) {
        if (adminJids.includes(candidate.senderJid) || seen.has(candidate.senderJid)) continue
        seen.add(candidate.senderJid)
        const active = await this.pendingFor(candidate.senderJid)
        if (active?.kind === 'withdrawal' && active.status === 'awaiting_client_confirmation') {
          batch = [candidate]
          break
        }
        const grouped = await this.db.select().from(incomingMessages).where(and(eligible,
          eq(incomingMessages.senderJid, candidate.senderJid),
          lte(incomingMessages.createdAt, new Date(candidate.createdAt.getTime() + MAX_WAIT_MS))))
          .orderBy(asc(incomingMessages.id)).limit(MAX_BATCH_MESSAGES)
        if (batchReady(grouped, now)) { batch = grouped; break }
      }
    }
    if (!batch?.length) return null
    try {
      await this.db.transaction(async tx => {
        const updated = await tx.update(incomingMessages).set({ status: 'processing', leaseUntil: new Date(Date.now() + 60_000),
          attempts: sql`${incomingMessages.attempts} + 1` })
          .where(and(inArray(incomingMessages.id, batch.map(item => item.id)), eligible))
        if (updated[0].affectedRows !== batch.length) throw new ClaimConflict('Otro proceso tomó los mensajes')
      })
    } catch (error) {
      if (error instanceof ClaimConflict) return null
      throw error
    }
    return batch
  }

  private async processInbox() {
    for (let i = 0; i < 10; i++) {
      const batch = await this.claimIncoming()
      if (!batch) break
      const message = batch.length === 1 ? batch[0] : combineMessages(batch)
      const ids = batch.map(item => item.id)
      try {
        await this.processIncoming(message)
        await this.db.update(incomingMessages).set({ status: 'done', leaseUntil: null, mediaData: null })
          .where(inArray(incomingMessages.id, ids))
      } catch (error) {
        const attempts = Math.max(...batch.map(item => item.attempts))
        await this.db.update(incomingMessages).set({ status: attempts >= 4 ? 'failed' : 'processing',
          leaseUntil: new Date(Date.now() + Math.min(60_000, 5_000 * (attempts + 1))) })
          .where(inArray(incomingMessages.id, ids))
        throw error
      }
    }
  }

  private async assignAndNotify() {
    const available = await this.db.select({ id: admins.id, jid: admins.whatsappJid }).from(admins).where(eq(admins.active, true))
    const connected = available.filter((admin): admin is { id: string; jid: string } => !!admin.jid)
    if (!connected.length) return
    const allPending = await this.db.select({ id: requests.id, assignedAdminId: requests.assignedAdminId }).from(requests)
      .where(inArray(requests.status, ['awaiting_approval', 'awaiting_payout']))
    const load = new Map(connected.map(admin => [admin.id, allPending.filter(request => request.assignedAdminId === admin.id).length]))
    const totals = await this.db.select({ adminId: requests.assignedAdminId, total: sql<number>`count(*)` }).from(requests).groupBy(requests.assignedAdminId)
    const assignedCount = new Map(totals.map(item => [item.adminId, Number(item.total)]))
    const unassigned = await this.db.select().from(requests).where(and(inArray(requests.status, ['awaiting_approval', 'awaiting_payout']), isNull(requests.assignedAdminId))).limit(20)
    for (const request of unassigned) {
      const chosen = [...connected].sort((a, b) => (load.get(a.id)! - load.get(b.id)!) ||
        ((assignedCount.get(a.id) ?? 0) - (assignedCount.get(b.id) ?? 0)) || a.id.localeCompare(b.id))[0]
      const updated = await this.db.update(requests).set({ assignedAdminId: chosen.id, updatedAt: new Date() })
        .where(and(eq(requests.id, request.id), isNull(requests.assignedAdminId)))
      if (updated[0].affectedRows === 1) {
        await recordRequestEvent(this.db, request, { event: 'admin_assigned', actor: 'system', adminId: chosen.id })
        load.set(chosen.id, load.get(chosen.id)! + 1)
        assignedCount.set(chosen.id, (assignedCount.get(chosen.id) ?? 0) + 1)
      }
    }
    const assigned = await this.db.select().from(requests).where(inArray(requests.status, ['awaiting_approval', 'awaiting_payout'])).limit(100)
    for (const request of assigned) {
      if (!request.assignedAdminId) continue
      const jid = await this.adminJid(request.assignedAdminId)
      if (request.status === 'awaiting_payout') {
        const [account] = await this.db.select({ user: webgunAccounts.webgunUser }).from(webgunAccounts)
          .where(eq(webgunAccounts.contactJid, request.contactJid)).limit(1)
        await this.queue(`admin:payout:${request.id}:${jid}`, jid,
          `RETIRO · ${request.code}\n✅ Descontado ${money(request.approvedAmount)} a ${account?.user ?? phone(request.contactJid)}\nCuenta destino:\n${request.summary ?? 'sin datos'}\nResponde «transferido» o envía el comprobante. Problema: «error: motivo».`, request.id)
        continue
      }
      const live = request.kind === 'registration' ? this.registrationIsLive(request.contactJid)
        : request.kind === 'recharge' ? this.rechargeIsLive(request.contactJid) : false
      const [account] = request.kind === 'recharge'
        ? await this.db.select({ user: webgunAccounts.webgunUser }).from(webgunAccounts)
          .where(eq(webgunAccounts.contactJid, request.contactJid)).limit(1) : []
      const name = await this.customerName(request.contactJid)
      await this.queue(`admin:request:${request.id}:${jid}`, jid,
        `${label(request.kind).toUpperCase()}${live ? '' : ' (simulación)'} · ${request.code}\n${name ? `${name} · ` : ''}${account ? `${account.user} · ` : ''}${phone(request.contactJid)}\n${request.kind === 'recharge'
          ? `${request.requestedAmount === null ? 'Monto: no indicado' : `Monto indicado: ${money(request.requestedAmount)}`} · foto adjunta\nResponde «sí 15000» con el monto o «rechazo: motivo».`
          : `Saldo inicial: ${money(request.requestedAmount)}\nResponde «sí», «sí MONTO» o «rechazo: motivo».`}`, request.id)
      if (request.kind === 'recharge' && request.hasProof) {
        await this.db.update(outgoingMessages).set({ recipientJid: jid }).where(eq(outgoingMessages.dedupeKey, `proof:${request.id}`))
        await this.db.update(outgoingMessages).set({ recipientJid: jid }).where(and(eq(outgoingMessages.requestId, request.id),
          eq(outgoingMessages.recipientJid, 'UNASSIGNED'), like(outgoingMessages.dedupeKey, `proof-correction:${request.id}:%`)))
        await this.db.update(outgoingMessages).set({ recipientJid: jid }).where(and(eq(outgoingMessages.requestId, request.id),
          eq(outgoingMessages.recipientJid, 'UNASSIGNED'), like(outgoingMessages.dedupeKey, `admin:recharge-proof-update:${request.id}:%`)))
      }
    }
  }

  private async finalizeDecisions() {
    const approved = await this.db.select().from(requests).where(eq(requests.status, 'approved')).limit(100)
    for (const request of approved) {
      if (request.kind === 'withdrawal' && this.withdrawalIsLive(request.contactJid)) {
        await this.db.transaction(async tx => {
          const updated = await tx.update(requests).set({ status: 'processing', updatedAt: new Date() })
            .where(and(eq(requests.id, request.id), eq(requests.status, 'approved')))
          if (updated[0].affectedRows !== 1) return false
          await tx.insert(webgunJobs).values({ requestId: request.id })
          await recordRequestEvent(tx, request, { event: 'status_changed', from: 'approved', to: 'processing', actor: 'system',
            amount: request.approvedAmount, detail: 'enviada a la plataforma' })
          return true
        })
        continue // Sin aviso intermedio: el cliente recibe solo el resultado.
      }
      if (request.kind === 'withdrawal' && this.config.whatsappMode === 'evolution') {
        const updated = await this.db.update(requests).set({ status: 'needs_review', updatedAt: new Date() })
          .where(and(eq(requests.id, request.id), eq(requests.status, 'approved')))
        if (updated[0].affectedRows === 1) {
          await recordRequestEvent(this.db, request, { event: 'status_changed', from: 'approved', to: 'needs_review', actor: 'system',
            detail: 'retiro real desactivado' })
          const [admin] = await this.db.select({ jid: admins.whatsappJid }).from(admins).where(and(eq(admins.active, true), isNotNull(admins.whatsappJid))).limit(1)
          if (admin?.jid) await this.queue(`admin:withdrawal-disabled:${request.id}`, admin.jid,
            `${request.code}: el retiro confirmado por el cliente se detuvo porque el modo real está apagado. No se hizo descuento. Revisa la solicitud.`, request.id)
        }
        continue
      }
      if (request.kind === 'withdrawal') {
        await this.db.transaction(async tx => {
          const updated = await tx.update(requests).set({ status: 'simulated', updatedAt: new Date() })
            .where(and(eq(requests.id, request.id), eq(requests.status, 'approved')))
          if (updated[0].affectedRows !== 1) return
          await tx.delete(withdrawalLocks).where(eq(withdrawalLocks.requestId, request.id))
          await recordRequestEvent(tx, request, { event: 'status_changed', from: 'approved', to: 'simulated', actor: 'system', amount: request.approvedAmount })
        })
        continue
      }
      if (request.kind === 'recharge' && this.rechargeIsLive(request.contactJid)) {
        const [account] = await this.db.select({ user: webgunAccounts.webgunUser }).from(webgunAccounts)
          .where(eq(webgunAccounts.contactJid, request.contactJid)).limit(1)
        if (!account || !request.hasProof && request.origin !== 'panel' || !validAmount(request.approvedAmount) || request.approvedAmount > 99_999_999) {
          const updated = await this.db.update(requests).set({ status: 'needs_review', updatedAt: new Date() })
            .where(and(eq(requests.id, request.id), eq(requests.status, 'approved')))
          if (updated[0].affectedRows === 1) await recordRequestEvent(this.db, request, { event: 'status_changed', from: 'approved', to: 'needs_review',
            actor: 'system', detail: 'recarga detenida: falta cuenta, comprobante o monto válido' })
          if (updated[0].affectedRows === 1 && request.assignedAdminId) {
            await this.queue(`admin:recharge-invalid:${request.id}`, await this.adminJid(request.assignedAdminId),
              `${request.code}: recarga detenida. Falta cuenta vinculada, comprobante o el monto aprobado no cabe en el formulario WebGun. Revisa manualmente.`, request.id)
          }
          continue
        }
        await this.db.transaction(async tx => {
          const updated = await tx.update(requests).set({ status: 'processing', updatedAt: new Date() })
            .where(and(eq(requests.id, request.id), eq(requests.status, 'approved')))
          if (updated[0].affectedRows !== 1) return false
          await tx.insert(webgunJobs).values({ requestId: request.id })
          await recordRequestEvent(tx, request, { event: 'status_changed', from: 'approved', to: 'processing', actor: 'system',
            amount: request.approvedAmount, detail: 'enviada a la plataforma' })
          return true
        })
        continue // Sin aviso intermedio: el cliente recibe solo el resultado.
      }
      if (request.kind === 'registration' && this.registrationIsLive(request.contactJid)) {
        const [linked] = await this.db.select({ user: webgunAccounts.webgunUser }).from(webgunAccounts)
          .where(eq(webgunAccounts.contactJid, request.contactJid)).limit(1)
        if (linked) {
          const stopped = await this.db.update(requests).set({ status: 'needs_review', updatedAt: new Date() })
            .where(and(eq(requests.id, request.id), eq(requests.status, 'approved')))
          if (stopped[0].affectedRows === 1) await recordRequestEvent(this.db, request, { event: 'status_changed', from: 'approved', to: 'needs_review',
            actor: 'system', detail: 'el WhatsApp ya tenía cuenta' })
          if (request.assignedAdminId) await this.queue(`admin:already-linked:${request.id}`, await this.adminJid(request.assignedAdminId),
            `${request.code}: este WhatsApp ya está vinculado a la cuenta ${linked.user}. Revisa la solicitud; no se creó otra cuenta.`, request.id)
          continue
        }
        await this.db.transaction(async tx => {
          const updated = await tx.update(requests).set({ status: 'processing', updatedAt: new Date() })
            .where(and(eq(requests.id, request.id), eq(requests.status, 'approved')))
          if (updated[0].affectedRows !== 1) return false
          await tx.insert(webgunJobs).values({ requestId: request.id })
          await recordRequestEvent(tx, request, { event: 'status_changed', from: 'approved', to: 'processing', actor: 'system',
            amount: request.approvedAmount, detail: 'enviada a la plataforma' })
          return true
        })
        continue // Sin aviso intermedio: el cliente recibe solo el resultado.
      }
      const simulated = await this.db.update(requests).set({ status: 'simulated', updatedAt: new Date() })
        .where(and(eq(requests.id, request.id), eq(requests.status, 'approved')))
      if (simulated[0].affectedRows === 1) await recordRequestEvent(this.db, request, { event: 'status_changed', from: 'approved', to: 'simulated',
        actor: 'system', amount: request.approvedAmount })
    }
    const decided = await this.db.select({ request: requests }).from(requests)
      .leftJoin(outgoingMessages, eq(outgoingMessages.dedupeKey, sql`concat('client:decision:', ${requests.id})`))
      .where(and(inArray(requests.status, ['simulated', 'rejected']), isNull(outgoingMessages.id))).limit(100)
    for (const { request } of decided) {
      if (request.status === 'simulated') {
        const body = request.origin === 'panel'
          ? `✅ ¡Listo! Cargamos ${money(request.approvedAmount)} en tu cuenta. (Simulación: no se aplicó en la plataforma.)`
          : `✅ Aprobado por ${money(request.approvedAmount)}. (Simulación: no se aplicó en la plataforma.)`
        const [linked] = request.kind === 'recharge' ? await this.db.select({ user: webgunAccounts.webgunUser })
          .from(webgunAccounts).where(eq(webgunAccounts.contactJid, request.contactJid)).limit(1) : []
        // Igual que una recarga real: después de cada recarga va el enlace de acceso.
        if (linked) await this.queueWithAccess(`client:decision:${request.id}`, request.contactJid, body,
          await this.accessLine(request.contactJid, linked.user, true), request.id)
        else await this.queue(`client:decision:${request.id}`, request.contactJid, body, request.id)
      } else {
        const reason = await this.agent.rejectionMessage(request.adminReason ?? '')
        await this.queue(`client:decision:${request.id}`, request.contactJid, reason, request.id)
      }
    }
  }

  private async reminders() {
    const due = await this.db.select().from(requests).where(and(inArray(requests.status, ['awaiting_approval', 'awaiting_payout']), lte(requests.nextReminderAt, new Date()))).limit(50)
    for (const request of due) {
      if (!request.assignedAdminId || !request.nextReminderAt) continue
      const scheduled = request.nextReminderAt.getTime()
      const updated = await this.db.update(requests).set({ nextReminderAt: new Date(Date.now() + REMINDER_MS) })
        .where(and(eq(requests.id, request.id), eq(requests.status, request.status), eq(requests.nextReminderAt, request.nextReminderAt)))
      if (updated[0].affectedRows === 1) {
        await recordRequestEvent(this.db, request, { event: 'reminder_sent', actor: 'system', adminId: request.assignedAdminId,
          detail: `sin respuesta desde ${Math.round((Date.now() - request.updatedAt.getTime()) / 60_000)} min` })
        await this.queue(`reminder:${request.id}:${scheduled}`, await this.adminJid(request.assignedAdminId),
          request.status === 'awaiting_payout'
            ? `⏰ ${request.code} · Retiro descontado, falta tu «transferido».`
            : `⏰ ${request.code} · ${label(request.kind)} pendiente de tu decisión.`, request.id)
      }
    }
  }

  private async sendOutbox() {
    const now = new Date()
    const eligible = or(eq(outgoingMessages.status, 'pending'), and(eq(outgoingMessages.status, 'sending'), lt(outgoingMessages.leaseUntil, now)))
    const messages = await this.db.select().from(outgoingMessages).where(and(eligible, lte(outgoingMessages.nextAttemptAt, now), ne(outgoingMessages.recipientJid, 'UNASSIGNED')))
      .orderBy(asc(outgoingMessages.id)).limit(10)
    for (const message of messages) {
      const updated = await this.db.update(outgoingMessages).set({ status: 'sending', leaseUntil: new Date(Date.now() + 60_000), attempts: message.attempts + 1 })
        .where(and(eq(outgoingMessages.id, message.id), eligible))
      if (updated[0].affectedRows !== 1) continue
      try {
        if (message.dedupeKey.startsWith('client:balance:')) {
          const queryId = message.dedupeKey.slice('client:balance:'.length)
          const [query] = await this.db.select({ queryId: balanceQueries.queryId, status: balanceQueries.status })
            .from(balanceQueries).where(eq(balanceQueries.contactJid, message.recipientJid)).limit(1)
          if (query?.queryId !== queryId || query.status !== 'ready') {
            await this.db.delete(outgoingMessages)
              .where(and(eq(outgoingMessages.id, message.id), eq(outgoingMessages.status, 'sending')))
            continue
          }
        }
        const body = message.encryptedBody ? unseal(message.encryptedBody, this.config.webgunMessageKey ?? '') : message.body
        const remoteMessageId = this.config.whatsappMode === 'mock' ? `mock-${message.id}`
          : message.mediaData && message.mediaMime
            ? await this.evolution.sendMedia(message.recipientJid, message.mediaData, message.mediaMime, body)
            : await this.evolution.sendText(message.recipientJid, body)
        await this.db.update(outgoingMessages).set({ status: 'sent', remoteMessageId, sentAt: new Date(), mediaData: null,
          encryptedBody: null, leaseUntil: null })
          .where(eq(outgoingMessages.id, message.id))
      } catch (error) {
        await this.db.update(outgoingMessages).set({ status: message.attempts >= 4 ? 'failed' : 'pending',
          nextAttemptAt: new Date(Date.now() + Math.min(300_000, 10_000 * 2 ** message.attempts)), leaseUntil: null })
          .where(eq(outgoingMessages.id, message.id))
        throw error
      }
    }
  }

  private async cleanupConversationCaches() {
    const now = Date.now()
    if (now - this.lastCacheCleanupAt < 60_000) return
    this.lastCacheCleanupAt = now
    await this.db.delete(pendingRechargeProofs)
      .where(lt(pendingRechargeProofs.createdAt, new Date(now - 30 * 60_000)))
    const stale = await this.db.select().from(balanceQueries).where(and(
      inArray(balanceQueries.status, ['pending', 'checking']),
      lt(balanceQueries.createdAt, new Date(now - 3 * 60_000)),
      or(eq(balanceQueries.status, 'pending'), lt(balanceQueries.leaseUntil, new Date(now)))))
      .limit(20)
    for (const query of stale) {
      const updated = await this.db.update(balanceQueries).set({ status: 'failed', leaseUntil: null, updatedAt: new Date() })
        .where(and(eq(balanceQueries.contactJid, query.contactJid), eq(balanceQueries.queryId, query.queryId),
          or(eq(balanceQueries.status, 'pending'), and(eq(balanceQueries.status, 'checking'),
            lt(balanceQueries.leaseUntil, new Date(now))))))
      if (updated[0].affectedRows === 1) await this.queue(`client:balance-timeout:${query.queryId}`, query.contactJid,
        'La consulta de saldo está tardando más de lo normal. Inténtalo nuevamente en unos minutos; no se hizo ningún descuento.')
    }
    await this.db.delete(balanceQueries).where(and(inArray(balanceQueries.status, ['ready', 'failed', 'consumed']),
      lt(balanceQueries.updatedAt, new Date(now - 30 * 60_000))))
  }

  async tick() {
    if (this.running) return
    this.running = true
    try {
      await this.processInbox()
      await this.assignAndNotify()
      await this.finalizeDecisions()
      await this.reminders()
      await this.cleanupConversationCaches()
      await this.sendOutbox()
    } finally { this.running = false }
  }
}
