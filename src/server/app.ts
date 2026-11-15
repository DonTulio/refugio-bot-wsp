import { createHmac } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import Fastify from 'fastify'
import fastifyStatic from '@fastify/static'
import { and, eq, gt } from 'drizzle-orm'
import { admins, adminSessions, auditEvents } from '../db/schema.js'
import { newSessionToken, tokenHash, verifyPassword } from '../auth/crypto.js'
import type { AppConfig } from '../config.js'
import type { Database } from '../db/client.js'
import type { Pool } from 'mysql2/promise'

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
  const app = Fastify({
    logger: { redact: ['req.headers.cookie', 'req.headers.authorization', 'res.headers.set-cookie'] },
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
    const [admin] = await db.select({ id: admins.id, username: admins.username }).from(admins)
      .where(eq(admins.id, session.adminId)).limit(1)
    return admin ? { admin, token } : null
  }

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
    if (!admin || !valid) {
      attempts.set(key, { count: (attempt?.until ?? 0) > now ? attempt!.count + 1 : 1, until: now + 15 * 60 * 1000 })
      if (attempts.size > 5000) attempts.clear()
      return reply.code(401).send({ error: 'Credenciales incorrectas' })
    }
    attempts.delete(key)
    const token = newSessionToken()
    await db.insert(adminSessions).values({ tokenHash: tokenHash(token), adminId: admin.id, expiresAt: new Date(now + SESSION_MS) })
    await db.insert(auditEvents).values({ adminId: admin.id, event: 'admin.login' })
    reply.header('Set-Cookie', sessionCookie(token, config.nodeEnv === 'production', SESSION_MS / 1000))
    return { username: admin.username, csrfToken: csrfToken(config.sessionSecret, token) }
  })

  app.get('/api/auth/session', async (request, reply) => {
    const session = await currentSession(request.headers.cookie)
    if (!session) return reply.code(401).send({ error: 'No autenticado' })
    return { username: session.admin.username, csrfToken: csrfToken(config.sessionSecret, session.token) }
  })

  app.post('/api/auth/logout', async (request, reply) => {
    const session = await currentSession(request.headers.cookie)
    if (!session) return reply.code(401).send({ error: 'No autenticado' })
    if (request.headers['x-csrf-token'] !== csrfToken(config.sessionSecret, session.token)) {
      return reply.code(403).send({ error: 'Solicitud no autorizada' })
    }
    await db.delete(adminSessions).where(eq(adminSessions.tokenHash, tokenHash(session.token)))
    await db.insert(auditEvents).values({ adminId: session.admin.id, event: 'admin.logout' })
    reply.header('Set-Cookie', sessionCookie('', config.nodeEnv === 'production', 0))
    return { ok: true }
  })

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
