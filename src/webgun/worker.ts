import { and, asc, eq, inArray, lt, lte, or } from 'drizzle-orm'
import type { AppConfig } from '../config.js'
import type { Database } from '../db/client.js'
import { admins, outgoingMessages, requests, webgunAccounts, webgunJobs } from '../db/schema.js'
import { seal } from '../security/sealed.js'
import { createWebgunAccount, type RegistrationResult } from './browser.js'
import { registrationAllowed } from './scope.js'

type Job = typeof webgunJobs.$inferSelect
type Request = typeof requests.$inferSelect

export class WebgunWorker {
  private running = false

  constructor(private config: AppConfig, private db: Database,
    private credentials: { url: string; username: string; password: string }) {}

  private async markReview(requestId: string, errorCode: string): Promise<void> {
    await this.db.transaction(async tx => {
      const updated = await tx.update(webgunJobs).set({ status: 'needs_review', errorCode,
        leaseUntil: null, updatedAt: new Date() })
        .where(and(eq(webgunJobs.requestId, requestId), inArray(webgunJobs.status, ['pending', 'preparing', 'submitting'])))
      if (updated[0].affectedRows !== 1) return
      const [request] = await tx.select().from(requests).where(eq(requests.id, requestId)).limit(1)
      if (!request) throw new Error('Solicitud ausente para un trabajo Webgun')
      await tx.update(requests).set({ status: 'needs_review', updatedAt: new Date() })
        .where(and(eq(requests.id, requestId), eq(requests.status, 'processing')))
      await tx.insert(outgoingMessages).values({ dedupeKey: `client:webgun-review:${requestId}`,
        requestId, recipientJid: request.contactJid,
        body: `La creación de tu cuenta para ${request.code} necesita una revisión adicional. Te avisaremos cuando confirmemos el resultado.` })
      if (request.assignedAdminId) {
        const [admin] = await tx.select({ jid: admins.whatsappJid }).from(admins)
          .where(eq(admins.id, request.assignedAdminId)).limit(1)
        if (admin?.jid) await tx.insert(outgoingMessages).values({ dedupeKey: `admin:webgun-review:${requestId}`,
          requestId, recipientJid: admin.jid,
          body: `${request.code}: resultado de creación en Webgun sin confirmar (${errorCode}). Revisa manualmente antes de intentar otra vez.` })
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

  private async complete(request: Request, result: RegistrationResult): Promise<void> {
    const message = `Tu cuenta Webgun para ${request.code} ya está lista.\nUsuario: ${result.user}\nContraseña: ${result.password}\nSaldo inicial: $${result.amount.toLocaleString('es-CL')}\nAcceso directo: ${result.accessUrl}\nGuarda estos datos: son tus credenciales de acceso.`
    await this.db.transaction(async tx => {
      const jobUpdated = await tx.update(webgunJobs).set({ status: 'done', leaseUntil: null, errorCode: null,
        updatedAt: new Date() }).where(and(eq(webgunJobs.requestId, request.id), eq(webgunJobs.status, 'submitting')))
      if (jobUpdated[0].affectedRows !== 1) throw new Error('Estado del trabajo Webgun cambió durante la creación')
      const requestUpdated = await tx.update(requests).set({ status: 'completed', updatedAt: new Date() })
        .where(and(eq(requests.id, request.id), eq(requests.status, 'processing')))
      if (requestUpdated[0].affectedRows !== 1) throw new Error('Estado de solicitud Webgun cambió durante la creación')
      await tx.insert(webgunAccounts).values({ contactJid: request.contactJid, webgunUser: result.user, requestId: request.id })
      await tx.insert(outgoingMessages).values({ dedupeKey: `client:webgun-created:${request.id}`, requestId: request.id,
        recipientJid: request.contactJid, body: '[Credenciales de acceso pendientes de entrega]',
        encryptedBody: seal(message, this.config.webgunMessageKey!) })
      if (request.assignedAdminId) {
        const [admin] = await tx.select({ jid: admins.whatsappJid }).from(admins)
          .where(eq(admins.id, request.assignedAdminId)).limit(1)
        if (admin?.jid) await tx.insert(outgoingMessages).values({ dedupeKey: `admin:webgun-created:${request.id}`,
          requestId: request.id, recipientJid: admin.jid,
          body: `${request.code}: cuenta Webgun ${result.user} creada con saldo inicial de $${result.amount.toLocaleString('es-CL')}.` })
      }
    })
  }

  private async process(job: Job): Promise<void> {
    const [request] = await this.db.select().from(requests).where(eq(requests.id, job.requestId)).limit(1)
    if (!request || request.kind !== 'registration' || request.status !== 'processing' ||
        !registrationAllowed(this.config.webgunRegistrationMode, this.config.webgunRegistrationAllowlist, request.contactJid) ||
        !request.approvedAmount || request.approvedAmount <= 0) {
      await this.markReview(job.requestId, 'REQUEST_INVALID')
      return
    }
    try {
      const result = await createWebgunAccount({ ...this.credentials, accessOrigin: this.config.webgunAccessOrigin },
        request.approvedAmount, async () => {
          const updated = await this.db.update(webgunJobs).set({ status: 'submitting',
            leaseUntil: new Date(Date.now() + 5 * 60_000), updatedAt: new Date() })
            .where(and(eq(webgunJobs.requestId, job.requestId), eq(webgunJobs.status, 'preparing')))
          if (updated[0].affectedRows !== 1) throw new Error('JOB_STATE_CHANGED')
        })
      await this.complete(request, result)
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
      if (job) await this.process(job)
    } finally { this.running = false }
  }
}
