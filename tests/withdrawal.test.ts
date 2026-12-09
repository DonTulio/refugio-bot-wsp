import assert from 'node:assert/strict'
import { test } from 'node:test'
import { allowedWithdrawalAmount, clientWithdrawalDecision, manualDebitDecision, payoutAdminDecision, validWithdrawalDestination, withdrawalMinimum } from '../src/flow/withdrawal.js'

test('the first withdrawal starts at 10,000 and later ones accept any amount within the WebGun field', () => {
  assert.equal(withdrawalMinimum(false), 10_000)
  assert.equal(withdrawalMinimum(true), 1)
  assert.equal(allowedWithdrawalAmount(9_999), false)
  assert.equal(allowedWithdrawalAmount(10_000), true)
  assert.equal(allowedWithdrawalAmount(500, withdrawalMinimum(true)), true)
  assert.equal(allowedWithdrawalAmount(0, withdrawalMinimum(true)), false)
  assert.equal(allowedWithdrawalAmount(100_000_000, withdrawalMinimum(true)), false)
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

test('only debited or simulated withdrawals unlock amounts below the first minimum', async () => {
  const { hasDebitedWithdrawal } = await import('../src/flow/withdrawal-history.js')
  const dbWith = (rows: Array<Record<string, unknown>>) => ({ select: () => ({ from: () => ({ where: () => ({
    limit: async () => rows }) }) }) }) as any
  assert.equal(await hasDebitedWithdrawal(dbWith([]), 'x'), false)
  assert.equal(await hasDebitedWithdrawal(dbWith([{ kind: 'withdrawal', status: 'completed' }]), 'x'), true)
  assert.equal(await hasDebitedWithdrawal(dbWith([{ kind: 'withdrawal', status: 'simulated' }]), 'x'), true)
  assert.equal(await hasDebitedWithdrawal(dbWith([{ kind: 'withdrawal', status: 'cancelled' }]), 'x'), false)
  assert.equal(await hasDebitedWithdrawal(dbWith([{ kind: 'recharge', status: 'completed' }]), 'x'), false)
})
