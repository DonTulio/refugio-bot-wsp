import { mysqlTable, varchar, timestamp, bigint, index } from 'drizzle-orm/mysql-core'

export const admins = mysqlTable('admins', {
  id: varchar('id', { length: 36 }).primaryKey(),
  username: varchar('username', { length: 80 }).notNull().unique(),
  passwordHash: varchar('password_hash', { length: 255 }).notNull(),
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
  createdAt: timestamp('created_at').notNull().defaultNow(),
}, (table) => [index('audit_events_created_idx').on(table.createdAt)])
