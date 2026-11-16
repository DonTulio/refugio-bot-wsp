import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AppConfig } from '../src/config.js'
import type { Database } from '../src/db/client.js'
import { incomingMessages } from '../src/db/schema.js'
import { FlowService } from '../src/flow/service.js'

test('a message burst stops before writing more records to MySQL', async () => {
  let incomingWrites = 0
  const db = { insert(table: unknown) {
    if (table === incomingMessages) return { values: async () => { incomingWrites += 1 } }
    return { values: () => ({ onDuplicateKeyUpdate: async () => {} }) }
  } } as unknown as Database
  const flow = new FlowService({ openaiApiKey: undefined } as AppConfig, db)
  const base = { instance: 'test', senderJid: '56912345678@s.whatsapp.net', text: 'hola' }
  for (let index = 0; index < 30; index++) {
    assert.equal(await flow.accept({ ...base, messageId: `m${index}` }), true)
  }
  assert.equal(await flow.accept({ ...base, messageId: 'm30' }), false)
  assert.equal(incomingWrites, 30)
})
