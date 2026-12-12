// Saldo de la caja (cabecera de micaja.cc). Reglas puras para decidir cuándo el worker lo vuelve a leer
// sin sobrecargarlo: cada lectura abre un navegador e inicia sesión.

export type CashierState = {
  balance: number | null
  readAt: Date | null
  // El saldo leído al iniciar sesión es anterior a la operación que vino después: queda «por confirmar».
  dirty: boolean
  requestedAt: Date | null
  panelSeenAt: Date | null
  attemptAt: Date | null
  error: string | null
}

/** Mínimo entre dos intentos del worker, sea cual sea el motivo. También es la espera del botón manual. */
export const CASHIER_COOLDOWN_MS = 60_000
/** Tras un error, las lecturas programadas esperan más. El botón manual sí puede reintentar. */
export const CASHIER_ERROR_BACKOFF_MS = 5 * 60_000
/** El panel cuenta como abierto si consultó el saldo en este lapso. */
export const PANEL_ACTIVE_MS = 2 * 60_000

const ms = (date: Date | null) => date?.getTime() ?? 0

/** «76 041.00» (espacios de miles, punto decimal, con o sin «CLP») → 76041. */
export function parseCashierBalance(text: string): number {
  const clean = text.replace(/CLP/i, '').replace(/[\s  ]/g, '')
  let normalized: string | null = null
  if (/^-?\d+(\.\d{1,2})?$/.test(clean)) normalized = clean
  else if (/^-?\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(clean)) normalized = clean.replace(/,/g, '')
  if (normalized === null) throw new Error('CASHIER_BALANCE_UNAVAILABLE')
  const value = Math.round(Number(normalized))
  if (!Number.isSafeInteger(value)) throw new Error('CASHIER_BALANCE_UNAVAILABLE')
  return value
}

/** Hay un pedido manual que el worker todavía no atendió. */
export function manualPending(state: CashierState): boolean {
  return !!state.requestedAt && ms(state.requestedAt) > ms(state.readAt) && ms(state.requestedAt) > ms(state.attemptAt)
}

export function manualRefreshAllowed(state: CashierState, now: Date): boolean {
  const t = now.getTime()
  return !manualPending(state) && t - ms(state.readAt) >= CASHIER_COOLDOWN_MS && t - ms(state.attemptAt) >= CASHIER_COOLDOWN_MS
}

/** Si el worker, estando libre, debe leer el saldo ahora y por qué. */
export function cashierRefreshDue(state: CashierState, now: Date, intervalMs: number): 'manual' | 'scheduled' | null {
  const t = now.getTime()
  if (t - ms(state.attemptAt) < CASHIER_COOLDOWN_MS) return null
  if (manualPending(state)) return 'manual'
  const panelActive = t - ms(state.panelSeenAt) < PANEL_ACTIVE_MS
  if (!panelActive) return null
  if (state.error && t - ms(state.attemptAt) < CASHIER_ERROR_BACKOFF_MS) return null
  if (!state.readAt || state.dirty || t - ms(state.readAt) >= intervalMs) return 'scheduled'
  return null
}
