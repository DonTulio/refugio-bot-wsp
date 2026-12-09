import assert from 'node:assert/strict'
import { test } from 'node:test'
import { latestRechargeAmount, soundsLikeAmountReply, soundsLikeRechargeCorrection, updatedRechargeDecisionAllowed } from '../src/flow/amount.js'

test('the latest clear recharge amount replaces an earlier message', () => {
  assert.equal(latestRechargeAmount('hola recarga 30.000\nhola quiero cargar 10.000'), 10_000)
  assert.equal(latestRechargeAmount('quiero cargar 14 mil\nperdón, son 15 mil'), 15_000)
  assert.equal(latestRechargeAmount('quiero cargar 14 mil\ncuenta 12345678'), 14_000)
  assert.equal(latestRechargeAmount('monto 14.000 o 15.000'), null)
  assert.equal(latestRechargeAmount('quiero cargar 14 mil o 15 mil'), null)
  assert.equal(latestRechargeAmount('Quiero cargar 10.000\n> Mensaje reenviado: 90.000'), 10_000)
  assert.equal(latestRechargeAmount('Quiero cargar 10.000\nEjemplo: 90.000'), 10_000)
  assert.equal(soundsLikeRechargeCorrection('quiero cargar 10.000'), true)
  assert.equal(soundsLikeAmountReply('monto 12.000'), true)
  assert.equal(soundsLikeAmountReply('cta rut 12345678'), false)
})

test('an old administrator notice cannot approve a corrected recharge with a bare yes', () => {
  const update = { status: 'sent', remoteMessageId: 'new-notice' }
  assert.equal(updatedRechargeDecisionAllowed(update, 'old-notice', 'approve', null), false)
  assert.equal(updatedRechargeDecisionAllowed(update, 'new-notice', 'approve', null), true)
  // El monto escrito por el admin prevalece aunque el cliente lo haya cambiado después del aviso.
  assert.equal(updatedRechargeDecisionAllowed(update, null, 'approve', 15_000), true)
  assert.equal(updatedRechargeDecisionAllowed(update, 'old-notice', 'reject', null), false)
  assert.equal(updatedRechargeDecisionAllowed({ status: 'pending', remoteMessageId: null }, null, 'approve', null), false)
})
