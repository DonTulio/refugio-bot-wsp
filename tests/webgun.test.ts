import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseRegistrationResult } from '../src/webgun/browser.js'

const values = { 'Nombre de usuario': '123456', 'Contraseña': '987654', Monto: '5.000 CLP' }
const origin = 'https://refugionline.com'

test('registration modal is accepted only when account, amount and access link match', () => {
  assert.deepEqual(parseRegistrationResult(values, 'https://refugionline.com/auth/example', 5000, origin),
    { user: '123456', password: '987654', amount: 5000, accessUrl: 'https://refugionline.com/auth/example' })
  assert.throws(() => parseRegistrationResult(values, 'https://refugionline.com/auth/example', 10000, origin))
  assert.throws(() => parseRegistrationResult(values, 'https://other.example/auth/example', 5000, origin))
})
