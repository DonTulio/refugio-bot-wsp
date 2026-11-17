import assert from 'node:assert/strict'
import { test } from 'node:test'
import Fastify from 'fastify'

test('only the configured reverse proxy can supply the client IP', async () => {
  const app = Fastify({ trustProxy: '172.18.0.1' })
  app.get('/ip', request => ({ ip: request.ip }))
  try {
    const trusted = await app.inject({ method: 'GET', url: '/ip', remoteAddress: '172.18.0.1',
      headers: { 'x-forwarded-for': '198.51.100.10' } })
    assert.equal(trusted.json().ip, '198.51.100.10')

    const untrusted = await app.inject({ method: 'GET', url: '/ip', remoteAddress: '172.18.0.5',
      headers: { 'x-forwarded-for': '198.51.100.10' } })
    assert.equal(untrusted.json().ip, '172.18.0.5')
  } finally {
    await app.close()
  }
})
