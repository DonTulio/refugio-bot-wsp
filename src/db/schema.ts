import { mysqlTable, varchar, timestamp, bigint, index, int, text, longtext, mysqlEnum, uniqueIndex, boolean } from 'drizzle-orm/mysql-core'

export const admins = mysqlTable('admins', {
  id: varchar('id', { length: 36 }).primaryKey(),
  username: varchar('username', { length: 80 }).notNull().unique(),
  whatsappJid: varchar('whatsapp_jid', { length: 100 }).unique(),
  passwordHash: varchar('password_hash', { length: 255 }).notNull(),
  // admin: todo, incluida la gestión de usuarios y la configuración; operator: operación diaria.
  role: mysqlEnum('role', ['admin', 'operator']).notNull().default('admin'),
  // Usuario de soporte (por ejemplo qa_admin): no aparece en el panel ni puede ser editado por otros.
  // Solo se crea con `npm run admin:create -- usuario --oculto`.
  hidden: boolean('hidden').notNull().default(false),
  // Desactivado: no puede ingresar ni recibe avisos. No se borra para conservar la auditoría.
  active: boolean('active').notNull().default(true),
  displayName: varchar('display_name', { length: 80 }),
  lastLoginAt: timestamp('last_login_at'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
})

export const adminSessions = mysqlTable('admin_sessions', {
  tokenHash: varchar('token_hash', { length: 64 }).primaryKey(),
  adminId: varchar('admin_id', { length: 36 }).notNull().references(() => admins.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at').notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, (table) => [index('admin_sessions_admin_idx').on(table.adminId)])

export const auditEvents = mysqlTable('audit_events', {
  id: bigint('id', { mode: 'number' }).primaryKey().autoincrement(),
  adminId: varchar('admin_id', { length: 36 }).references(() => admins.id, { onDelete: 'set null' }),
  event: varchar('event', { length: 80 }).notNull(),
  // Sin clave foránea: la auditoría debe sobrevivir a un vaciado de solicitudes.
  requestId: varchar('request_id', { length: 36 }),
  detail: varchar('detail', { length: 500 }),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, (table) => [index('audit_events_created_idx').on(table.createdAt), index('audit_events_request_idx').on(table.requestId)])

export const contacts = mysqlTable('contacts', {
  jid: varchar('jid', { length: 100 }).primaryKey(),
  name: varchar('name', { length: 120 }),
  // Nombre o apodo que la persona dio al registrarse (name es el del perfil de WhatsApp y cambia solo).
  customerName: varchar('customer_name', { length: 80 }),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  lastMessageAt: timestamp('last_message_at').notNull().defaultNow(),
})

export const requests = mysqlTable('requests', {
  id: varchar('id', { length: 36 }).primaryKey(),
  code: varchar('code', { length: 12 }).notNull().unique(),
  contactJid: varchar('contact_jid', { length: 100 }).notNull().references(() => contacts.jid),
  kind: mysqlEnum('kind', ['registration', 'recharge', 'withdrawal']).notNull(),
  status: mysqlEnum('status', ['collecting', 'awaiting_client_confirmation', 'awaiting_approval', 'approved', 'processing', 'awaiting_payout', 'completed', 'rejected', 'cancelled', 'insufficient_funds', 'simulated', 'needs_review']).notNull(),
  requestedAmount: bigint('requested_amount', { mode: 'number' }),
  approvedAmount: bigint('approved_amount', { mode: 'number' }),
  summary: text('summary'),
  hasProof: int('has_proof').notNull().default(0),
  // «panel»: recarga directa hecha por un usuario del panel (sin comprobante ni aprobación por WhatsApp).
  origin: mysqlEnum('origin', ['whatsapp', 'panel']).notNull().default('whatsapp'),
  assignedAdminId: varchar('assigned_admin_id', { length: 36 }).references(() => admins.id),
  adminReason: text('admin_reason'),
  clientConfirmedAt: timestamp('client_confirmed_at'),
  nextReminderAt: timestamp('next_reminder_at'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
}, (table) => [
  index('requests_contact_status_idx').on(table.contactJid, table.status),
  index('requests_admin_status_idx').on(table.assignedAdminId, table.status),
  index('requests_reminder_idx').on(table.status, table.nextReminderAt),
])

export const incomingMessages = mysqlTable('incoming_messages', {
  id: bigint('id', { mode: 'number' }).primaryKey().autoincrement(),
  instance: varchar('instance', { length: 80 }).notNull(),
  messageId: varchar('message_id', { length: 160 }).notNull(),
  senderJid: varchar('sender_jid', { length: 100 }).notNull(),
  text: text('text'),
  quotedMessageId: varchar('quoted_message_id', { length: 160 }),
  mediaData: longtext('media_data'),
  mediaMime: varchar('media_mime', { length: 100 }),
  status: mysqlEnum('status', ['pending', 'processing', 'done', 'failed']).notNull().default('pending'),
  leaseUntil: timestamp('lease_until'),
  attempts: int('attempts').notNull().default(0),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, (table) => [
  uniqueIndex('incoming_instance_message_idx').on(table.instance, table.messageId),
  index('incoming_status_lease_idx').on(table.status, table.leaseUntil),
  index('incoming_sender_status_created_idx').on(table.senderJid, table.status, table.createdAt),
])

export const outgoingMessages = mysqlTable('outgoing_messages', {
  id: bigint('id', { mode: 'number' }).primaryKey().autoincrement(),
  dedupeKey: varchar('dedupe_key', { length: 160 }).notNull().unique(),
  requestId: varchar('request_id', { length: 36 }).references(() => requests.id),
  recipientJid: varchar('recipient_jid', { length: 100 }).notNull(),
  body: text('body').notNull(),
  encryptedBody: longtext('encrypted_body'),
  mediaData: longtext('media_data'),
  mediaMime: varchar('media_mime', { length: 100 }),
  remoteMessageId: varchar('remote_message_id', { length: 160 }),
  status: mysqlEnum('status', ['pending', 'sending', 'sent', 'failed']).notNull().default('pending'),
  attempts: int('attempts').notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at').notNull().defaultNow(),
  leaseUntil: timestamp('lease_until'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  sentAt: timestamp('sent_at'),
}, (table) => [index('outgoing_status_next_idx').on(table.status, table.nextAttemptAt)])

export const webgunAccounts = mysqlTable('webgun_accounts', {
  contactJid: varchar('contact_jid', { length: 100 }).primaryKey().references(() => contacts.jid),
  webgunUser: varchar('webgun_user', { length: 20 }).notNull().unique(),
  requestId: varchar('request_id', { length: 36 }).notNull().unique().references(() => requests.id),
  // Enlace de acceso de WebGun cifrado con WEBGUN_MESSAGE_KEY: se reenvía si el cliente borró el chat.
  accessUrlSealed: longtext('access_url_sealed'),
  accessSentAt: timestamp('access_sent_at'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
})

export const withdrawalLocks = mysqlTable('withdrawal_locks', {
  contactJid: varchar('contact_jid', { length: 100 }).primaryKey().references(() => contacts.jid),
  requestId: varchar('request_id', { length: 36 }).notNull().unique().references(() => requests.id),
  createdAt: timestamp('created_at').notNull().defaultNow(),
})

export const webgunJobs = mysqlTable('webgun_jobs', {
  requestId: varchar('request_id', { length: 36 }).primaryKey().references(() => requests.id),
  status: mysqlEnum('status', ['pending', 'preparing', 'submitting', 'done', 'needs_review']).notNull().default('pending'),
  attempts: int('attempts').notNull().default(0),
  nextAttemptAt: timestamp('next_attempt_at').notNull().defaultNow(),
  leaseUntil: timestamp('lease_until'),
  errorCode: varchar('error_code', { length: 80 }),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
}, (table) => [index('webgun_jobs_status_next_idx').on(table.status, table.nextAttemptAt)])

export const transferSettings = mysqlTable('transfer_settings', {
  id: int('id').primaryKey(),
  instructions: text('instructions').notNull(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
})

export const pendingRechargeProofs = mysqlTable('pending_recharge_proofs', {
  contactJid: varchar('contact_jid', { length: 100 }).primaryKey().references(() => contacts.jid),
  sourceMessageId: varchar('source_message_id', { length: 160 }).notNull(),
  mediaData: longtext('media_data').notNull(),
  mediaMime: varchar('media_mime', { length: 100 }).notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, table => [index('pending_recharge_proofs_created_idx').on(table.createdAt)])

export const balanceQueries = mysqlTable('balance_queries', {
  contactJid: varchar('contact_jid', { length: 100 }).primaryKey().references(() => contacts.jid),
  queryId: varchar('query_id', { length: 36 }).notNull(),
  webgunUser: varchar('webgun_user', { length: 20 }).notNull(),
  status: mysqlEnum('status', ['pending', 'checking', 'ready', 'failed', 'consumed']).notNull(),
  balance: bigint('balance', { mode: 'number' }),
  attempts: int('attempts').notNull().default(0),
  leaseUntil: timestamp('lease_until'),
  createdAt: timestamp('created_at').notNull().defaultNow(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
}, table => [index('balance_queries_status_lease_idx').on(table.status, table.leaseUntil)])

// Línea de tiempo de cada solicitud: creación, cambios de estado y de monto, con quién los hizo.
// Sin claves foráneas a propósito: el historial se conserva aunque se vacíen solicitudes o contactos.
export const requestEvents = mysqlTable('request_events', {
  id: bigint('id', { mode: 'number' }).primaryKey().autoincrement(),
  requestId: varchar('request_id', { length: 36 }).notNull(),
  requestCode: varchar('request_code', { length: 12 }),
  contactJid: varchar('contact_jid', { length: 100 }).notNull(),
  kind: varchar('kind', { length: 20 }).notNull(),
  event: varchar('event', { length: 60 }).notNull(),
  fromStatus: varchar('from_status', { length: 40 }),
  toStatus: varchar('to_status', { length: 40 }),
  actor: mysqlEnum('actor', ['client', 'admin', 'worker', 'system']).notNull(),
  adminId: varchar('admin_id', { length: 36 }),
  amount: bigint('amount', { mode: 'number' }),
  detail: varchar('detail', { length: 500 }),
  createdAt: timestamp('created_at', { fsp: 3 }).notNull().defaultNow(),
}, table => [
  index('request_events_request_idx').on(table.requestId, table.createdAt),
  index('request_events_contact_idx').on(table.contactJid, table.createdAt),
  index('request_events_created_idx').on(table.createdAt),
])

// Cada interpretación del modelo (sin el texto del cliente: se enlaza al mensaje entrante).
export const agentLogs = mysqlTable('agent_logs', {
  id: bigint('id', { mode: 'number' }).primaryKey().autoincrement(),
  contactJid: varchar('contact_jid', { length: 100 }),
  incomingMessageId: bigint('incoming_message_id', { mode: 'number' }),
  classifier: varchar('classifier', { length: 40 }).notNull(),
  promptVersion: varchar('prompt_version', { length: 10 }).notNull(),
  model: varchar('model', { length: 60 }).notNull(),
  stage: varchar('stage', { length: 40 }),
  action: varchar('action', { length: 40 }),
  // applied = se ejecutó la orden; reply = respuesta libre; fallback = se usaron las reglas; error = falló el modelo.
  outcome: mysqlEnum('outcome', ['applied', 'reply', 'fallback', 'error']).notNull(),
  reason: varchar('reason', { length: 120 }),
  latencyMs: int('latency_ms'),
  createdAt: timestamp('created_at', { fsp: 3 }).notNull().defaultNow(),
}, table => [
  index('agent_logs_contact_idx').on(table.contactJid, table.createdAt),
  index('agent_logs_created_idx').on(table.createdAt),
  index('agent_logs_outcome_idx').on(table.outcome, table.createdAt),
])

// Saldo de la caja leído por el worker (una sola fila, id = 1). El panel lo consulta sin abrir el navegador.
export const cashierBalance = mysqlTable('cashier_balance', {
  id: int('id').primaryKey(),
  balance: bigint('balance', { mode: 'number' }),
  readAt: timestamp('read_at'),
  source: mysqlEnum('source', ['operation', 'scheduled', 'manual']),
  // Leído al iniciar sesión, antes de la operación que vino después: por confirmar.
  dirty: boolean('dirty').notNull().default(false),
  requestedAt: timestamp('requested_at'),
  panelSeenAt: timestamp('panel_seen_at'),
  attemptAt: timestamp('attempt_at'),
  error: varchar('error', { length: 80 }),
})
