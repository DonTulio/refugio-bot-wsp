// Utilidades puras de la vista de conversaciones (probadas en tests/thread.test.ts).

export type IncomingRow = { id: number; text: string | null; mediaMime: string | null; status: string; createdAt: string }
export type OutgoingRow = { id: number; body: string; status: string; mediaMime: string | null; createdAt: string; sentAt: string | null }
export type ThreadItem = { key: string; direction: 'in' | 'out'; text: string; mediaMime: string | null;
  status: string; at: Date; outgoingId?: number }
export type RequestSummary = { code: string; kind: string; status: string; contactJid?: string;
  requestedAmount: number | null; approvedAmount: number | null }

const STATUS_LABELS: Record<string, string> = {
  collecting: 'Recopilando datos', awaiting_client_confirmation: 'Espera confirmación del cliente',
  awaiting_approval: 'Por aprobar', approved: 'Aprobada', processing: 'En proceso', awaiting_payout: 'Por transferir',
  completed: 'Completada', rejected: 'Rechazada', cancelled: 'Cancelada', insufficient_funds: 'Saldo insuficiente',
  simulated: 'Simulada', needs_review: 'En revisión',
}
const KIND_LABELS: Record<string, string> = { registration: 'Registro', recharge: 'Recarga', withdrawal: 'Retiro' }
const OPEN_STATUSES = ['collecting', 'awaiting_client_confirmation', 'awaiting_approval', 'approved', 'processing',
  'awaiting_payout', 'needs_review']

export function statusLabel(status: string): string { return STATUS_LABELS[status] ?? status }
export function kindLabel(kind: string): string { return KIND_LABELS[kind] ?? kind }
export function phoneOf(jid: string): string { return jid.replace(/@.*$/, '') }
export function isOpen(status: string): boolean { return OPEN_STATUSES.includes(status) }

// Une recibidos y enviados en orden cronológico; ante el mismo instante, primero lo que escribió el cliente.
export function buildThread(incoming: IncomingRow[], outgoing: OutgoingRow[]): ThreadItem[] {
  const items: ThreadItem[] = [
    ...incoming.map(row => ({ key: `in-${row.id}`, direction: 'in' as const, text: row.text?.trim() ?? '',
      mediaMime: row.mediaMime, status: row.status, at: new Date(row.createdAt) })),
    ...outgoing.map(row => ({ key: `out-${row.id}`, direction: 'out' as const, text: row.body,
      mediaMime: row.mediaMime, status: row.status, at: new Date(row.createdAt), outgoingId: row.id })),
  ]
  return items.sort((a, b) => a.at.getTime() - b.at.getTime() ||
    (a.direction === b.direction ? 0 : a.direction === 'in' ? -1 : 1) ||
    Number(a.key.split('-')[1]) - Number(b.key.split('-')[1]))
}

// Solicitud abierta más reciente de un número, para mostrarla en la lista de contactos.
export function openRequestFor(requests: RequestSummary[], jid: string): RequestSummary | undefined {
  return requests.find(request => request.contactJid === jid && isOpen(request.status))
}

export function sameDay(a: Date, b: Date): boolean { return a.toDateString() === b.toDateString() }
