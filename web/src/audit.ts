// Etiquetas en español para la vista de auditoría (funciones puras, probadas en tests/audit-labels.test.ts).
import { kindLabel, phoneOf, statusLabel } from './thread'

export type RequestEventRow = { id: number; requestId: string; requestCode: string | null; contactJid: string; kind: string;
  event: string; fromStatus: string | null; toStatus: string | null; actor: string; admin: string | null; amount: number | null;
  detail: string | null; createdAt: string }
export type AgentLogRow = { id: number; contactJid: string | null; incomingMessageId: number | null; classifier: string;
  promptVersion: string; model: string; stage: string | null; action: string | null; outcome: string; reason: string | null;
  latencyMs: number | null; createdAt: string }
export type AdminAuditRow = { id: number; admin: string | null; event: string; requestId: string | null; detail: string | null; createdAt: string }

const EVENTS: Record<string, string> = {
  created: 'Creada', status_changed: 'Cambio de estado', amount_changed: 'Monto cambiado', proof_received: 'Comprobante recibido',
  proof_added: 'Comprobante adicional', admin_assigned: 'Asignada a administrador', reminder_sent: 'Recordatorio al administrador',
  destination_corrected: 'Cuenta de destino corregida',
}
const ACTORS: Record<string, string> = { client: 'Cliente', admin: 'Administrador', worker: 'Plataforma', system: 'Sistema' }
const ACTIONS: Record<string, string> = {
  greeting: 'Saludo', start_registration: 'Crear cuenta', start_recharge: 'Recargar', start_withdrawal: 'Retirar',
  check_balance: 'Consultar saldo', access_link: 'Enlace de acceso', provide_name: 'Entrega nombre', provide_amount: 'Entrega monto',
  provide_bank_details: 'Entrega cuenta de destino', confirm: 'Confirma', cancel: 'Cancela', question: 'Pregunta', other: 'Otro',
}
const OUTCOMES: Record<string, string> = { applied: 'Aplicada', reply: 'Respondió el modelo', fallback: 'Usó las reglas', error: 'Error del modelo' }
const STAGES: Record<string, string> = {
  none: 'Sin solicitud', registration_name: 'Registro: espera nombre', registration_review: 'Registro en revisión',
  recharge_collecting: 'Recarga: espera comprobante', recharge_review: 'Recarga en revisión',
  withdrawal_destination: 'Retiro: espera cuenta', withdrawal_confirmation: 'Retiro: espera confirmación',
  withdrawal_in_progress: 'Retiro en proceso', pending_other: 'Solicitud en proceso',
}
const ADMIN_EVENTS: Record<string, string> = {
  'admin.login': 'Inicio de sesión', 'admin.login_failed': 'Inicio de sesión fallido', 'admin.logout': 'Cierre de sesión',
  'admin.whatsapp.updated': 'Cambió su WhatsApp', 'settings.recharge.updated': 'Cambió los datos de transferencia',
  'message.retry': 'Reintentó un mensaje', 'request.approved': 'Aprobó una solicitud', 'request.panel_recharge': 'Recargó desde el panel', 'request.rejected': 'Rechazó una solicitud',
  'withdrawal.payout_confirmed': 'Informó transferencia', 'withdrawal.payout_problem': 'Informó problema al transferir',
  'withdrawal.debit_manually_confirmed': 'Confirmó descuento manual', 'withdrawal.no_debit_manually_confirmed': 'Confirmó que no hubo descuento',
  'simulator.message': 'Usó el simulador', 'cashier.refresh_requested': 'Pidió actualizar el saldo de la caja',
  'user.created': 'Creó un usuario', 'user.updated': 'Modificó un usuario', 'user.password_reset': 'Restableció una contraseña',
  'admin.profile.updated': 'Cambió su nombre visible', 'admin.password_changed': 'Cambió su contraseña',
  'admin.password_change_failed': 'Falló al cambiar su contraseña',
}

export const eventLabel = (event: string) => EVENTS[event] ?? event
export const actorLabel = (actor: string) => ACTORS[actor] ?? actor
export const actionLabel = (action: string | null) => action ? ACTIONS[action] ?? action : '—'
export const outcomeLabel = (outcome: string) => OUTCOMES[outcome] ?? outcome
export const stageLabel = (stage: string | null) => stage ? STAGES[stage] ?? stage : '—'
export const adminEventLabel = (event: string) => ADMIN_EVENTS[event] ?? event

// «Registro · En revisión → Aprobada» o «Recarga · Monto cambiado».
export function eventSummary(row: RequestEventRow): string {
  const change = row.fromStatus || row.toStatus
    ? `${row.fromStatus ? `${statusLabel(row.fromStatus)} → ` : ''}${row.toStatus ? statusLabel(row.toStatus) : ''}` : eventLabel(row.event)
  return `${kindLabel(row.kind)} · ${row.event === 'status_changed' || row.event === 'created' ? change : eventLabel(row.event)}`
}

export function who(row: RequestEventRow): string {
  return row.actor === 'admin' && row.admin ? `Administrador (${row.admin})` : row.actor === 'client' ? `Cliente ${phoneOf(row.contactJid)}` : actorLabel(row.actor)
}

export function when(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('es-CL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
}
