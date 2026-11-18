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
