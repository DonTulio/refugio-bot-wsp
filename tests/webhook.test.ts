import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AppConfig } from '../src/config.js'
import { EvolutionClient, parseEvolutionWebhook } from '../src/whatsapp/evolution.js'

test('Evolution webhook accepts a client message and normalizes a plain number', () => {
  const result = parseEvolutionWebhook({ event: 'messages.upsert', instance: 'refugio', data: {
    key: { remoteJid: '56912345678', fromMe: false, id: 'msg-1' },
    message: { conversation: 'quiero registrarme' },
  } }, 'refugio')
  assert.equal(result?.senderJid, '56912345678@s.whatsapp.net')
  assert.equal(result?.messageId, 'msg-1')
})

test('outgoing echoes, other instances and group messages are ignored', () => {
  const data = { key: { remoteJid: '56912345678@s.whatsapp.net', fromMe: true, id: 'msg-2' }, message: { conversation: 'hola' } }
  assert.equal(parseEvolutionWebhook({ instance: 'refugio', data }, 'refugio'), null)
  assert.equal(parseEvolutionWebhook({ instance: 'otra', data: { ...data, key: { ...data.key, fromMe: false } } }, 'refugio'), null)
  assert.equal(parseEvolutionWebhook({ instance: 'refugio', data: { ...data, key: { ...data.key, fromMe: false, remoteJid: '12345@g.us' } } }, 'refugio'), null)
})

test('image payload removes data URL prefix before forwarding', () => {
  const result = parseEvolutionWebhook({ instance: 'refugio', data: {
    key: { remoteJid: '56912345678@s.whatsapp.net', fromMe: false, id: 'img-1' },
    message: { imageMessage: { mimetype: 'image/png', caption: 'quiero cargar 14 mil' } },
    base64: 'data:image/png;base64,dGVzdA==',
  } }, 'refugio')
  assert.equal(result?.mediaData, 'dGVzdA==')
  assert.equal(result?.mediaMime, 'image/png')
  assert.equal(result?.text, 'quiero cargar 14 mil')
})

test('quoted replies use the contextInfo field supplied by Evolution', () => {
  const result = parseEvolutionWebhook({ event: 'messages.upsert', instance: 'refugio', data: {
    key: { remoteJid: '56912345678@s.whatsapp.net', fromMe: false, id: 'reply-1' },
    message: { conversation: 'Ok', messageContextInfo: { threadId: 'thread' } },
    contextInfo: { stanzaId: 'admin-notice-1' },
  } }, 'refugio')
  assert.equal(result?.quotedMessageId, 'admin-notice-1')
})

test('outgoing text requests a short typing presence before sending', async () => {
  const original = globalThis.fetch
  let sent: { number: string; text: string; delay: number } | undefined
  globalThis.fetch = async (_url, options) => {
    sent = JSON.parse(String(options?.body)) as typeof sent
    return new Response(JSON.stringify({ key: { id: 'sent-1' } }), { status: 201 })
  }
  try {
    const client = new EvolutionClient({ evolutionBaseUrl: 'http://localhost:8080', evolutionApiKey: 'test',
      evolutionInstance: 'refugio' } as AppConfig)
    assert.equal(await client.sendText('56912345678@s.whatsapp.net', '¡Hola!'), 'sent-1')
    assert.equal(sent?.number, '56912345678')
    assert.equal(sent?.text, '¡Hola!')
    assert.ok((sent?.delay ?? 0) >= 900 && (sent?.delay ?? 0) <= 2200)
  } finally { globalThis.fetch = original }
})
