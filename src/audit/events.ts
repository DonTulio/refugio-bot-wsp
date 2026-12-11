// Registro de auditoría y seguimiento. Nunca interrumpe el flujo: si falla, deja un aviso en el log.
// Dentro de una transacción, un INSERT fallido no anula la transacción en MySQL, así que se puede capturar.
import { agentLogs, auditEvents, requestEvents } from '../db/schema.js'

type Inserter = { insert: (table: any) => { values: (value: any) => PromiseLike<unknown> } }

export type RequestRef = { id: string; code?: string | null; contactJid: string; kind: string }
export type Actor = 'client' | 'admin' | 'worker' | 'system'

export type RequestEvent = {
  event: string
  from?: string | null
  to?: string | null
  actor: Actor
  adminId?: string | null
  amount?: number | null
  detail?: string | null
}

function short(value: string | null | undefined, limit = 500): string | null {
  const text = value?.replace(/\s+/g, ' ').trim()
  return text ? text.slice(0, limit) : null
}

export async function recordRequestEvent(db: Inserter, request: RequestRef, event: RequestEvent): Promise<void> {
  try {
    await db.insert(requestEvents).values({ requestId: request.id, requestCode: request.code ?? null,
      contactJid: request.contactJid, kind: request.kind, event: event.event, fromStatus: event.from ?? null,
      toStatus: event.to ?? null, actor: event.actor, adminId: event.adminId ?? null,
      amount: event.amount ?? null, detail: short(event.detail), createdAt: new Date() })
  } catch (error) {
    console.warn('audit.request_event_failed', { event: event.event, message: String((error as Error)?.message ?? error).slice(0, 200) })
  }
}

export async function recordAdminAudit(db: Inserter, entry: { adminId: string | null; event: string; requestId?: string | null;
  detail?: string | null }): Promise<void> {
  try {
    await db.insert(auditEvents).values({ adminId: entry.adminId, event: entry.event, requestId: entry.requestId ?? null,
      detail: short(entry.detail) })
  } catch (error) {
    console.warn('audit.admin_event_failed', { event: entry.event, message: String((error as Error)?.message ?? error).slice(0, 200) })
  }
}

export type AgentLog = {
  contactJid?: string | null
  incomingMessageId?: number | null
  classifier: string
  promptVersion: string
  model: string
  stage?: string | null
  action?: string | null
  outcome: 'applied' | 'reply' | 'fallback' | 'error'
  reason?: string | null
  latencyMs?: number | null
}

export async function recordAgentLog(db: Inserter, entry: AgentLog): Promise<void> {
  try {
    await db.insert(agentLogs).values({ contactJid: entry.contactJid ?? null, incomingMessageId: entry.incomingMessageId ?? null,
      classifier: entry.classifier, promptVersion: entry.promptVersion, model: (entry.model || '-').slice(0, 60),
      stage: entry.stage ?? null, action: entry.action ?? null, outcome: entry.outcome,
      reason: short(entry.reason, 120), latencyMs: entry.latencyMs ?? null, createdAt: new Date() })
  } catch (error) {
    console.warn('audit.agent_log_failed', { message: String((error as Error)?.message ?? error).slice(0, 200) })
  }
}
