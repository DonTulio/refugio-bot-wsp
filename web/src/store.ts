// Estado compartido del panel: sesión, datos que se refrescan cada 5 s y llamadas a la API.
import { reactive } from 'vue'
import type { RequestSummary } from './thread'

export type Role = 'admin' | 'operator'
export type Session = { username: string; displayName: string | null; role: Role; csrfToken: string }
export type AdminInfo = { username: string; displayName: string | null; role: Role; whatsappJid: string | null; whatsappMode: string
  webgunRegistrationMode: string; webgunRegistrationRestricted: boolean
  webgunRechargeMode: string; webgunRechargeRestricted: boolean
  webgunWithdrawalMode: string; webgunWithdrawalRestricted: boolean
  agentEnabled: boolean; model: string }
export type RequestRow = RequestSummary & { id: string; contactJid: string; hasProof: number; summary: string | null
  origin?: 'whatsapp' | 'panel'; createdAt?: string; updatedAt?: string }
export type ContactRow = { jid: string; name: string | null; customerName: string | null; webgunUser: string | null
  lastMessageAt: string; isAdmin: boolean }

export type Cashier = { balance: number | null; readAt: string | null; source: 'operation' | 'scheduled' | 'manual' | null
  dirty: boolean; error: string | null; attemptAt: string | null; pending: boolean; canRefresh: boolean
  workerExpected: boolean; intervalMinutes: number }

export const store = reactive({
  cashier: null as Cashier | null,
  ready: false,
  session: null as Session | null,
  admin: null as AdminInfo | null,
  requests: [] as RequestRow[],
  contacts: [] as ContactRow[],
  tick: 0,
  error: '',
  notice: '',
  busy: false,
})

let timer: ReturnType<typeof setInterval> | undefined

export async function refresh(): Promise<void> {
  if (!store.session) return
  try {
    const [me, requests, contacts, cashier] = await Promise.all([
      fetch('/api/admin/me'), fetch('/api/admin/requests'), fetch('/api/admin/contacts'), fetch('/api/admin/cashier')])
    if (me.status === 401) { clearSession(); return }
    if (!me.ok || !requests.ok || !contacts.ok) throw new Error('No se pudo actualizar el panel')
    store.admin = await me.json() as AdminInfo
    // El rol y el nombre pueden cambiar mientras la sesión está abierta.
    if (store.session) { store.session.role = store.admin.role; store.session.displayName = store.admin.displayName }
    store.requests = (await requests.json() as { requests: RequestRow[] }).requests
    store.contacts = (await contacts.json() as { contacts: ContactRow[] }).contacts
    if (cashier.ok) store.cashier = await cashier.json() as Cashier
    store.tick++
  } catch (cause) { store.error = message(cause) }
}

export async function start(): Promise<void> {
  try {
    const response = await fetch('/api/auth/session')
    if (response.ok) { store.session = await response.json() as Session; await refresh() }
  } catch { store.error = 'No se pudo conectar con el servidor.' }
  finally { store.ready = true }
  timer ??= setInterval(() => { if (document.visibilityState === 'visible') void refresh() }, 5000)
}

function clearSession() {
  store.session = null; store.admin = null; store.cashier = null; store.requests = []; store.contacts = []
}

export async function post<T = Record<string, unknown>>(path: string, body: object = {}): Promise<T> {
  const response = await fetch(path, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': store.session?.csrfToken ?? '' },
    body: JSON.stringify(body) })
  const result = await response.json().catch(() => ({})) as T & { error?: string }
  if (response.status === 401) clearSession()
  if (!response.ok) throw new Error(result.error ?? 'No se pudo completar la acción')
  return result
}

// Ejecuta una acción del panel mostrando su resultado o su error en el aviso superior.
export async function act(action: () => Promise<unknown>, success?: string): Promise<boolean> {
  store.busy = true; store.error = ''; store.notice = ''
  try {
    await action()
    if (success) store.notice = success
    await refresh()
    return true
  } catch (cause) { store.error = message(cause); return false }
  finally { store.busy = false }
}

export async function login(username: string, password: string): Promise<void> {
  const response = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }) })
  const result = await response.json() as Session & { error?: string }
  if (!response.ok) throw new Error(result.error ?? 'No se pudo iniciar sesión')
  store.session = result
  store.error = ''
  await refresh()
}

export async function logout(): Promise<void> {
  await act(async () => { await post('/api/auth/logout'); clearSession() })
}

export const isAdmin = () => store.session?.role === 'admin'
export const roleLabel = (role: Role | undefined) => role === 'operator' ? 'Operador' : 'Administrador'
export const displayName = () => store.session?.displayName || store.session?.username || ''

export function message(cause: unknown): string { return cause instanceof Error ? cause.message : 'Error de conexión' }
export function money(value: number | null | undefined): string {
  return value === null || value === undefined ? 'Por confirmar' : `$${value.toLocaleString('es-CL')}`
}

export function operationStatus(admin: AdminInfo | null): { label: string; live: boolean } {
  if (!admin) return { label: '', live: false }
  const modes = [admin.webgunRegistrationMode, admin.webgunRechargeMode, admin.webgunWithdrawalMode]
  const live = modes.filter(mode => mode === 'live').length
  if (live === 3) return { label: 'Operaciones reales', live: true }
  if (live > 0) return { label: 'Operaciones reales parciales', live: true }
  return { label: admin.whatsappMode === 'mock' ? 'Modo de prueba local' : 'Operaciones simuladas', live: false }
}
