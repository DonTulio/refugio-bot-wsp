import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseRegistrationAllowlist, registrationAllowed } from '../src/webgun/scope.js'

test('a restricted registration only allows the selected WhatsApp', () => {
  const allowlist = parseRegistrationAllowlist('56939273559')
  assert.deepEqual(allowlist, ['56939273559@s.whatsapp.net'])
  assert.equal(registrationAllowed('live', allowlist, '56939273559@s.whatsapp.net'), true)
  assert.equal(registrationAllowed('live', allowlist, '56966120184@s.whatsapp.net'), false)
  assert.equal(registrationAllowed('off', allowlist, '56939273559@s.whatsapp.net'), false)
  assert.throws(() => parseRegistrationAllowlist('not-a-number'))
})
