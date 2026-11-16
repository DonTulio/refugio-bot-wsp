import assert from 'node:assert/strict'
import { test } from 'node:test'
import { seal, unseal } from '../src/security/sealed.js'

test('access details are encrypted and authenticated before entering the outbox', () => {
  const secret = 'a'.repeat(64)
  const encrypted = seal('Usuario 123456, contraseña 654321', secret)
  assert.equal(encrypted.includes('654321'), false)
  assert.equal(unseal(encrypted, secret), 'Usuario 123456, contraseña 654321')
  assert.throws(() => unseal(encrypted, 'b'.repeat(64)))
})
