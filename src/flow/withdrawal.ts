// El primer retiro de un cliente parte en 10.000; desde el segundo basta cualquier monto que el saldo permita.
export const FIRST_WITHDRAWAL_MINIMUM = 10_000
export const MAX_WITHDRAWAL = 99_999_999
// Estados de un retiro cuyo descuento ya ocurrió (o se simuló en modo demo).
export const DEBITED_WITHDRAWAL_STATUSES = ['awaiting_payout', 'completed', 'simulated'] as const

export function withdrawalMinimum(hasDebitedWithdrawal: boolean): number {
  return hasDebitedWithdrawal ? 1 : FIRST_WITHDRAWAL_MINIMUM
}

export function allowedWithdrawalAmount(value: number | null, minimum = FIRST_WITHDRAWAL_MINIMUM): value is number {
  return value !== null && Number.isSafeInteger(value) && value >= Math.max(1, minimum) && value <= MAX_WITHDRAWAL
}

export function validWithdrawalDestination(text: string): boolean {
  const value = text.trim().toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  if (value.length < 16 || value.length > 1000) return false
  if (/\b(?:no quiero|cancela|cancelar|quizas|tal vez|manana|recargar|cargar|retirar|cobrar)\b/.test(value)) return false
  return /\b(?:banco\w*|bci|santander|estado|chile|itau|scotiabank|falabella|ripley|security|consorcio|mach|tenpo|mercado pago)\b/.test(value) &&
    /\b(?:cuenta|cta|cuentarut)\b/.test(value) &&
    /\b(?:corriente|vista|ahorro|rut|digital|chequera|cuentarut)\b/.test(value) && /\b\d{5,20}\b/.test(value)
}

export function clientWithdrawalDecision(text: string, code: string): 'confirm' | 'cancel' | 'unclear' {
  const answer = text.replace(new RegExp(`\\b${code}\\b`, 'gi'), '').trim().toLocaleLowerCase('es')
  if (/^(?:cancelar|cancelo|no)[.!]*$/.test(answer)) return 'cancel'
  if (/^(?:s[ií]|confirmo|confirmado|ok)[.!]*$/.test(answer)) return 'confirm'
  return 'unclear'
}

export function payoutAdminDecision(text: string, hasMedia: boolean): 'confirmed' | 'problem' | 'unclear' {
  const normalized = text.trim().toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  if (/^(?:no\b|rechaz\w*|error\b|cuenta mala\b|datos incorrectos\b|problema\b)/.test(normalized)) return 'problem'
  if (/^(?:(?:ya\s+)?(?:transferid[oa]|transferi|pague|pagado|enviad[oa])|hecho|listo)[.!]*$/.test(normalized)
      || (hasMedia && !/\b(?:no|sin|pendiente|error|problema)\b/.test(normalized))) return 'confirmed'
  return 'unclear'
}

export function manualDebitDecision(text: string): 'debited' | 'not_debited' | 'unclear' {
  const answer = text.toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  if (/^(?:descuento confirmado|confirmo descuento)[.!]*$/.test(answer)) return 'debited'
  if (/^(?:sin descuento|no se desconto)[.!]*$/.test(answer)) return 'not_debited'
  return 'unclear'
}
