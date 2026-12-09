import { and, eq, inArray, ne } from 'drizzle-orm'
import type { Database } from '../db/client.js'
import { requests } from '../db/schema.js'
import { DEBITED_WITHDRAWAL_STATUSES } from './withdrawal.js'

// ¿El cliente ya tuvo un retiro descontado? Define si el siguiente retiro tiene mínimo.
export async function hasDebitedWithdrawal(db: Database, contactJid: string, excludeRequestId?: string): Promise<boolean> {
  const conditions = [eq(requests.contactJid, contactJid), eq(requests.kind, 'withdrawal'),
    inArray(requests.status, [...DEBITED_WITHDRAWAL_STATUSES])]
  if (excludeRequestId) conditions.push(ne(requests.id, excludeRequestId))
  const [row] = await db.select({ kind: requests.kind, status: requests.status }).from(requests)
    .where(and(...conditions)).limit(1)
  return !!row && row.kind === 'withdrawal' && (DEBITED_WITHDRAWAL_STATUSES as readonly string[]).includes(row.status)
}
