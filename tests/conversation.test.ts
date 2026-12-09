import assert from 'node:assert/strict'
import { test } from 'node:test'
import { acceptsInvitation, batchReady, combineMessages, greetingOnly, MAX_BATCH_MESSAGES } from '../src/flow/conversation.js'
import type { Incoming } from '../src/flow/conversation.js'
import { unsafeClientOperation } from '../src/agent/intent.js'

function message(id: number, text: string, when: number, mediaData: string | null = null, mediaMime: string | null = null): Incoming {
  return { id, instance: 'test', messageId: `m${id}`, senderJid: '56912345678@s.whatsapp.net', text,
    quotedMessageId: null, mediaData, mediaMime, status: 'pending', leaseUntil: null, attempts: 0,
    createdAt: new Date(when) }
}

test('messages wait for a pause but never longer than the maximum window', () => {
  const start = Date.now()
  const first = message(1, 'quiero recargar', start)
  const second = message(2, '14 mil', start + 4000)
  assert.equal(batchReady([first, second], new Date(start + 9000)), false)
  assert.equal(batchReady([first, second], new Date(start + 10_000)), true)
  assert.equal(batchReady([first, message(2, 'sigo escribiendo', start + 19_000)], new Date(start + 20_000)), true)
  assert.equal(batchReady(Array.from({ length: MAX_BATCH_MESSAGES }, (_, i) => message(i, 'parte', start + i * 100)), new Date(start + 800)), true)
})

test('amount text and proof sent separately become one intervention', () => {
  const batch = combineMessages([
    message(1, 'quiero recargar', 1_000),
    message(2, '14 mil', 2_000),
    message(3, '', 3_000, 'encoded-proof', 'image/jpeg'),
  ])
  assert.equal(batch.text, 'quiero recargar\n14 mil')
  assert.equal(batch.mediaData, 'encoded-proof')
  assert.equal(batch.id, 1)
})

test('a later future qualifier remains attached to the grouped withdrawal request', () => {
  const batch = combineMessages([
    message(1, 'Quiero retirar 12 mil', 1_000),
    message(2, 'mañana', 2_000),
  ])
  assert.equal(batch.text, 'Quiero retirar 12 mil\nmañana')
  assert.equal(unsafeClientOperation(batch.text), 'future')
})

test('only a bare greeting invites registration; an explicit wish to play proceeds', () => {
  assert.equal(greetingOnly('¡Hola!'), true)
  assert.equal(greetingOnly('hola quiero jugar'), false)
  assert.equal(acceptsInvitation('Sí'), true)
  assert.equal(acceptsInvitation('sí, quiero retirar'), false)
})

test('access requests are recognized and the greeting resend waits a few hours', async () => {
  const { accessLinkDue, asksForAccess, ACCESS_RESEND_MS } = await import('../src/flow/conversation.js')
  for (const text of ['pásame el link', '¿Cómo entro?', 'no puedo ingresar', 'mándame el enlace', 'necesito el acceso']) {
    assert.equal(asksForAccess(text), true, text)
  }
  for (const text of ['hola', 'quiero recargar', 'quiero retirar 10.000']) assert.equal(asksForAccess(text), false, text)
  const now = new Date()
  assert.equal(accessLinkDue(null, now), true)
  assert.equal(accessLinkDue(new Date(now.getTime() - 60_000), now), false)
  assert.equal(accessLinkDue(new Date(now.getTime() - ACCESS_RESEND_MS), now), true)
})

test('a name or nickname is taken as written, without validation beyond basic cleanup', async () => {
  const { customerNameFrom } = await import('../src/flow/conversation.js')
  assert.equal(customerNameFrom('Me llamo Juan Pérez.'), 'Juan Pérez')
  assert.equal(customerNameFrom('soy el Pato'), 'el Pato')
  assert.equal(customerNameFrom('Cata 🌸'), 'Cata 🌸')
  assert.equal(customerNameFrom('   '), null)
  assert.equal(customerNameFrom('mira https://example.com'), null)
  assert.equal(customerNameFrom('x'.repeat(61)), null)
})
