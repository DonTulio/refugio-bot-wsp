import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseOperationAllowlist, operationAllowed } from '../src/webgun/scope.js'

test('a restricted registration only allows the selected WhatsApp', () => {
  const allowlist = parseOperationAllowlist('56939273559', 'WEBGUN_REGISTRATION_ALLOWLIST')
  assert.deepEqual(allowlist, ['56939273559@s.whatsapp.net'])
  assert.equal(operationAllowed('live', allowlist, '56939273559@s.whatsapp.net'), true)
  assert.equal(operationAllowed('live', allowlist, '56966120184@s.whatsapp.net'), false)
  assert.equal(operationAllowed('off', allowlist, '56939273559@s.whatsapp.net'), false)
  assert.throws(() => parseOperationAllowlist('not-a-number', 'WEBGUN_REGISTRATION_ALLOWLIST'))
})
