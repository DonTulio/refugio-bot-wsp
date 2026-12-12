import { and, asc, eq, inArray, isNotNull, lt, lte, or } from 'drizzle-orm'
import type { AppConfig } from '../config.js'
import type { Database } from '../db/client.js'
import { admins, balanceQueries, cashierBalance, outgoingMessages, requests, webgunAccounts, webgunJobs, withdrawalLocks } from '../db/schema.js'
import { seal, unseal } from '../security/sealed.js'
import { recordRequestEvent } from '../audit/events.js'
import { accessText, rechargeDoneMessage, welcomeMessage } from '../flow/access.js'
import { allowedWithdrawalAmount, withdrawalMinimum } from '../flow/withdrawal.js'
import { hasDebitedWithdrawal } from '../flow/withdrawal-history.js'
import { createWebgunAccount, readCashierBalance, readWebgunBalance, rechargeWebgunAccount, withdrawWebgunFunds, type WebgunSettings, type RegistrationResult, type RechargeResult, type WithdrawalResult } from './browser.js'
import { operationAllowed } from './scope.js'
import { cashierRefreshDue } from './cashier.js'

type Job = typeof webgunJobs.$inferSelect
type Request = typeof requests.$inferSelect

export class WebgunWorker {
  private running = false
  private cashierSave: Promise<void> | null = null
  // Credenciales para las operaciones: cada inicio de sesión deja de paso el saldo de la caja.
  private webgun: WebgunSettings

  constructor(private config: AppConfig, private db: Database,
    private credentials: { url: string; username: string; password: string }) {
    this.webgun = { ...credentials, onCashierBalance: balance => { this.cashierSave = this.saveCashier(balance, 'operation') } }
  }

  private async saveCashier(balance: number, source: 'operation' | 'scheduled' | 'manual'): Promise<void> {
    await this.db.insert(cashierBalance).values({ id: 1, balance, readAt: new Date(), source, dirty: false, error: null })
      .onDuplicateKeyUpdate({ set: { balance, readAt: new Date(), source, dirty: false, error: null } })
      .catch(() => { /* la lectura de paso nunca corta una operación */ })
  }

  /** Con el worker libre: lee el saldo si alguien lo pidió o si el panel está abierto y el valor quedó viejo. */
  private async refreshCashier(): Promise<void> {
    const [state] = await this.db.select().from(cashierBalance).where(eq(cashierBalance.id, 1)).limit(1)
    if (!state) { await this.db.insert(cashierBalance).values({ id: 1 }).onDuplicateKeyUpdate({ set: { id: 1 } }); return }
    const due = cashierRefreshDue(state, new Date(), this.config.webgunCashierRefreshMinutes * 60_000)
    if (!due) return
    await this.db.update(cashierBalance).set({ attemptAt: new Date() }).where(eq(cashierBalance.id, 1))
    try {
      await this.saveCashier(await readCashierBalance(this.credentials), due)
    } catch (error) {
      const code = error instanceof Error && /^[A-Z_]{3,60}$/.test(error.message) ? error.message : 'READ_FAILED'
      await this.db.update(cashierBalance).set({ error: code }).where(eq(cashierBalance.id, 1))
    }
  }

  private async markReview(requestId: string, errorCode: string): Promise<void> {
    await this.db.transaction(async tx => {
      const updated = await tx.update(webgunJobs).set({ status: 'needs_review', errorCode,
        leaseUntil: null, updatedAt: new Date() })
        .where(and(eq(webgunJobs.requestId, requestId), inArray(webgunJobs.status, ['pending', 'preparing', 'submitting'])))
      if (updated[0].affectedRows !== 1) return
      const [request] = await tx.select().from(requests).where(eq(requests.id, requestId)).limit(1)
      if (!request) throw new Error('Solicitud ausente para un trabajo Webgun')
      const reviewed = await tx.update(requests).set({ status: 'needs_review', updatedAt: new Date() })
        .where(and(eq(requests.id, requestId), eq(requests.status, 'processing')))
      if (reviewed[0].affectedRows === 1) await recordRequestEvent(tx, request, { event: 'status_changed', from: 'processing', to: 'needs_review',
        actor: 'worker', detail: `sin confirmar en la plataforma: ${errorCode}` })
      await tx.insert(outgoingMessages).values({ dedupeKey: `client:webgun-review:${requestId}`,
        requestId, recipientJid: request.contactJid,
        body: `${request.kind === 'withdrawal' ? 'Tu retiro' : request.kind === 'recharge' ? 'Tu recarga' : 'La creación de tu cuenta'} necesita una revisión adicional. Te aviso apenas esté confirmado.` })
      const [admin] = request.assignedAdminId
        ? await tx.select({ id: admins.id, jid: admins.whatsappJid }).from(admins).where(eq(admins.id, request.assignedAdminId)).limit(1)
        : await tx.select({ id: admins.id, jid: admins.whatsappJid }).from(admins).where(and(isNotNull(admins.whatsappJid), eq(admins.active, true))).limit(1)
      if (admin?.jid) {
        if (!request.assignedAdminId) await tx.update(requests).set({ assignedAdminId: admin.id }).where(eq(requests.id, requestId))
        await tx.insert(outgoingMessages).values({ dedupeKey: `admin:webgun-review:${requestId}`,
          requestId, recipientJid: admin.jid,
          body: request.kind === 'withdrawal'
            ? `⚠️ ${request.code} · Descuento sin confirmar (${errorCode}). Revisa el saldo en WebGun y responde «descuento confirmado» o «sin descuento».`
            : `⚠️ ${request.code} · ${request.kind === 'recharge' ? 'Recarga' : 'Creación de cuenta'} sin confirmar (${errorCode}). Revísala en WebGun antes de reintentar.` })
      }
    })
  }

  private async claim(): Promise<Job | null> {
    const now = new Date()
    const eligible = or(and(eq(webgunJobs.status, 'pending'), lte(webgunJobs.nextAttemptAt, now)),
      and(eq(webgunJobs.status, 'preparing'), lt(webgunJobs.leaseUntil, now)))
    const [job] = await this.db.select().from(webgunJobs).where(eligible).orderBy(asc(webgunJobs.createdAt)).limit(1)
    if (!job) return null
    const updated = await this.db.update(webgunJobs).set({ status: 'preparing', attempts: job.attempts + 1,
      leaseUntil: new Date(Date.now() + 5 * 60_000), updatedAt: new Date() })
      .where(and(eq(webgunJobs.requestId, job.requestId), eligible))
    return updated[0].affectedRows === 1 ? { ...job, status: 'preparing', attempts: job.attempts + 1 } : null
  }

  /** Atiende una consulta de saldo de cliente; devuelve false si no había ninguna. */
  private async checkBalance(): Promise<boolean> {
    const now = new Date()
    const eligible = or(eq(balanceQueries.status, 'pending'),
      and(eq(balanceQueries.status, 'checking'), lt(balanceQueries.leaseUntil, now)))
    const [query] = await this.db.select().from(balanceQueries).where(eligible)
      .orderBy(asc(balanceQueries.createdAt)).limit(1)
    if (!query) return false
    const claimed = await this.db.update(balanceQueries).set({ status: 'checking', attempts: query.attempts + 1,
      leaseUntil: new Date(Date.now() + 2 * 60_000), updatedAt: new Date() })
      .where(and(eq(balanceQueries.contactJid, query.contactJid), eq(balanceQueries.queryId, query.queryId), eligible))
    if (claimed[0].affectedRows !== 1) return true
    try {
      if (!operationAllowed(this.config.webgunWithdrawalMode, this.config.webgunWithdrawalAllowlist, query.contactJid)) {
        throw new Error('BALANCE_QUERY_NOT_ALLOWED')
      }
      const [account] = await this.db.select({ user: webgunAccounts.webgunUser }).from(webgunAccounts)
        .where(eq(webgunAccounts.contactJid, query.contactJid)).limit(1)
      if (account?.user !== query.webgunUser) throw new Error('BALANCE_QUERY_ACCOUNT_CHANGED')
      const balance = await readWebgunBalance(this.webgun, query.webgunUser)
      const minimum = withdrawalMinimum(await hasDebitedWithdrawal(this.db, query.contactJid))
      const shown = `$${balance.toLocaleString('es-CL')}`
      const firstNote = minimum > 1 ? `Tu primer retiro debe ser de al menos $${minimum.toLocaleString('es-CL')}` : ''
      await this.db.transaction(async tx => {
        const updated = await tx.update(balanceQueries).set({ status: 'ready', balance, leaseUntil: null, updatedAt: new Date() })
          .where(and(eq(balanceQueries.contactJid, query.contactJid), eq(balanceQueries.queryId, query.queryId), eq(balanceQueries.status, 'checking')))
        if (updated[0].affectedRows !== 1) return
        await tx.insert(outgoingMessages).values({ dedupeKey: `client:balance:${query.queryId}`, recipientJid: query.contactJid,
          body: balance >= minimum
            ? `Tu saldo consultado ahora es ${shown}. ¿Cuánto te gustaría retirar?${firstNote ? ` ${firstNote}.` : ''} Volveremos a verificar el saldo antes de descontar.`
            : `Tu saldo consultado ahora es ${shown}. ${firstNote || 'No tienes saldo para retirar'}; puedes volver a consultar después de tener saldo suficiente.` })
      })
    } catch {
      await this.db.transaction(async tx => {
        const failed = query.attempts + 1 >= 3
        const updated = await tx.update(balanceQueries).set({ status: failed ? 'failed' : 'pending', leaseUntil: null,
          updatedAt: new Date() })
          .where(and(eq(balanceQueries.contactJid, query.contactJid), eq(balanceQueries.queryId, query.queryId), eq(balanceQueries.status, 'checking')))
        if (failed && updated[0].affectedRows === 1) await tx.insert(outgoingMessages).values({
          dedupeKey: `client:balance-failed:${query.queryId}`, recipientJid: query.contactJid,
          body: 'No pude consultar tu saldo en este momento. Inténtalo de nuevo más tarde; no se hizo ningún descuento.' })
      })
    }
    return true
  }

  private async complete(request: Request, result: RegistrationResult): Promise<void> {
    const message = welcomeMessage(result)
    await this.db.transaction(async tx => {
      const jobUpdated = await tx.update(webgunJobs).set({ status: 'done', leaseUntil: null, errorCode: null,
        updatedAt: new Date() }).where(and(eq(webgunJobs.requestId, request.id), eq(webgunJobs.status, 'submitting')))
      if (jobUpdated[0].affectedRows !== 1) throw new Error('Estado del trabajo Webgun cambió durante la creación')
      const requestUpdated = await tx.update(requests).set({ status: 'completed', updatedAt: new Date() })
        .where(and(eq(requests.id, request.id), eq(requests.status, 'processing')))
      if (requestUpdated[0].affectedRows !== 1) throw new Error('Estado de solicitud Webgun cambió durante la creación')
      await recordRequestEvent(tx, request, { event: 'status_changed', from: 'processing', to: 'completed', actor: 'worker', amount: result.amount,
        detail: `cuenta ${result.user} creada` })
      await tx.insert(webgunAccounts).values({ contactJid: request.contactJid, webgunUser: result.user, requestId: request.id,
        accessUrlSealed: seal(result.accessUrl, this.config.webgunMessageKey!) })
      await tx.insert(outgoingMessages).values({ dedupeKey: `client:webgun-created:${request.id}`, requestId: request.id,
        recipientJid: request.contactJid, body: '[Credenciales de acceso pendientes de entrega]',
        encryptedBody: seal(message, this.config.webgunMessageKey!) })
      if (request.assignedAdminId) {
        const [admin] = await tx.select({ jid: admins.whatsappJid }).from(admins)
          .where(eq(admins.id, request.assignedAdminId)).limit(1)
        if (admin?.jid) await tx.insert(outgoingMessages).values({ dedupeKey: `admin:webgun-created:${request.id}`,
          requestId: request.id, recipientJid: admin.jid,
          body: `✅ ${request.code} · Cuenta ${result.user} creada con $${result.amount.toLocaleString('es-CL')}` })
      }
    })
  }

  private async completeRecharge(request: Request, result: RechargeResult): Promise<void> {
    await this.db.transaction(async tx => {
      const jobUpdated = await tx.update(webgunJobs).set({ status: 'done', leaseUntil: null, errorCode: null,
        updatedAt: new Date() }).where(and(eq(webgunJobs.requestId, request.id), eq(webgunJobs.status, 'submitting')))
      if (jobUpdated[0].affectedRows !== 1) throw new Error('Estado del trabajo WebGun cambió durante la recarga')
      const requestUpdated = await tx.update(requests).set({ status: 'completed', updatedAt: new Date() })
        .where(and(eq(requests.id, request.id), eq(requests.status, 'processing')))
      if (requestUpdated[0].affectedRows !== 1) throw new Error('Estado de solicitud WebGun cambió durante la recarga')
      await recordRequestEvent(tx, request, { event: 'status_changed', from: 'processing', to: 'completed', actor: 'worker', amount: result.amount,
        detail: `saldo anterior ${result.previousBalance}` })
      // Tras cada recarga se reenvía el enlace de acceso guardado al crear la cuenta.
      const [account] = await tx.select({ accessUrlSealed: webgunAccounts.accessUrlSealed }).from(webgunAccounts)
        .where(eq(webgunAccounts.contactJid, request.contactJid)).limit(1)
      const key = this.config.webgunMessageKey
      let url: string | null = null
      if (account?.accessUrlSealed && key) { try { url = unseal(account.accessUrlSealed, key) } catch { url = null } }
      const done = rechargeDoneMessage(result.amount, result.user, accessText(url, this.config.webgunAccessOrigin, result.user))
      await tx.insert(outgoingMessages).values({ dedupeKey: `client:webgun-recharged:${request.id}`, requestId: request.id,
        recipientJid: request.contactJid, body: done.plain,
        encryptedBody: done.secret && key ? seal(done.secret, key) : null })
      if (account) await tx.update(webgunAccounts).set({ accessSentAt: new Date() })
        .where(eq(webgunAccounts.contactJid, request.contactJid))
      if (request.assignedAdminId) {
        const [admin] = await tx.select({ jid: admins.whatsappJid }).from(admins)
          .where(eq(admins.id, request.assignedAdminId)).limit(1)
        if (admin?.jid) await tx.insert(outgoingMessages).values({ dedupeKey: `admin:webgun-recharged:${request.id}`,
          requestId: request.id, recipientJid: admin.jid,
          body: `✅ ${request.code} · Recarga $${result.amount.toLocaleString('es-CL')} a ${result.user} (antes $${result.previousBalance.toLocaleString('es-CL')})` })
      }
    })
  }

  private async completeWithdrawal(request: Request, result: WithdrawalResult): Promise<void> {
    await this.db.transaction(async tx => {
      const jobUpdated = await tx.update(webgunJobs).set({ status: 'done', leaseUntil: null, errorCode: null,
        updatedAt: new Date() }).where(and(eq(webgunJobs.requestId, request.id), eq(webgunJobs.status, 'submitting')))
      if (jobUpdated[0].affectedRows !== 1) throw new Error('Estado del trabajo WebGun cambió durante el retiro')
      const requestUpdated = await tx.update(requests).set({ status: 'awaiting_payout',
        nextReminderAt: new Date(Date.now() + 30 * 60_000), updatedAt: new Date() })
        .where(and(eq(requests.id, request.id), eq(requests.status, 'processing')))
      if (requestUpdated[0].affectedRows !== 1) throw new Error('Estado de solicitud WebGun cambió durante el retiro')
      await recordRequestEvent(tx, request, { event: 'status_changed', from: 'processing', to: 'awaiting_payout', actor: 'worker', amount: result.amount,
        detail: 'descontado en la plataforma' })
      await tx.insert(outgoingMessages).values({ dedupeKey: `client:webgun-withdrawn:${request.id}`, requestId: request.id,
        recipientJid: request.contactJid,
        body: `Descontamos $${result.amount.toLocaleString('es-CL')} de tu cuenta. Te aviso cuando la transferencia esté hecha.` })
    })
  }

  private async rejectInsufficient(request: Request): Promise<void> {
    await this.db.transaction(async tx => {
      const jobUpdated = await tx.update(webgunJobs).set({ status: 'done', errorCode: 'INSUFFICIENT_FUNDS',
        leaseUntil: null, updatedAt: new Date() })
        .where(and(eq(webgunJobs.requestId, request.id), eq(webgunJobs.status, 'preparing')))
      if (jobUpdated[0].affectedRows !== 1) return
      await tx.update(requests).set({ status: 'insufficient_funds', updatedAt: new Date() })
        .where(and(eq(requests.id, request.id), eq(requests.status, 'processing')))
      await recordRequestEvent(tx, request, { event: 'status_changed', from: 'processing', to: 'insufficient_funds', actor: 'worker',
        amount: request.approvedAmount, detail: 'saldo insuficiente: sin descuento' })
      await tx.delete(withdrawalLocks).where(eq(withdrawalLocks.requestId, request.id))
      await tx.insert(outgoingMessages).values({ dedupeKey: `client:withdrawal-insufficient:${request.id}`,
        requestId: request.id, recipientJid: request.contactJid,
        body: `No pude hacer el retiro de $${request.approvedAmount?.toLocaleString('es-CL')}: tu saldo no alcanza. No se descontó nada.` })
    })
  }

  private async process(job: Job): Promise<void> {
    const [request] = await this.db.select().from(requests).where(eq(requests.id, job.requestId)).limit(1)
    const minimum = request?.kind === 'withdrawal'
      ? withdrawalMinimum(await hasDebitedWithdrawal(this.db, request.contactJid, request.id)) : 0
    if (!request || request.status !== 'processing' || !request.approvedAmount || request.approvedAmount <= 0 ||
        (request.kind === 'registration' && !operationAllowed(this.config.webgunRegistrationMode, this.config.webgunRegistrationAllowlist, request.contactJid)) ||
        (request.kind === 'recharge' && (!request.hasProof && request.origin !== 'panel' || request.approvedAmount > 99_999_999 ||
          !operationAllowed(this.config.webgunRechargeMode, this.config.webgunRechargeAllowlist, request.contactJid))) ||
        (request.kind === 'withdrawal' && (!request.clientConfirmedAt || !request.summary || !allowedWithdrawalAmount(request.approvedAmount, minimum) ||
          !operationAllowed(this.config.webgunWithdrawalMode, this.config.webgunWithdrawalAllowlist, request.contactJid)))) {
      await this.markReview(job.requestId, 'REQUEST_INVALID')
      return
    }
    try {
      const beforeSubmit = async () => {
          const updated = await this.db.update(webgunJobs).set({ status: 'submitting',
            leaseUntil: new Date(Date.now() + 5 * 60_000), updatedAt: new Date() })
            .where(and(eq(webgunJobs.requestId, job.requestId), eq(webgunJobs.status, 'preparing')))
          if (updated[0].affectedRows !== 1) throw new Error('JOB_STATE_CHANGED')
        }
      if (request.kind === 'withdrawal') {
        const [account] = await this.db.select({ user: webgunAccounts.webgunUser }).from(webgunAccounts)
          .where(eq(webgunAccounts.contactJid, request.contactJid)).limit(1)
        const [lock] = await this.db.select({ requestId: withdrawalLocks.requestId }).from(withdrawalLocks)
          .where(eq(withdrawalLocks.contactJid, request.contactJid)).limit(1)
        if (!account || lock?.requestId !== request.id) { await this.markReview(job.requestId, 'WITHDRAWAL_LINK_INVALID'); return }
        try {
          const result = await withdrawWebgunFunds(this.webgun, account.user, request.approvedAmount, beforeSubmit)
          await this.completeWithdrawal(request, result)
        } catch (error) {
          if (error instanceof Error && error.message === 'WEBGUN_INSUFFICIENT_FUNDS') {
            await this.rejectInsufficient(request)
            return
          }
          throw error
        }
      } else if (request.kind === 'recharge') {
        const [account] = await this.db.select({ user: webgunAccounts.webgunUser }).from(webgunAccounts)
          .where(eq(webgunAccounts.contactJid, request.contactJid)).limit(1)
        if (!account) { await this.markReview(job.requestId, 'ACCOUNT_UNLINKED'); return }
        const result = await rechargeWebgunAccount(this.webgun, account.user, request.approvedAmount, beforeSubmit)
        await this.completeRecharge(request, result)
      } else {
        const result = await createWebgunAccount({ ...this.webgun, accessOrigin: this.config.webgunAccessOrigin },
          request.approvedAmount, beforeSubmit)
        await this.complete(request, result)
      }
    } catch {
      const [current] = await this.db.select({ status: webgunJobs.status }).from(webgunJobs)
        .where(eq(webgunJobs.requestId, job.requestId)).limit(1)
      if (current?.status === 'submitting' || job.attempts >= 3) {
        await this.markReview(job.requestId, current?.status === 'submitting' ? 'RESULT_UNVERIFIED' : 'PREPARE_FAILED')
      } else if (current?.status === 'preparing') {
        await this.db.update(webgunJobs).set({ status: 'pending', leaseUntil: null,
          nextAttemptAt: new Date(Date.now() + 30_000 * job.attempts), updatedAt: new Date() })
          .where(and(eq(webgunJobs.requestId, job.requestId), eq(webgunJobs.status, 'preparing')))
      }
    }
  }

  async tick(): Promise<void> {
    if (this.running) return
    this.running = true
    try {
      const [stale] = await this.db.select({ requestId: webgunJobs.requestId }).from(webgunJobs)
        .where(and(eq(webgunJobs.status, 'submitting'), lt(webgunJobs.leaseUntil, new Date()))).limit(1)
      if (stale) { await this.markReview(stale.requestId, 'WORKER_INTERRUPTED_AFTER_SUBMIT'); return }
      const job = await this.claim()
      if (job) {
        await this.process(job)
        // El saldo leído al iniciar sesión es anterior a la operación: queda por confirmar.
        if (this.cashierSave) { await this.cashierSave; this.cashierSave = null }
        await this.db.update(cashierBalance).set({ dirty: true }).where(eq(cashierBalance.id, 1)).catch(() => {})
      } else if (!await this.checkBalance()) await this.refreshCashier()
    } finally { this.running = false }
  }
}
