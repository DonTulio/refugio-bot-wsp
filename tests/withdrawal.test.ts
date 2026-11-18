import assert from 'node:assert/strict'
import { test } from 'node:test'
import { allowedWithdrawalAmount, clientWithdrawalDecision, manualDebitDecision, payoutAdminDecision, validWithdrawalDestination } from '../src/flow/withdrawal.js'

test('withdrawal starts at 10,001 CLP and fits the WebGun amount field', () => {
  assert.equal(allowedWithdrawalAmount(10000), false)
  assert.equal(allowedWithdrawalAmount(10001), true)
  assert.equal(allowedWithdrawalAmount(99_999_999), true)
  assert.equal(allowedWithdrawalAmount(100_000_000), false)
})

test('customer must explicitly confirm or cancel the displayed withdrawal', () => {
  assert.equal(clientWithdrawalDecision('Sí R1234ABCD', 'R1234ABCD'), 'confirm')
  assert.equal(clientWithdrawalDecision('cancelar R1234ABCD', 'R1234ABCD'), 'cancel')
  assert.equal(clientWithdrawalDecision('sigue pendiente', 'R1234ABCD'), 'unclear')
  assert.equal(clientWithdrawalDecision('quiero retirar más', 'R1234ABCD'), 'unclear')
})

test('bank destination needs a bank, account type and number', () => {
  assert.equal(validWithdrawalDestination('Banco X, cuenta corriente 12345678'), true)
  assert.equal(validWithdrawalDestination('No quiero retirar 12.000'), false)
  assert.equal(validWithdrawalDestination('Quiero recargar mi cuenta'), false)
  assert.equal(validWithdrawalDestination('¿Qué banco debería usar?'), false)
  assert.equal(validWithdrawalDestination('Banco X, cuenta corriente'), false)
})

test('bank payout confirmation is distinct from a reported problem', () => {
  assert.equal(payoutAdminDecision('transferido', false), 'confirmed')
  assert.equal(payoutAdminDecision('', true), 'confirmed')
  assert.equal(payoutAdminDecision('comprobante', true), 'confirmed')
  assert.equal(payoutAdminDecision('error: cuenta incorrecta', true), 'problem')
  assert.equal(payoutAdminDecision('sí', false), 'unclear')
  assert.equal(payoutAdminDecision('hecho, pero no transferí', false), 'unclear')
  assert.equal(payoutAdminDecision('estoy revisando', false), 'unclear')
})

test('uncertain WebGun debit requires an explicit manual reconciliation answer', () => {
  assert.equal(manualDebitDecision('descuento confirmado'), 'debited')
  assert.equal(manualDebitDecision('sin descuento'), 'not_debited')
  assert.equal(manualDebitDecision('parece descontado'), 'unclear')
})
