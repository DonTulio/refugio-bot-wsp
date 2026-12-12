import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import Fastify from 'fastify'
import fastifyStatic from '@fastify/static'
import { and, desc, eq, gt, inArray } from 'drizzle-orm'
import { admins, adminSessions, agentLogs, auditEvents, cashierBalance, contacts, incomingMessages, outgoingMessages, requests, requestEvents, transferSettings, webgunAccounts } from '../db/schema.js'
import { newSessionToken, tokenHash, verifyPassword } from '../auth/crypto.js'
import { FlowService } from '../flow/service.js'
import { recordAdminAudit } from '../audit/events.js'
import { actorName, type Role } from '../auth/users.js'
import { registerUserRoutes } from './users.js'
import { manualPending, manualRefreshAllowed } from '../webgun/cashier.js'
import { parseEvolutionWebhook } from '../whatsapp/evolution.js'
import type { AppConfig } from '../config.js'
import type { Database } from '../db/client.js'
import type { Pool } from 'mysql2/promise'
import type { FastifyReply, FastifyRequest } from 'fastify'

const COOKIE = 'refugio_session'
const SESSION_MS = 12 * 60 * 60 * 1000
const attempts = new Map<string, { count: number; until: number }>()
const DUMMY_HASH = 'scrypt:2c54a95eb3c64142df1bc7b864ed48ed:84a957b1d918a235ad01f915fc11ff77746f499ab7dfe28754161541c82044489032e0902d25f92870322ff5a3a88b3146d3b795abac00695102a0686c2f92e7'

function parseCookie(header: string | undefined, name: string): string | undefined {
  const entry = header?.split(';').map(part => part.trim()).find(part => part.startsWith(`${name}=`))
  return entry?.slice(name.length + 1)
}

function sessionCookie(token: string, secure: boolean, maxAge: number): string {
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`
}

function csrfToken(secret: string, token: string): string {
  return createHmac('sha256', secret).update(token).digest('hex')
}

export function createApp(config: AppConfig, db: Database, pool: Pool) {
  const flow = new FlowService(config, db)
  const app = Fastify({
    trustProxy: config.trustedProxyIp || false,
    logger: { redact: ['req.headers.cookie', 'req.headers.authorization', 'req.headers.x-webhook-secret', 'res.headers.set-cookie'] },
    bodyLimit: 64 * 1024,
    requestTimeout: 15_000,
  })

  app.addHook('onRequest', async (_request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('Referrer-Policy', 'no-referrer')
    reply.header('X-Frame-Options', 'DENY')
    if (config.nodeEnv === 'production') {
      reply.header('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'")
    }
    if (_request.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store')
  })

  app.get('/api/health/live', async () => ({ status: 'ok' }))
  app.get('/api/health/ready', async (_request, reply) => {
    try {
      await pool.query('SELECT 1')
      await db.select({ id: admins.id }).from(admins).limit(1)
      return { status: 'ok', database: 'connected' }
    } catch {
      return reply.code(503).send({ status: 'unavailable' })
    }
  })

  async function currentSession(cookie: string | undefined) {
    const token = parseCookie(cookie, COOKIE)
    if (!token || token.length > 100) return null
    const [session] = await db.select().from(adminSessions)
      .where(and(eq(adminSessions.tokenHash, tokenHash(token)), gt(adminSessions.expiresAt, new Date()))).limit(1)
    if (!session) return null
    const [admin] = await db.select({ id: admins.id, username: admins.username, displayName: admins.displayName,
      role: admins.role, hidden: admins.hidden }).from(admins)
      .where(and(eq(admins.id, session.adminId), eq(admins.active, true))).limit(1)
    return admin ? { admin, token } : null
  }

  // Acceso al panel: sesión válida y usuario activo; en cambios, token CSRF; en acciones de administración, rol admin.
  async function adminAccess(request: FastifyRequest, reply: FastifyReply, mutation = false, adminOnly = false) {
    const session = await currentSession(request.headers.cookie)
    if (!session) { reply.code(401).send({ error: 'No autenticado' }); return null }
    if (mutation && request.headers['x-csrf-token'] !== csrfToken(config.sessionSecret, session.token)) {
      reply.code(403).send({ error: 'Solicitud no autorizada' }); return null
    }
    if (adminOnly && session.admin.role !== 'admin') {
      reply.code(403).send({ error: 'Solo un administrador puede hacer esto' }); return null
    }
    return session.admin
  }
  const sessionInfo = (admin: { username: string; displayName: string | null; role: Role }, token: string) =>
    ({ username: admin.username, displayName: admin.displayName, role: admin.role, csrfToken: csrfToken(config.sessionSecret, token) })

  app.post<{ Body: { username?: unknown; password?: unknown } }>('/api/auth/login', {
    schema: { body: { type: 'object', required: ['username', 'password'], additionalProperties: false,
      properties: { username: { type: 'string', minLength: 1, maxLength: 80 }, password: { type: 'string', minLength: 1, maxLength: 1024 } } } },
  }, async (request, reply) => {
    const key = request.ip
    const now = Date.now()
    const attempt = attempts.get(key)
    if (attempt && attempt.until > now && attempt.count >= 5) return reply.code(429).send({ error: 'Demasiados intentos. Intenta más tarde.' })
    const username = String(request.body.username).trim()
    const password = String(request.body.password)
    const [admin] = await db.select().from(admins).where(eq(admins.username, username)).limit(1)
    const valid = await verifyPassword(password, admin?.passwordHash ?? DUMMY_HASH)
    if (!admin || !valid || !admin.active) {
      attempts.set(key, { count: (attempt?.until ?? 0) > now ? attempt!.count + 1 : 1, until: now + 15 * 60 * 1000 })
      if (attempts.size > 5000) attempts.clear()
      await recordAdminAudit(db, { adminId: admin?.id ?? null, event: 'admin.login_failed',
        detail: `usuario «${username.slice(0, 40)}»${admin ? '' : ' (no existe)'}` })
      return reply.code(401).send({ error: 'Credenciales incorrectas' })
    }
    attempts.delete(key)
    const token = newSessionToken()
    await db.insert(adminSessions).values({ tokenHash: tokenHash(token), adminId: admin.id, expiresAt: new Date(now + SESSION_MS) })
    await db.update(admins).set({ lastLoginAt: new Date() }).where(eq(admins.id, admin.id))
    await recordAdminAudit(db, { adminId: admin.id, event: 'admin.login' })
    reply.header('Set-Cookie', sessionCookie(token, config.nodeEnv === 'production', SESSION_MS / 1000))
    return sessionInfo(admin, token)
  })

  app.get('/api/auth/session', async (request, reply) => {
    const session = await currentSession(request.headers.cookie)
    if (!session) return reply.code(401).send({ error: 'No autenticado' })
    return sessionInfo(session.admin, session.token)
  })

  app.post('/api/auth/logout', async (request, reply) => {
    const session = await currentSession(request.headers.cookie)
    if (!session) return reply.code(401).send({ error: 'No autenticado' })
    if (request.headers['x-csrf-token'] !== csrfToken(config.sessionSecret, session.token)) {
      return reply.code(403).send({ error: 'Solicitud no autorizada' })
    }
    await db.delete(adminSessions).where(eq(adminSessions.tokenHash, tokenHash(session.token)))
    await recordAdminAudit(db, { adminId: session.admin.id, event: 'admin.logout' })
    reply.header('Set-Cookie', sessionCookie('', config.nodeEnv === 'production', 0))
    return { ok: true }
  })

  app.post('/api/webhooks/evolution', { bodyLimit: 6 * 1024 * 1024 }, async (request, reply) => {
    if (config.whatsappMode !== 'evolution') return reply.code(404).send({ error: 'No encontrado' })
    const expected = Buffer.from(config.evolutionWebhookSecret!)
    const received = Buffer.from(String(request.headers['x-webhook-secret'] ?? ''))
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) {
      return reply.code(401).send({ error: 'No autorizado' })
    }
    const inbound = parseEvolutionWebhook(request.body, config.evolutionInstance)
    if (!inbound) return { accepted: false }
    return { accepted: await flow.accept(inbound) }
  })

  app.get('/api/admin/requests', async (request, reply) => {
    if (!await adminAccess(request, reply)) return
    const rows = await db.select({ id: requests.id, code: requests.code, contactJid: requests.contactJid,
      kind: requests.kind, status: requests.status, requestedAmount: requests.requestedAmount,
      approvedAmount: requests.approvedAmount, summary: requests.summary, hasProof: requests.hasProof,
      assignedAdminId: requests.assignedAdminId, adminReason: requests.adminReason, origin: requests.origin,
      createdAt: requests.createdAt, updatedAt: requests.updatedAt })
      .from(requests).orderBy(desc(requests.createdAt)).limit(100)
    return { requests: rows }
  })

  app.get('/api/admin/messages', async (request, reply) => {
    if (!await adminAccess(request, reply)) return
    const rows = await db.select({ id: outgoingMessages.id, recipientJid: outgoingMessages.recipientJid,
      body: outgoingMessages.body, status: outgoingMessages.status, mediaMime: outgoingMessages.mediaMime,
      remoteMessageId: outgoingMessages.remoteMessageId, createdAt: outgoingMessages.createdAt })
      .from(outgoingMessages).orderBy(desc(outgoingMessages.id)).limit(100)
    return { messages: rows }
  })

  app.post<{ Params: { id: string } }>('/api/admin/messages/:id/retry', async (request, reply) => {
    const admin = await adminAccess(request, reply, true)
    if (!admin) return
    const id = Number(request.params.id)
    if (!Number.isSafeInteger(id) || id < 1) return reply.code(400).send({ error: 'Mensaje inválido' })
    const updated = await db.update(outgoingMessages).set({ status: 'pending', attempts: 0,
      nextAttemptAt: new Date(), leaseUntil: null })
      .where(and(eq(outgoingMessages.id, id), eq(outgoingMessages.status, 'failed')))
    if (updated[0].affectedRows !== 1) return reply.code(409).send({ error: 'El mensaje no está pendiente de reintento' })
    await recordAdminAudit(db, { adminId: admin.id, event: 'message.retry', detail: `mensaje ${id}` })
    return { ok: true }
  })

  app.get('/api/admin/contacts', async (request, reply) => {
    if (!await adminAccess(request, reply)) return
    const rows = await db.select({ jid: contacts.jid, name: contacts.name, customerName: contacts.customerName, createdAt: contacts.createdAt,
      lastMessageAt: contacts.lastMessageAt, webgunUser: webgunAccounts.webgunUser, adminId: admins.id })
      .from(contacts).leftJoin(webgunAccounts, eq(webgunAccounts.contactJid, contacts.jid))
      .leftJoin(admins, eq(admins.whatsappJid, contacts.jid))
      .orderBy(desc(contacts.lastMessageAt)).limit(200)
    return { contacts: rows.map(({ adminId, ...row }) => ({ ...row, isAdmin: !!adminId })) }
  })

  // Historial de un número: mensajes recibidos y enviados, más sus solicitudes.
  app.get<{ Params: { jid: string } }>('/api/admin/conversations/:jid', async (request, reply) => {
    if (!await adminAccess(request, reply)) return
    const jid = request.params.jid
    if (!/^[0-9]{5,20}@(s\.whatsapp\.net|lid)$/.test(jid)) return reply.code(400).send({ error: 'Contacto inválido' })
    const [incoming, outgoing, contactRequests, profile] = await Promise.all([
      db.select({ id: incomingMessages.id, text: incomingMessages.text, mediaMime: incomingMessages.mediaMime,
        status: incomingMessages.status, createdAt: incomingMessages.createdAt })
        .from(incomingMessages).where(eq(incomingMessages.senderJid, jid)).orderBy(desc(incomingMessages.id)).limit(200),
      db.select({ id: outgoingMessages.id, body: outgoingMessages.body, status: outgoingMessages.status,
        mediaMime: outgoingMessages.mediaMime, createdAt: outgoingMessages.createdAt, sentAt: outgoingMessages.sentAt })
        .from(outgoingMessages).where(eq(outgoingMessages.recipientJid, jid)).orderBy(desc(outgoingMessages.id)).limit(200),
      db.select({ id: requests.id, code: requests.code, kind: requests.kind, status: requests.status,
        requestedAmount: requests.requestedAmount, approvedAmount: requests.approvedAmount, createdAt: requests.createdAt })
        .from(requests).where(eq(requests.contactJid, jid)).orderBy(desc(requests.createdAt)).limit(50),
      db.select({ name: contacts.name, customerName: contacts.customerName, createdAt: contacts.createdAt,
        lastMessageAt: contacts.lastMessageAt, webgunUser: webgunAccounts.webgunUser, accountCreatedAt: webgunAccounts.createdAt,
        accessSentAt: webgunAccounts.accessSentAt, adminId: admins.id })
        .from(contacts).leftJoin(webgunAccounts, eq(webgunAccounts.contactJid, contacts.jid))
        .leftJoin(admins, eq(admins.whatsappJid, contacts.jid)).where(eq(contacts.jid, jid)).limit(1),
    ])
    const [row] = profile
    const contact = row ? (({ adminId, ...rest }) => ({ ...rest, isAdmin: !!adminId }))(row) : null
    return { contact, recharge: flow.panelRechargeMode(jid), incoming, outgoing, requests: contactRequests }
  })

  // Recarga directa desde el panel: queda aprobada por quien la hace y el cliente recibe solo el resultado.
  app.post<{ Params: { jid: string }; Body: { amount?: unknown; reason?: unknown } }>('/api/admin/contacts/:jid/recharge', async (request, reply) => {
    const admin = await adminAccess(request, reply, true)
    if (!admin) return
    const jid = request.params.jid
    if (!/^[0-9]{5,20}@(s\.whatsapp\.net|lid)$/.test(jid)) return reply.code(400).send({ error: 'Contacto inválido' })
    const amount = typeof request.body?.amount === 'number' ? request.body.amount
      : typeof request.body?.amount === 'string' ? Number(request.body.amount.replace(/[.$\s]/g, '')) : NaN
    const reason = typeof request.body?.reason === 'string' ? request.body.reason : null
    const result = await flow.panelRecharge({ contactJid: jid, amount, reason, adminId: admin.id })
    if (!result.ok) return reply.code(result.status).send({ error: result.error })
    return { id: result.id, code: result.code, live: result.live }
  })

  // Seguimiento: línea de tiempo de solicitudes, interpretaciones del modelo y acciones del panel.
  app.get<{ Querystring: { jid?: string; requestId?: string; limit?: string } }>('/api/admin/audit', async (request, reply) => {
    if (!await adminAccess(request, reply)) return
    const limit = Math.min(Math.max(Number(request.query.limit) || 200, 1), 500)
    const jid = request.query.jid && /^[\w.@-]{5,100}$/.test(request.query.jid) ? request.query.jid : null
    const requestId = request.query.requestId && /^[\w-]{36}$/.test(request.query.requestId) ? request.query.requestId : null
    const eventsWhere = requestId ? eq(requestEvents.requestId, requestId) : jid ? eq(requestEvents.contactJid, jid) : undefined
    const events = await db.select({ id: requestEvents.id, requestId: requestEvents.requestId, requestCode: requestEvents.requestCode,
      contactJid: requestEvents.contactJid, kind: requestEvents.kind, event: requestEvents.event, fromStatus: requestEvents.fromStatus,
      toStatus: requestEvents.toStatus, actor: requestEvents.actor, adminUsername: admins.username, adminDisplayName: admins.displayName,
      adminHidden: admins.hidden, amount: requestEvents.amount,
      detail: requestEvents.detail, createdAt: requestEvents.createdAt })
      .from(requestEvents).leftJoin(admins, eq(admins.id, requestEvents.adminId))
      .where(eventsWhere).orderBy(desc(requestEvents.id)).limit(limit)
    const agent = requestId ? [] : await db.select().from(agentLogs)
      .where(jid ? eq(agentLogs.contactJid, jid) : undefined).orderBy(desc(agentLogs.id)).limit(limit)
    // Acciones del panel: las de una solicitud, o todas en la vista general (no se filtran por contacto).
    const audit = jid && !requestId ? [] : await db.select({ id: auditEvents.id, adminUsername: admins.username,
      adminDisplayName: admins.displayName, adminHidden: admins.hidden, event: auditEvents.event,
      requestId: auditEvents.requestId, detail: auditEvents.detail, createdAt: auditEvents.createdAt })
      .from(auditEvents).leftJoin(admins, eq(admins.id, auditEvents.adminId))
      .where(requestId ? eq(auditEvents.requestId, requestId) : undefined).orderBy(desc(auditEvents.id)).limit(limit)
    const named = <T extends { adminUsername: string | null; adminDisplayName: string | null; adminHidden: boolean | null }>(rows: T[]) =>
      rows.map(({ adminUsername, adminDisplayName, adminHidden, ...row }) =>
        ({ ...row, admin: actorName({ username: adminUsername, displayName: adminDisplayName, hidden: adminHidden }) }))
    return { events: named(events), agent, audit: named(audit) }
  })

  // Saldo de la caja: lo lee el worker; consultar esta ruta marca el panel como abierto (lectura programada).
  const workerExpected = [config.webgunRegistrationMode, config.webgunRechargeMode, config.webgunWithdrawalMode].includes('live')
  async function cashierState() {
    const [row] = await db.select().from(cashierBalance).where(eq(cashierBalance.id, 1)).limit(1)
    if (row) return row
    await db.insert(cashierBalance).values({ id: 1 }).onDuplicateKeyUpdate({ set: { id: 1 } })
    return (await db.select().from(cashierBalance).where(eq(cashierBalance.id, 1)).limit(1))[0]
  }
  function cashierView(row: typeof cashierBalance.$inferSelect) {
    return { balance: row.balance, readAt: row.readAt, source: row.source, dirty: row.dirty, error: row.error,
      attemptAt: row.attemptAt, pending: manualPending(row), canRefresh: workerExpected && manualRefreshAllowed(row, new Date()),
      workerExpected, intervalMinutes: config.webgunCashierRefreshMinutes }
  }

  app.get('/api/admin/cashier', async (request, reply) => {
    if (!await adminAccess(request, reply)) return
    const row = await cashierState()
    const now = new Date()
    if (now.getTime() - (row.panelSeenAt?.getTime() ?? 0) > 30_000) {
      await db.update(cashierBalance).set({ panelSeenAt: now }).where(eq(cashierBalance.id, 1))
    }
    return cashierView(row)
  })

  app.post('/api/admin/cashier/refresh', async (request, reply) => {
    const admin = await adminAccess(request, reply, true)
    if (!admin) return
    if (!workerExpected) return reply.code(409).send({ error: 'El worker de la caja no está activo: no hay operaciones reales habilitadas.' })
    const row = await cashierState()
    if (!manualRefreshAllowed(row, new Date())) return reply.code(429).send({ error: 'Espera un minuto entre actualizaciones del saldo.' })
    await db.update(cashierBalance).set({ requestedAt: new Date(), panelSeenAt: new Date() }).where(eq(cashierBalance.id, 1))
    await recordAdminAudit(db, { adminId: admin.id, event: 'cashier.refresh_requested' })
    return cashierView(await cashierState())
  })

  app.get('/api/admin/settings/recharge', async (request, reply) => {
    if (!await adminAccess(request, reply)) return
    const [settings] = await db.select({ instructions: transferSettings.instructions,
      updatedAt: transferSettings.updatedAt }).from(transferSettings).where(eq(transferSettings.id, 1)).limit(1)
    return { instructions: settings?.instructions ?? '', updatedAt: settings?.updatedAt ?? null }
  })

  app.post<{ Body: { instructions: string } }>('/api/admin/settings/recharge', {
    schema: { body: { type: 'object', required: ['instructions'], additionalProperties: false,
      properties: { instructions: { type: 'string', maxLength: 2000 } } } },
  }, async (request, reply) => {
    const admin = await adminAccess(request, reply, true, true)
    if (!admin) return
    const instructions = request.body.instructions.trim()
    await db.insert(transferSettings).values({ id: 1, instructions })
      .onDuplicateKeyUpdate({ set: { instructions, updatedAt: new Date() } })
    await recordAdminAudit(db, { adminId: admin.id, event: 'settings.recharge.updated', detail: instructions })
    return { ok: true }
  })

  app.post<{ Body: { phone: string } }>('/api/admin/me/whatsapp', {
    schema: { body: { type: 'object', required: ['phone'], additionalProperties: false,
      properties: { phone: { type: 'string', minLength: 8, maxLength: 100 } } } },
  }, async (request, reply) => {
    const admin = await adminAccess(request, reply, true)
    if (!admin) return
    const raw = request.body.phone.trim()
    const jid = /^\d{8,20}$/.test(raw) ? `${raw}@s.whatsapp.net` : raw
    if (!/^\d{5,20}@(s\.whatsapp\.net|lid)$/.test(jid)) return reply.code(400).send({ error: 'Número o ID de WhatsApp inválido' })
    const [current] = await db.select({ jid: admins.whatsappJid }).from(admins).where(eq(admins.id, admin.id)).limit(1)
    if (current?.jid && current.jid !== jid) {
      const [pending] = await db.select({ id: requests.id }).from(requests)
        .where(and(eq(requests.assignedAdminId, admin.id), inArray(requests.status, ['collecting', 'awaiting_approval', 'approved']))).limit(1)
      if (pending) return reply.code(409).send({ error: 'Resuelve primero las solicitudes asignadas antes de cambiar tu número' })
    }
    try { await db.update(admins).set({ whatsappJid: jid }).where(eq(admins.id, admin.id)) }
    catch { return reply.code(409).send({ error: 'Ese número ya está asignado a otro administrador' }) }
    await recordAdminAudit(db, { adminId: admin.id, event: 'admin.whatsapp.updated', detail: current?.jid ? `antes ${current.jid}, ahora ${jid}` : `ahora ${jid}` })
    return { jid }
  })

  app.get('/api/admin/me', async (request, reply) => {
    const admin = await adminAccess(request, reply)
    if (!admin) return
    const [record] = await db.select({ username: admins.username, displayName: admins.displayName, role: admins.role,
      whatsappJid: admins.whatsappJid }).from(admins).where(eq(admins.id, admin.id)).limit(1)
    return { ...record, whatsappMode: config.whatsappMode, webgunRegistrationMode: config.webgunRegistrationMode,
      webgunRegistrationRestricted: config.webgunRegistrationAllowlist.length > 0,
      webgunRechargeMode: config.webgunRechargeMode, webgunRechargeRestricted: config.webgunRechargeAllowlist.length > 0,
      webgunWithdrawalMode: config.webgunWithdrawalMode, webgunWithdrawalRestricted: config.webgunWithdrawalAllowlist.length > 0,
      agentEnabled: !!config.openaiApiKey, model: config.openaiModel }
  })

  app.post<{ Body: { sender: string; text: string; mediaData?: string; mediaMime?: string; quotedMessageId?: string } }>('/api/admin/simulate', {
    bodyLimit: 4 * 1024 * 1024,
    schema: { body: { type: 'object', required: ['sender', 'text'], additionalProperties: false,
      properties: { sender: { type: 'string', minLength: 8, maxLength: 100 }, text: { type: 'string', maxLength: 4000 },
        mediaData: { type: 'string', maxLength: 3_000_000 }, mediaMime: { type: 'string', maxLength: 100 },
        quotedMessageId: { type: 'string', maxLength: 160 } } } },
  }, async (request, reply) => {
    const simulator = await adminAccess(request, reply, true, true)
    if (!simulator) return
    if (config.whatsappMode !== 'mock' || config.nodeEnv === 'production') return reply.code(404).send({ error: 'Disponible solo en simulación local' })
    const raw = request.body.sender.trim()
    const senderJid = /^\d{8,20}$/.test(raw) ? `${raw}@s.whatsapp.net` : raw
    if (!/^\d{5,20}@(s\.whatsapp\.net|lid)$/.test(senderJid)) return reply.code(400).send({ error: 'Remitente inválido' })
    await flow.accept({ instance: 'mock', messageId: randomUUID(), senderJid,
      text: request.body.text, mediaData: request.body.mediaData, mediaMime: request.body.mediaMime,
      quotedMessageId: request.body.quotedMessageId })
    await recordAdminAudit(db, { adminId: simulator.id, event: 'simulator.message', detail: `como ${senderJid}` })
    await flow.tick()
    return { accepted: true }
  })

  registerUserRoutes(app, db, adminAccess)

  let timer: NodeJS.Timeout | undefined
  app.addHook('onReady', async () => {
    timer = setInterval(() => { void flow.tick().catch(error => app.log.error(error, 'Error del worker de mensajes')) }, 2000)
    timer.unref()
    await flow.tick()
  })
  app.addHook('onClose', async () => { if (timer) clearInterval(timer) })

  const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../web/dist')
  if (existsSync(webRoot)) {
    app.register(fastifyStatic, { root: webRoot, prefix: '/' })
    app.setNotFoundHandler((request, reply) => {
      if (request.url.startsWith('/api/')) return reply.code(404).send({ error: 'No encontrado' })
      return reply.sendFile('index.html')
    })
  } else if (config.nodeEnv === 'production') {
    throw new Error('Falta la compilación de la web: web/dist')
  }
  return app
}
