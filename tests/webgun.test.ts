import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseBalanceLegend, parseRechargeResult, parseRegistrationResult, parseWithdrawalConfirmation, parseWithdrawalResult } from '../src/webgun/browser.js'

const values = { 'Nombre de usuario': '123456', 'Contraseña': '987654', Monto: '5.000 CLP' }
const origin = 'https://refugionline.com'

test('registration modal is accepted only when account, amount and access link match', () => {
  assert.deepEqual(parseRegistrationResult(values, 'https://refugionline.com/auth/example', 5000, origin),
    { user: '123456', password: '987654', amount: 5000, accessUrl: 'https://refugionline.com/auth/example' })
  assert.throws(() => parseRegistrationResult(values, 'https://refugionline.com/auth/example', 10000, origin))
  assert.throws(() => parseRegistrationResult(values, 'https://other.example/auth/example', 5000, origin))
})

test('recharge result requires the linked account and exact approved amount', () => {
  const modal = { 'Nombre de usuario': '127900', Monto: '10.000 CLP' }
  assert.deepEqual(parseRechargeResult(modal, '127900', 10000, 5000),
    { user: '127900', amount: 10000, previousBalance: 5000 })
  assert.throws(() => parseRechargeResult(modal, '127901', 10000, 5000))
  assert.throws(() => parseRechargeResult(modal, '127900', 5000, 5000))
  assert.equal(parseBalanceLegend('Recargar Usuario (Balance: 5000.00 CLP)'), 5000)
  assert.throws(() => parseBalanceLegend('Recargar Usuario'))
})

test('withdrawal confirmation and result require the exact account and amount', () => {
  parseWithdrawalConfirmation('Confirmar retiro de 12.000 CLP?', 12000)
  assert.throws(() => parseWithdrawalConfirmation('Confirmar retiro de 15.000 CLP?', 12000))
  assert.deepEqual(parseWithdrawalResult({ 'Nombre de usuario': '127900', Monto: '12.000 CLP' }, '127900', 12000, 20000),
    { user: '127900', amount: 12000, previousBalance: 20000 })
  assert.throws(() => parseWithdrawalResult({ 'Nombre de usuario': '127901', Monto: '12.000 CLP' }, '127900', 12000, 20000))
})
