import assert from 'node:assert/strict'
import { test } from 'node:test'
import { IntentAgent, amountsIn } from '../src/agent/intent.js'
import type { AppConfig } from '../src/config.js'

const agent = new IntentAgent({ openaiApiKey: undefined, openaiModel: 'gpt-6-luna' } as AppConfig)

test('approval requires an affirmative decision, not a similar prefix', async () => {
  assert.equal((await agent.adminIntent('sí')).decision, 'approve')
  assert.equal((await agent.adminIntent('Ok')).decision, 'approve')
  assert.equal((await agent.adminIntent('sigue pendiente')).decision, 'unclear')
  assert.equal((await agent.adminIntent('no')).decision, 'reject')
})

test('short explicit decisions do not depend on the language model', async () => {
  const withApiKey = new IntentAgent({ openaiApiKey: 'test-key', openaiModel: 'gpt-6-luna' } as AppConfig)
  assert.equal((await withApiKey.adminIntent('Ok')).decision, 'approve')
  assert.equal((await withApiKey.adminIntent('rechazo')).decision, 'reject')
  assert.deepEqual(await withApiKey.adminIntent('Si, con 10000'), { decision: 'approve', amount: 10000, reason: '' })
  assert.deepEqual(await withApiKey.adminIntent('Sí, con 10.000'), { decision: 'approve', amount: 10000, reason: '' })
  assert.equal((await withApiKey.adminIntent('Sí, con 0')).decision, 'unclear')
})

test('explicit administrator amount can override the proposed amount', async () => {
  const intent = await agent.adminIntent('crea el usuario, pero el monto es de 15.000')
  assert.equal(intent.decision, 'approve')
  assert.equal(intent.amount, 15000)
})

test('customer intent extracts only explicit amounts', async () => {
  assert.deepEqual(await agent.clientIntent('transferí $20.000'), { kind: 'recharge', amount: 20000 })
  assert.deepEqual(await agent.clientIntent('quiero registrarme'), { kind: 'registration', amount: null })
  assert.deepEqual(await agent.clientIntent('quiero cargar 14 mil'), { kind: 'recharge', amount: 14000 })
  assert.deepEqual(await agent.clientIntent('Quiero recargar 14 mio'), { kind: 'recharge', amount: 14000 })
  assert.deepEqual(await agent.clientIntent('quiero retirar 12 mil'), { kind: 'withdrawal', amount: 12000 })
  assert.deepEqual(amountsIn('cargué 14 lucas'), [14000])
  assert.deepEqual(amountsIn('recargué 14k'), [14000])
  assert.deepEqual(amountsIn('recargué 14.000'), [14000])
  assert.deepEqual(amountsIn('recargué 14.5 mil'), [])
})

test('clear intent to play starts registration without relying on the model', async () => {
  const withApiKey = new IntentAgent({ openaiApiKey: 'test-key', openaiModel: 'gpt-6-luna' } as AppConfig)
  assert.equal((await withApiKey.clientIntent('hola quiero jugar')).kind, 'registration')
  assert.equal((await withApiKey.clientIntent('me gustaría empezar a jugar')).kind, 'registration')
  assert.equal((await agent.clientIntent('quiero recargar para jugar')).kind, 'recharge')
  assert.equal((await agent.clientIntent('ya no quiero jugar')).kind, 'other')
  assert.deepEqual(await withApiKey.clientIntent('quiero cargar 14 mil'), { kind: 'recharge', amount: 14000 })
})
