import { randomBytes, randomUUID } from 'node:crypto'
import { and, asc, eq, gt, inArray, isNull, lt, lte, ne, or, sql } from 'drizzle-orm'
import type { AppConfig } from '../config.js'
import type { Database } from '../db/client.js'
import { admins, auditEvents, contacts, incomingMessages, outgoingMessages, requests, transferSettings, webgunAccounts, webgunJobs } from '../db/schema.js'
import { IntentAgent, amountsIn } from '../agent/intent.js'
import { EvolutionClient, type Inbound } from '../whatsapp/evolution.js'
import { unseal } from '../security/sealed.js'
import { operationAllowed } from '../webgun/scope.js'

const REMINDER_MS = 30 * 60 * 1000
type Request = typeof requests.$inferSelect
type Incoming = typeof incomingMessages.$inferSelect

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
function label(kind: Request['kind']): string { return { registration: 'registro', recharge: 'recarga', withdrawal: 'retiro' }[kind] }
function validAmount(value: number | null): value is number { return value !== null && Number.isSafeInteger(value) && value > 0 }
function rechargeAmount(text: string): number | null {
  const found = amountsIn(text)
  if (found.length === 1) return found[0]
  const small = text.trim().match(/^\$?(\d{1,3})$/)
  return small ? Number(small[1]) : null
}

export class FlowService {
  private agent: IntentAgent
  private evolution: EvolutionClient
  private running = false

  constructor(private config: AppConfig, private db: Database) {
    this.agent = new IntentAgent(config)
    this.evolution = new EvolutionClient(config)
  }

  private registrationIsLive(jid: string): boolean {
    return operationAllowed(this.config.webgunRegistrationMode, this.config.webgunRegistrationAllowlist, jid)
  }

  private rechargeIsLive(jid: string): boolean {
    return operationAllowed(this.config.webgunRechargeMode, this.config.webgunRechargeAllowlist, jid)
  }

  private async transferInstructions(): Promise<string> {
    const [row] = await this.db.select({ instructions: transferSettings.instructions }).from(transferSettings)
      .where(eq(transferSettings.id, 1)).limit(1)
    return row?.instructions.trim() ?? ''
  }

  async accept(message: Inbound): Promise<boolean> {
    if (!/^[0-9]{5,20}@(s\.whatsapp\.net|lid)$/.test(message.senderJid)) return false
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

  private async ensureContact(jid: string) {
    await this.db.insert(contacts).values({ jid }).onDuplicateKeyUpdate({ set: { lastMessageAt: new Date() } })
  }

  private async pendingFor(jid: string, kind?: Request['kind']) {
    const active = await this.db.select().from(requests).where(and(eq(requests.contactJid, jid),
      inArray(requests.status, ['collecting', 'awaiting_approval', 'approved', 'processing']))).orderBy(asc(requests.createdAt)).limit(10)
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
    await this.db.update(requests).set({ hasProof: 1, updatedAt: new Date() })
      .where(and(eq(requests.id, request.id), eq(requests.status, 'collecting')))
    return true
  }

  private async receiveClient(message: Incoming) {
    await this.ensureContact(message.senderJid)
    const recent = await this.db.select({ id: incomingMessages.id }).from(incomingMessages)
      .where(and(eq(incomingMessages.senderJid, message.senderJid),
        gt(incomingMessages.createdAt, new Date(Date.now() - 60_000)))).limit(10)
    if (recent.length > 8) return

    const active = await this.pendingFor(message.senderJid)
    if (active?.status === 'collecting' && active.kind === 'recharge') {
      const amount = validAmount(active.requestedAmount) ? active.requestedAmount : rechargeAmount(message.text ?? '')
      if (validAmount(amount) && !validAmount(active.requestedAmount)) {
        await this.db.update(requests).set({ requestedAmount: amount, updatedAt: new Date() })
          .where(and(eq(requests.id, active.id), eq(requests.status, 'collecting'), isNull(requests.requestedAmount)))
      }
      let hasProof = !!active.hasProof
      if (message.mediaData && !hasProof) {
        hasProof = await this.storeRechargeProof(active, message)
        if (!hasProof) return
      }
      if (!validAmount(amount)) {
        await this.queue(`client:recharge-amount:${message.id}`, message.senderJid,
          `Para la recarga ${active.code}, dime el monto en pesos; por ejemplo «14 mil» o «14.000».${hasProof ? ' Ya guardé tu comprobante.' : ' Después envía el comprobante.'}`)
        return
      }
      if (!hasProof) {
        await this.queue(`client:proof:${message.id}`, message.senderJid,
          `Anoté ${money(amount)} para la recarga ${active.code}. Envíame una foto o archivo del comprobante de transferencia.`)
        return
      }
      await this.db.update(requests).set({ status: 'awaiting_approval', hasProof: 1, updatedAt: new Date(),
        nextReminderAt: new Date(Date.now() + REMINDER_MS) }).where(and(eq(requests.id, active.id), eq(requests.status, 'collecting')))
      await this.queue(`client:proof-ok:${active.id}`, message.senderJid,
        `Recibí el comprobante de la recarga ${active.code} por ${money(amount)}. Quedó pendiente de revisión del administrador.${this.rechargeIsLive(message.senderJid) ? ' Te avisaré cuando la recarga esté confirmada en WebGun.' : ' Esta fase es una simulación.'}`)
      return
    }
    if (active?.status === 'collecting' && active.kind === 'withdrawal') {
      const details = (message.text ?? '').trim()
      if (details.length < 8) {
        await this.queue(`client:destination:${message.id}`, message.senderJid, `Para el retiro ${active.code}, escribe tus datos de cuenta de destino en un solo mensaje.`)
        return
      }
      await this.db.update(requests).set({ status: 'awaiting_approval', summary: details.slice(0, 1000),
        updatedAt: new Date(), nextReminderAt: new Date(Date.now() + REMINDER_MS) }).where(and(eq(requests.id, active.id), eq(requests.status, 'collecting')))
      await this.queue(`client:withdrawal-ok:${active.id}`, message.senderJid, `Recibí los datos para el retiro ${active.code}. La solicitud queda pendiente del administrador. Todavía no se consulta saldo ni se mueve dinero: esta fase es una simulación.`)
      return
    }

    if (active) {
      const stage = active.status === 'collecting' ? 'esperando información'
        : active.status === 'processing' ? 'en proceso en WebGun' : 'pendiente de revisión'
      await this.queue(`client:pending:${message.id}`, message.senderJid, `Tu solicitud ${active.code} sigue ${stage}.`)
      return
    }
    const intent = await this.agent.clientIntent(message.text ?? '')
    if (intent.kind === 'other') {
      await this.queue(`client:help:${message.id}`, message.senderJid, message.mediaData
        ? 'Recibí la imagen, pero no pude identificar qué operación necesitas. Si es una recarga, escribe en el texto de la foto «quiero recargar 14 mil».'
        : await this.agent.helpMessage(message.text ?? ''))
      return
    }
    if (intent.kind === 'registration') {
      const [linked] = await this.db.select({ user: webgunAccounts.webgunUser }).from(webgunAccounts)
        .where(eq(webgunAccounts.contactJid, message.senderJid)).limit(1)
      if (linked) {
        await this.queue(`client:linked:${message.id}`, message.senderJid,
          `Este WhatsApp ya está vinculado a la cuenta Webgun ${linked.user}. Para seguir jugando, dime si quieres hacer una recarga o solicitar un retiro; así te guiaré con esa operación.`)
        return
      }
    }
    if (intent.kind === 'recharge') {
      if (!this.rechargeIsLive(message.senderJid) && this.config.whatsappMode === 'evolution') {
        await this.queue(`client:recharge-disabled:${message.id}`, message.senderJid,
          'Las recargas por WhatsApp todavía no están disponibles. Te avisaremos cuando se habiliten.')
        return
      }
      const [linked] = await this.db.select({ user: webgunAccounts.webgunUser }).from(webgunAccounts)
        .where(eq(webgunAccounts.contactJid, message.senderJid)).limit(1)
      if (!linked) {
        await this.queue(`client:recharge-unlinked:${message.id}`, message.senderJid,
          'Aún no encuentro una cuenta WebGun vinculada a este WhatsApp. Para crear una, dime «quiero jugar» y te guiaré con el registro.')
        return
      }
      if (!await this.transferInstructions()) {
        await this.queue(`client:recharge-unavailable:${message.id}`, message.senderJid,
          'Los datos de transferencia para recargas todavía no están disponibles. Inténtalo más tarde o consulta al administrador.')
        return
      }
    }
    if (intent.kind === 'withdrawal' && (!validAmount(intent.amount) || intent.amount < 10_001)) {
      await this.queue(`client:min:${message.id}`, message.senderJid, 'Para solicitar un retiro, indícame un monto desde $10.001. En esta fase todavía no se consulta el saldo de Webgun.')
      return
    }
    const amount = intent.kind === 'registration' ? 5000
      : intent.kind === 'recharge' ? rechargeAmount(message.text ?? '')
        : validAmount(intent.amount) ? intent.amount : null
    const status = intent.kind === 'registration' ? 'awaiting_approval' : 'collecting'
    const id = randomUUID()
    const requestCode = code()
    await this.db.insert(requests).values({ id, code: requestCode, contactJid: message.senderJid,
      kind: intent.kind, status, requestedAmount: amount, summary: message.text?.slice(0, 1000),
      nextReminderAt: status === 'awaiting_approval' ? new Date(Date.now() + REMINDER_MS) : null })
    if (intent.kind === 'registration') {
      await this.queue(`client:new:${id}`, message.senderJid,
        `Recibí tu solicitud de registro ${requestCode}. El saldo de bienvenida propuesto es ${money(amount)}. Esperaremos la revisión del administrador.${this.registrationIsLive(message.senderJid) ? ' Te enviaré los datos de acceso cuando la cuenta esté creada y verificada.' : ' Esta fase es una simulación.'}`)
    } else if (intent.kind === 'recharge') {
      const instructions = await this.transferInstructions()
      const proofReceived = message.mediaData ? await this.storeRechargeProof({ id, code: requestCode, assignedAdminId: null }, message) : false
      if (message.mediaData && !proofReceived) return
      if (proofReceived && validAmount(amount)) {
        await this.db.update(requests).set({ status: 'awaiting_approval',
          nextReminderAt: new Date(Date.now() + REMINDER_MS), updatedAt: new Date() })
          .where(and(eq(requests.id, id), eq(requests.status, 'collecting')))
      }
      await this.queue(`client:new:${id}`, message.senderJid,
        proofReceived
          ? `Recarga ${requestCode}: recibí tu comprobante.${validAmount(amount) ? ` Monto informado: ${money(amount)}. Quedó pendiente de revisión del administrador.` : ' Dime el monto en pesos, por ejemplo «14 mil» o «14.000»; ya guardé la foto.'}${this.rechargeIsLive(message.senderJid) ? '' : ' Esta fase es una simulación.'}`
          : `Recarga ${requestCode}. Datos para transferir:\n${instructions}\n${validAmount(amount) ? `Monto informado: ${money(amount)}.` : 'Indícame el monto en pesos; por ejemplo «14 mil» o «14.000».'} Envíame una foto o archivo del comprobante; el administrador revisará la operación.${this.rechargeIsLive(message.senderJid) ? '' : ' Esta fase es una simulación.'}`)
    } else {
      await this.queue(`client:new:${id}`, message.senderJid, `Para el retiro ${requestCode} por ${money(amount)}, escribe tus datos de cuenta de destino en un solo mensaje. Esta fase es una simulación.`)
    }
  }

  private async adminJid(id: string): Promise<string> {
    const [admin] = await this.db.select({ jid: admins.whatsappJid }).from(admins).where(eq(admins.id, id)).limit(1)
    if (!admin?.jid) throw new Error('Administrador sin WhatsApp vinculado')
    return admin.jid
  }

  private async receiveAdmin(message: Incoming, adminId: string) {
    let target: Request | undefined
    const codeMatch = message.text?.match(/\bR[0-9A-F]{8}\b/i)?.[0]?.toUpperCase()
    if (codeMatch) [target] = await this.db.select().from(requests).where(eq(requests.code, codeMatch)).limit(1)
    if (!target && message.quotedMessageId) {
      const [quoted] = await this.db.select({ requestId: outgoingMessages.requestId }).from(outgoingMessages)
        .where(and(eq(outgoingMessages.remoteMessageId, message.quotedMessageId), eq(outgoingMessages.recipientJid, message.senderJid))).limit(1)
      if (quoted?.requestId) [target] = await this.db.select().from(requests).where(eq(requests.id, quoted.requestId)).limit(1)
    }
    if (!target) {
      const pending = await this.db.select().from(requests).where(and(eq(requests.assignedAdminId, adminId), eq(requests.status, 'awaiting_approval'))).limit(2)
      if (pending.length === 1) target = pending[0]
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
    const amount = intent.amount ?? target.requestedAmount
    if (intent.decision === 'approve' && (!validAmount(amount) || (target.kind === 'withdrawal' && amount !== target.requestedAmount))) {
      await this.queue(`admin:amount:${message.id}`, message.senderJid, `Necesito un monto válido y claro para aprobar ${target.code}. En retiros no se cambia el monto solicitado.`)
      return
    }
    const nextStatus = intent.decision === 'approve' ? 'approved' : 'rejected'
    const result = await this.db.transaction(async tx => {
      const updated = await tx.update(requests).set({ status: nextStatus, approvedAmount: intent.decision === 'approve' ? amount : null,
        adminReason: intent.decision === 'reject' ? intent.reason.slice(0, 500) : null, nextReminderAt: null, updatedAt: new Date() })
        .where(and(eq(requests.id, target.id), eq(requests.status, 'awaiting_approval'), eq(requests.assignedAdminId, adminId)))
      if (updated[0].affectedRows !== 1) return false
      await tx.insert(auditEvents).values({ adminId, event: intent.decision === 'approve' ? 'request.approved' : 'request.rejected' })
      return true
    })
    const realRegistration = target.kind === 'registration' && this.registrationIsLive(target.contactJid)
    const realRecharge = target.kind === 'recharge' && this.rechargeIsLive(target.contactJid)
    await this.queue(`admin:decision:${message.id}`, message.senderJid, result
      ? `${target.code}: ${intent.decision === 'approve' ? `aprobada por ${money(amount)}` : 'rechazada'}. ${(realRegistration || realRecharge) && intent.decision === 'approve' ? 'Se iniciará la operación en WebGun y recibirás el resultado.' : realRegistration || realRecharge ? 'No se ejecutará la operación.' : 'La operación real no se ejecuta en esta fase.'}`
      : `${target.code} ya fue resuelta; no se ejecutó de nuevo.`)
  }

  private async processIncoming(message: Incoming) {
    const [admin] = await this.db.select({ id: admins.id }).from(admins).where(eq(admins.whatsappJid, message.senderJid)).limit(1)
    if (admin) await this.receiveAdmin(message, admin.id)
    else await this.receiveClient(message)
  }

  private async claimIncoming(): Promise<Incoming | null> {
    const now = new Date()
    const eligible = or(eq(incomingMessages.status, 'pending'), and(eq(incomingMessages.status, 'processing'), lt(incomingMessages.leaseUntil, now)))
    const [candidate] = await this.db.select().from(incomingMessages).where(eligible).orderBy(asc(incomingMessages.id)).limit(1)
    if (!candidate) return null
    const updated = await this.db.update(incomingMessages).set({ status: 'processing', leaseUntil: new Date(Date.now() + 60_000), attempts: candidate.attempts + 1 })
      .where(and(eq(incomingMessages.id, candidate.id), eligible))
    return updated[0].affectedRows === 1 ? candidate : null
  }

  private async processInbox() {
    for (let i = 0; i < 10; i++) {
      const message = await this.claimIncoming()
      if (!message) break
      try {
        await this.processIncoming(message)
        await this.db.update(incomingMessages).set({ status: 'done', leaseUntil: null, mediaData: null }).where(eq(incomingMessages.id, message.id))
      } catch (error) {
        await this.db.update(incomingMessages).set({ status: message.attempts >= 4 ? 'failed' : 'processing',
          leaseUntil: new Date(Date.now() + Math.min(60_000, 5_000 * (message.attempts + 1))) }).where(eq(incomingMessages.id, message.id))
        throw error
      }
    }
  }

  private async assignAndNotify() {
    const available = await this.db.select({ id: admins.id, jid: admins.whatsappJid }).from(admins)
    const connected = available.filter((admin): admin is { id: string; jid: string } => !!admin.jid)
    if (!connected.length) return
    const allPending = await this.db.select({ id: requests.id, assignedAdminId: requests.assignedAdminId }).from(requests)
      .where(eq(requests.status, 'awaiting_approval'))
    const load = new Map(connected.map(admin => [admin.id, allPending.filter(request => request.assignedAdminId === admin.id).length]))
    const totals = await this.db.select({ adminId: requests.assignedAdminId, total: sql<number>`count(*)` }).from(requests).groupBy(requests.assignedAdminId)
    const assignedCount = new Map(totals.map(item => [item.adminId, Number(item.total)]))
    const unassigned = await this.db.select().from(requests).where(and(eq(requests.status, 'awaiting_approval'), isNull(requests.assignedAdminId))).limit(20)
    for (const request of unassigned) {
      const chosen = [...connected].sort((a, b) => (load.get(a.id)! - load.get(b.id)!) ||
        ((assignedCount.get(a.id) ?? 0) - (assignedCount.get(b.id) ?? 0)) || a.id.localeCompare(b.id))[0]
      const updated = await this.db.update(requests).set({ assignedAdminId: chosen.id, updatedAt: new Date() })
        .where(and(eq(requests.id, request.id), isNull(requests.assignedAdminId)))
      if (updated[0].affectedRows === 1) {
        load.set(chosen.id, load.get(chosen.id)! + 1)
        assignedCount.set(chosen.id, (assignedCount.get(chosen.id) ?? 0) + 1)
      }
    }
    const assigned = await this.db.select().from(requests).where(eq(requests.status, 'awaiting_approval')).limit(100)
    for (const request of assigned) {
      if (!request.assignedAdminId) continue
      const jid = await this.adminJid(request.assignedAdminId)
      const live = request.kind === 'registration' ? this.registrationIsLive(request.contactJid)
        : request.kind === 'recharge' ? this.rechargeIsLive(request.contactJid) : false
      const [account] = request.kind === 'recharge'
        ? await this.db.select({ user: webgunAccounts.webgunUser }).from(webgunAccounts)
          .where(eq(webgunAccounts.contactJid, request.contactJid)).limit(1) : []
      await this.queue(`admin:request:${request.id}:${jid}`, jid,
        `${live ? `${request.kind === 'registration' ? 'REGISTRO' : 'RECARGA'} WEBGUN` : 'SIMULACIÓN'} · Solicitud ${request.code}\nTipo: ${label(request.kind)}\nCliente: ${request.contactJid}\n${account ? `Usuario WebGun: ${account.user}\n` : ''}Monto propuesto: ${money(request.requestedAmount)}\n${request.kind === 'recharge' ? 'Comprobante adjunto en otro mensaje. Verifica la transferencia antes de aprobar.' : `Datos: ${(request.summary ?? '').slice(0, 500)}`}\nResponde a este mensaje o incluye ${request.code}. Puedes decir «sí», cambiar el monto o rechazar con motivo.`, request.id)
      if (request.kind === 'recharge' && request.hasProof) {
        await this.db.update(outgoingMessages).set({ recipientJid: jid }).where(eq(outgoingMessages.dedupeKey, `proof:${request.id}`))
      }
    }
  }

  private async finalizeDecisions() {
    const approved = await this.db.select().from(requests).where(eq(requests.status, 'approved')).limit(100)
    for (const request of approved) {
      if (request.kind === 'recharge' && this.rechargeIsLive(request.contactJid)) {
        const [account] = await this.db.select({ user: webgunAccounts.webgunUser }).from(webgunAccounts)
          .where(eq(webgunAccounts.contactJid, request.contactJid)).limit(1)
        if (!account || !request.hasProof || !validAmount(request.approvedAmount) || request.approvedAmount > 99_999_999) {
          const updated = await this.db.update(requests).set({ status: 'needs_review', updatedAt: new Date() })
            .where(and(eq(requests.id, request.id), eq(requests.status, 'approved')))
          if (updated[0].affectedRows === 1 && request.assignedAdminId) {
            await this.queue(`admin:recharge-invalid:${request.id}`, await this.adminJid(request.assignedAdminId),
              `${request.code}: recarga detenida. Falta cuenta vinculada, comprobante o el monto aprobado no cabe en el formulario WebGun. Revisa manualmente.`, request.id)
          }
          continue
        }
        const queued = await this.db.transaction(async tx => {
          const updated = await tx.update(requests).set({ status: 'processing', updatedAt: new Date() })
            .where(and(eq(requests.id, request.id), eq(requests.status, 'approved')))
          if (updated[0].affectedRows !== 1) return false
          await tx.insert(webgunJobs).values({ requestId: request.id })
          return true
        })
        if (queued) await this.queue(`client:recharging:${request.id}`, request.contactJid,
          `La recarga ${request.code} fue aprobada por ${money(request.approvedAmount)}. Te confirmaré cuando figure aplicada en WebGun.`, request.id)
        continue
      }
      if (request.kind === 'registration' && this.registrationIsLive(request.contactJid)) {
        const [linked] = await this.db.select({ user: webgunAccounts.webgunUser }).from(webgunAccounts)
          .where(eq(webgunAccounts.contactJid, request.contactJid)).limit(1)
        if (linked) {
          await this.db.update(requests).set({ status: 'needs_review', updatedAt: new Date() })
            .where(and(eq(requests.id, request.id), eq(requests.status, 'approved')))
          if (request.assignedAdminId) await this.queue(`admin:already-linked:${request.id}`, await this.adminJid(request.assignedAdminId),
            `${request.code}: este WhatsApp ya está vinculado a la cuenta ${linked.user}. Revisa la solicitud; no se creó otra cuenta.`, request.id)
          continue
        }
        const queued = await this.db.transaction(async tx => {
          const updated = await tx.update(requests).set({ status: 'processing', updatedAt: new Date() })
            .where(and(eq(requests.id, request.id), eq(requests.status, 'approved')))
          if (updated[0].affectedRows !== 1) return false
          await tx.insert(webgunJobs).values({ requestId: request.id })
          return true
        })
        if (queued) await this.queue(`client:creating:${request.id}`, request.contactJid,
          `La solicitud ${request.code} fue aprobada. Estamos creando tu cuenta y te enviaremos los datos cuando confirmemos el resultado.`, request.id)
        continue
      }
      await this.db.update(requests).set({ status: 'simulated', updatedAt: new Date() }).where(and(eq(requests.id, request.id), eq(requests.status, 'approved')))
    }
    const decided = await this.db.select({ request: requests }).from(requests)
      .leftJoin(outgoingMessages, eq(outgoingMessages.dedupeKey, sql`concat('client:decision:', ${requests.id})`))
      .where(and(inArray(requests.status, ['simulated', 'rejected']), isNull(outgoingMessages.id))).limit(100)
    for (const { request } of decided) {
      if (request.status === 'simulated') {
        await this.queue(`client:decision:${request.id}`, request.contactJid,
          `Tu solicitud ${request.code} fue aprobada por ${money(request.approvedAmount)}. SIMULACIÓN: no se creó cuenta, no se recargó saldo y no se realizó ningún retiro.`, request.id)
      } else {
        const reason = await this.agent.rejectionMessage(request.adminReason ?? '')
        await this.queue(`client:decision:${request.id}`, request.contactJid, `${request.code}: ${reason}`, request.id)
      }
    }
  }

  private async reminders() {
    const due = await this.db.select().from(requests).where(and(eq(requests.status, 'awaiting_approval'), lte(requests.nextReminderAt, new Date()))).limit(50)
    for (const request of due) {
      if (!request.assignedAdminId || !request.nextReminderAt) continue
      const scheduled = request.nextReminderAt.getTime()
      const updated = await this.db.update(requests).set({ nextReminderAt: new Date(Date.now() + REMINDER_MS) })
        .where(and(eq(requests.id, request.id), eq(requests.status, 'awaiting_approval'), eq(requests.nextReminderAt, request.nextReminderAt)))
      if (updated[0].affectedRows === 1) {
        await this.queue(`reminder:${request.id}:${scheduled}`, await this.adminJid(request.assignedAdminId),
          `Recordatorio: la solicitud ${request.code} sigue pendiente de tu decisión.`, request.id)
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

  async tick() {
    if (this.running) return
    this.running = true
    try {
      await this.processInbox()
      await this.assignAndNotify()
      await this.finalizeDecisions()
      await this.reminders()
      await this.sendOutbox()
    } finally { this.running = false }
  }
}
