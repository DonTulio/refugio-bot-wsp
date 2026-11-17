import { IntentAgent } from '../../src/agent/intent.js'
import type { AppConfig } from '../../src/config.js'
import { adminCases, clientCases, helpCases } from './cases.js'

const agent = new IntentAgent({ openaiApiKey: process.env.OPENAI_API_KEY, openaiModel: process.env.OPENAI_MODEL ?? 'gpt-6-luna' } as AppConfig)
let total = 0, correct = 0
async function check(group: string, cases: { text: string; expected: unknown }[], classify: (text: string) => Promise<unknown>) {
  let hits = 0
  for (const { text, expected } of cases) {
    const actual = await classify(text)
    const ok = JSON.stringify(actual) === JSON.stringify(expected)
    if (ok) hits++
    else console.log(`${group} FAIL ${JSON.stringify(text)} expected=${JSON.stringify(expected)} actual=${JSON.stringify(actual)}`)
  }
  total += cases.length; correct += hits
  console.log(`${group}: ${hits}/${cases.length} (${(100*hits/cases.length).toFixed(1)}%)`)
}
await check('client_intent', clientCases, text => agent.clientIntent(text))
await check('admin_decision', adminCases, text => agent.adminIntent(text))
await check('client_help', helpCases, async text => {
  const reply = await agent.helpMessage(text)
  if (reply.startsWith('¡Te ayudo a empezar')) return 'register'
  if (reply.startsWith('¡Claro! Dime cuánto')) return 'recharge'
  if (reply.startsWith('Te ayudo con el retiro')) return 'withdrawal'
  if (reply.startsWith('Puedes ver tu saldo')) return 'balance'
  if (reply.startsWith('Si ya tienes una solicitud')) return 'status'
  return 'other'
})
console.log(`TOTAL: ${correct}/${total} (${(100*correct/total).toFixed(1)}%)${process.env.OPENAI_API_KEY ? ' con API configurada' : ' sin API (reglas locales)'}`)
if (correct !== total) process.exitCode = 1
