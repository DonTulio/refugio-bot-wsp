import { IntentAgent } from '../../src/agent/intent.js'
import type { AppConfig } from '../../src/config.js'
import { adminCases, clientCases, helpCases, understandCases } from './cases.js'
import { planFor } from '../../src/agent/understand.js'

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
if (process.env.OPENAI_API_KEY) {
  let hits = 0
  for (const item of understandCases) {
    const context = { stage: item.stage, linked: item.linked, customerName: null, history: [] }
    const result = await agent.understandClient(item.text, context)
    const plan = result ? planFor(result, item.text, context) : { kind: 'original' as const }
    const label = plan.kind === 'reply' ? 'respuesta' : plan.kind === 'original' ? 'original'
      : plan.text === 'quiero jugar' ? 'registro' : plan.text === 'hola' ? 'saludo' : plan.text === 'enlace de acceso' ? 'acceso'
        : plan.text === 'sí' ? 'sí' : plan.text.startsWith('cancelar') ? 'cancelar'
          : plan.text.startsWith('quiero recargar') ? plan.text.replace('quiero recargar', 'recarga').replace(' ', ':')
            : plan.text.startsWith('quiero retirar') ? (result?.action === 'check_balance' ? 'saldo' : plan.text.replace('quiero retirar', 'retiro').replace(' ', ':'))
              : item.stage === 'registration_name' ? `nombre:${plan.text}` : `monto:${plan.text}`
    const ok = item.expected.includes(label)
    if (ok) hits++
    else console.log(`client_understand FAIL ${JSON.stringify(item.text)} [${item.stage}] expected=${item.expected.join('|')} actual=${label} ${plan.kind === 'reply' ? JSON.stringify(plan.text) : ''}`)
  }
  total += understandCases.length; correct += hits
  console.log(`client_understand: ${hits}/${understandCases.length} (${(100*hits/understandCases.length).toFixed(1)}%)`)
} else console.log('client_understand: omitido (requiere OPENAI_API_KEY)')
console.log(`TOTAL: ${correct}/${total} (${(100*correct/total).toFixed(1)}%)${process.env.OPENAI_API_KEY ? ' con API configurada' : ' sin API (reglas locales)'}`)
if (correct !== total) process.exitCode = 1
