import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildThread, openRequestFor, phoneOf, statusLabel } from '../web/src/thread.js'

test('a conversation interleaves customer and bot messages in time order', () => {
  const thread = buildThread(
    [{ id: 2, text: 'Hola', mediaMime: null, status: 'done', createdAt: '2026-12-08T10:00:00Z' },
      { id: 5, text: null, mediaMime: 'image/jpeg', status: 'done', createdAt: '2026-12-08T10:05:00Z' }],
    [{ id: 9, body: '¡Hola de nuevo!', status: 'sent', mediaMime: null, createdAt: '2026-12-08T10:00:00Z', sentAt: null },
      { id: 11, body: 'Recibí tu comprobante.', status: 'failed', mediaMime: null, createdAt: '2026-12-08T10:05:03Z', sentAt: null }])
  assert.deepEqual(thread.map(item => item.key), ['in-2', 'out-9', 'in-5', 'out-11'])
  assert.equal(thread[2].mediaMime, 'image/jpeg')
  assert.equal(thread[3].outgoingId, 11)
})

test('contact helpers show the number, the open request and readable statuses', () => {
  assert.equal(phoneOf('56912345678@s.whatsapp.net'), '56912345678')
  const requests = [
    { code: 'R1', kind: 'recharge', status: 'completed', contactJid: 'a', requestedAmount: 1, approvedAmount: 1 },
    { code: 'R2', kind: 'withdrawal', status: 'awaiting_payout', contactJid: 'a', requestedAmount: 1, approvedAmount: 1 },
  ]
  assert.equal(openRequestFor(requests, 'a')?.code, 'R2')
  assert.equal(openRequestFor(requests, 'b'), undefined)
  assert.equal(statusLabel('awaiting_approval'), 'Por aprobar')
})
