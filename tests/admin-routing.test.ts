import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AppConfig } from '../src/config.js'
import type { Database } from '../src/db/client.js'
import type { Incoming } from '../src/flow/conversation.js'
import { FlowService } from '../src/flow/service.js'

test('an unquoted yes from the administrator cannot approve the only pending request', async () => {
  const queued: Array<{ dedupeKey: string; body: string }> = []
  const db = {
    select: () => { throw new Error('An unquoted answer must not look up a pending request') },
    transaction: () => { throw new Error('An unquoted answer must not change a request') },
    insert: () => ({ values: async (row: { dedupeKey: string; body: string }) => { queued.push(row) } }),
  } as unknown as Database
  const config = { openaiApiKey: undefined, openaiModel: 'gpt-6-luna' } as AppConfig
  const flow = new FlowService(config, db)
  const message = { id: 25, senderJid: '56939273559@s.whatsapp.net', text: 'si',
    quotedMessageId: null, mediaData: null } as Incoming

  await (flow as unknown as { receiveAdmin(message: Incoming, adminId: string): Promise<void> })
    .receiveAdmin(message, 'assigned-admin')

  assert.equal(queued.length, 1)
  assert.equal(queued[0].dedupeKey, 'admin:unmatched:25')
  assert.match(queued[0].body, /Responde al mensaje de la solicitud o escribe su código/)
})

test('a future administrator approval tied to a request cannot approve it now', async () => {
  const queued: Array<{ dedupeKey: string; body: string }> = []
  const target = { id: 'request-1', code: 'R1234ABCD', assignedAdminId: 'assigned-admin',
    kind: 'recharge', status: 'awaiting_approval', requestedAmount: 12_000, hasProof: 1 }
  const db = {
    select: () => ({ from: () => {
      const chain = { where: () => chain, limit: async () => [target] }
      return chain
    } }),
    transaction: () => { throw new Error('Una aprobación futura no debe actualizar la solicitud') },
    insert: () => ({ values: async (row: { dedupeKey: string; body: string }) => { queued.push(row) } }),
  } as unknown as Database
  const flow = new FlowService({ openaiApiKey: undefined, openaiModel: 'gpt-6-luna' } as AppConfig, db)
  const message = { id: 26, senderJid: '56939273559@s.whatsapp.net', text: 'OK para mañana R1234ABCD',
    quotedMessageId: null, mediaData: null } as Incoming
  await (flow as unknown as { receiveAdmin(message: Incoming, adminId: string): Promise<void> })
    .receiveAdmin(message, 'assigned-admin')
  assert.equal(target.status, 'awaiting_approval')
  assert.equal(queued[0].dedupeKey, 'admin:clarify:26')
})
