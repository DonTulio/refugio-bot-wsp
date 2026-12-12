// Usuarios del panel: alta, edición, desactivación y contraseñas. Los usuarios ocultos (soporte, por
// ejemplo qa_admin) no se listan ni se pueden modificar desde aquí; se gestionan con los scripts.
import { randomUUID } from 'node:crypto'
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { recordAdminAudit } from '../audit/events.js'
import { hashPassword, tokenHash, verifyPassword } from '../auth/crypto.js'
import { changeError, normalizeWhatsapp, passwordError, ROLE_LABELS, USERNAME_PATTERN, type Role } from '../auth/users.js'
import type { Database } from '../db/client.js'
import { admins, adminSessions, requests } from '../db/schema.js'

type Actor = { id: string; username: string; displayName: string | null; role: Role; hidden: boolean }
type Access = (request: FastifyRequest, reply: FastifyReply, mutation?: boolean, adminOnly?: boolean) => Promise<Actor | null>

const ROLES = ['admin', 'operator']
const name = (value: string | undefined) => value?.trim().replace(/\s+/g, ' ').slice(0, 80) || null

export function registerUserRoutes(app: FastifyInstance, db: Database, access: Access) {
  async function activeAdmins(): Promise<number> {
    const [row] = await db.select({ total: sql<number>`count(*)` }).from(admins)
      .where(and(eq(admins.role, 'admin'), eq(admins.active, true)))
    return Number(row?.total ?? 0)
  }

  app.get('/api/admin/users', async (request, reply) => {
    const actor = await access(request, reply, false, true)
    if (!actor) return
    const rows = await db.select({ id: admins.id, username: admins.username, displayName: admins.displayName, role: admins.role,
      active: admins.active, whatsappJid: admins.whatsappJid, lastLoginAt: admins.lastLoginAt, createdAt: admins.createdAt })
      .from(admins).where(eq(admins.hidden, false)).orderBy(asc(admins.username))
    return { users: rows.map(row => ({ ...row, self: row.id === actor.id })) }
  })

  app.post<{ Body: { username: string; displayName?: string; role: Role; password: string; phone?: string } }>('/api/admin/users', {
    schema: { body: { type: 'object', required: ['username', 'role', 'password'], additionalProperties: false, properties: {
      username: { type: 'string', minLength: 3, maxLength: 80 }, displayName: { type: 'string', maxLength: 80 },
      role: { type: 'string', enum: ROLES }, password: { type: 'string', minLength: 1, maxLength: 1024 },
      phone: { type: 'string', maxLength: 100 } } } },
  }, async (request, reply) => {
    const actor = await access(request, reply, true, true)
    if (!actor) return
    const username = request.body.username.trim()
    if (!USERNAME_PATTERN.test(username)) return reply.code(400).send({ error: 'El usuario solo admite letras, números, punto, guion y guion bajo (3 a 80)' })
    const weak = passwordError(request.body.password)
    if (weak) return reply.code(400).send({ error: weak })
    const whatsappJid = normalizeWhatsapp(request.body.phone)
    if (whatsappJid === 'invalid') return reply.code(400).send({ error: 'Número o ID de WhatsApp inválido' })
    const [taken] = await db.select({ id: admins.id }).from(admins).where(eq(admins.username, username)).limit(1)
    if (taken) return reply.code(409).send({ error: 'Ese usuario ya existe' })
    const id = randomUUID()
    try {
      await db.insert(admins).values({ id, username, displayName: name(request.body.displayName), role: request.body.role,
        whatsappJid, passwordHash: await hashPassword(request.body.password) })
    } catch { return reply.code(409).send({ error: 'Ese usuario o número ya está registrado' }) }
    await recordAdminAudit(db, { adminId: actor.id, event: 'user.created',
      detail: `«${username}» como ${ROLE_LABELS[request.body.role]}${whatsappJid ? ' con WhatsApp' : ''}` })
    return { id }
  })

  app.post<{ Params: { id: string }; Body: { displayName?: string; role?: Role; active?: boolean } }>('/api/admin/users/:id', {
    schema: { body: { type: 'object', additionalProperties: false, minProperties: 1, properties: {
      displayName: { type: 'string', maxLength: 80 }, role: { type: 'string', enum: ROLES }, active: { type: 'boolean' } } } },
  }, async (request, reply) => {
    const actor = await access(request, reply, true, true)
    if (!actor) return
    const [target] = await db.select().from(admins).where(eq(admins.id, request.params.id)).limit(1)
    if (!target) return reply.code(404).send({ error: 'Usuario no encontrado' })
    const { role, active } = request.body
    const blocked = changeError({ id: actor.id, role: actor.role, active: true, hidden: actor.hidden }, target, { role, active }, await activeAdmins())
    if (blocked) return reply.code(blocked === 'Usuario no encontrado' ? 404 : 409).send({ error: blocked })
    const changes: string[] = []
    const set: Partial<typeof admins.$inferInsert> = {}
    if (request.body.displayName !== undefined && name(request.body.displayName) !== target.displayName) {
      set.displayName = name(request.body.displayName); changes.push(`nombre «${set.displayName ?? '—'}»`)
    }
    if (role && role !== target.role) { set.role = role; changes.push(`rol ${ROLE_LABELS[role]}`) }
    if (active !== undefined && active !== target.active) { set.active = active; changes.push(active ? 'reactivado' : 'desactivado') }
    if (!changes.length) return { ok: true }
    // Se aplica solo si el usuario no cambió entretanto (por ejemplo, otro admin lo desactivó).
    const updated = await db.update(admins).set(set)
      .where(and(eq(admins.id, target.id), eq(admins.role, target.role), eq(admins.active, target.active)))
    if (updated[0].affectedRows !== 1) return reply.code(409).send({ error: 'El usuario cambió mientras lo editabas. Vuelve a intentarlo.' })
    if (active === false) {
      // Sin sesiones abiertas y sin solicitudes asignadas: el bot las reasigna a otro administrador.
      await db.delete(adminSessions).where(eq(adminSessions.adminId, target.id))
      await db.update(requests).set({ assignedAdminId: null })
        .where(and(eq(requests.assignedAdminId, target.id), inArray(requests.status, ['awaiting_approval', 'awaiting_payout'])))
    }
    await recordAdminAudit(db, { adminId: actor.id, event: 'user.updated', detail: `«${target.username}»: ${changes.join(', ')}` })
    return { ok: true }
  })

  app.post<{ Params: { id: string }; Body: { password: string } }>('/api/admin/users/:id/password', {
    schema: { body: { type: 'object', required: ['password'], additionalProperties: false,
      properties: { password: { type: 'string', minLength: 1, maxLength: 1024 } } } },
  }, async (request, reply) => {
    const actor = await access(request, reply, true, true)
    if (!actor) return
    const [target] = await db.select({ id: admins.id, username: admins.username, hidden: admins.hidden }).from(admins)
      .where(eq(admins.id, request.params.id)).limit(1)
    if (!target || (target.hidden && target.id !== actor.id)) return reply.code(404).send({ error: 'Usuario no encontrado' })
    const weak = passwordError(request.body.password)
    if (weak) return reply.code(400).send({ error: weak })
    await db.update(admins).set({ passwordHash: await hashPassword(request.body.password) }).where(eq(admins.id, target.id))
    // Cierra las sesiones abiertas de esa persona para que entre con la nueva contraseña.
    if (target.id !== actor.id) await db.delete(adminSessions).where(eq(adminSessions.adminId, target.id))
    await recordAdminAudit(db, { adminId: actor.id, event: 'user.password_reset', detail: `«${target.username}»` })
    return { ok: true }
  })

  // Mi cuenta: nombre visible y contraseña propia (cualquier rol).
  app.post<{ Body: { displayName: string } }>('/api/admin/me/profile', {
    schema: { body: { type: 'object', required: ['displayName'], additionalProperties: false,
      properties: { displayName: { type: 'string', maxLength: 80 } } } },
  }, async (request, reply) => {
    const actor = await access(request, reply, true)
    if (!actor) return
    await db.update(admins).set({ displayName: name(request.body.displayName) }).where(eq(admins.id, actor.id))
    await recordAdminAudit(db, { adminId: actor.id, event: 'admin.profile.updated' })
    return { ok: true }
  })

  app.post<{ Body: { current: string; next: string } }>('/api/admin/me/password', {
    schema: { body: { type: 'object', required: ['current', 'next'], additionalProperties: false,
      properties: { current: { type: 'string', minLength: 1, maxLength: 1024 }, next: { type: 'string', minLength: 1, maxLength: 1024 } } } },
  }, async (request, reply) => {
    const actor = await access(request, reply, true)
    if (!actor) return
    const [record] = await db.select({ passwordHash: admins.passwordHash }).from(admins).where(eq(admins.id, actor.id)).limit(1)
    if (!record || !await verifyPassword(request.body.current, record.passwordHash)) {
      await recordAdminAudit(db, { adminId: actor.id, event: 'admin.password_change_failed' })
      return reply.code(400).send({ error: 'La contraseña actual no es correcta' })
    }
    const weak = passwordError(request.body.next)
    if (weak) return reply.code(400).send({ error: weak })
    if (request.body.current === request.body.next) return reply.code(400).send({ error: 'La nueva contraseña debe ser distinta de la actual' })
    await db.update(admins).set({ passwordHash: await hashPassword(request.body.next) }).where(eq(admins.id, actor.id))
    // Cierra las otras sesiones abiertas de la misma persona (otros equipos o navegadores).
    const token = request.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith('refugio_session='))?.slice(16)
    if (token) await db.delete(adminSessions).where(and(eq(adminSessions.adminId, actor.id), ne(adminSessions.tokenHash, tokenHash(token))))
    await recordAdminAudit(db, { adminId: actor.id, event: 'admin.password_changed' })
    return { ok: true }
  })
}
