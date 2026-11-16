export function allowedWithdrawalAmount(value: number | null): value is number {
  return value !== null && Number.isSafeInteger(value) && value >= 10_001 && value <= 99_999_999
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
