import 'dotenv/config'

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} es obligatorio`)
  return value
}

const base = required('EVOLUTION_BASE_URL').replace(/\/$/, '')
const apiKey = process.env.EVOLUTION_API_KEY ?? required('EVOLUTION_AUTH_KEY')
const instance = required('EVOLUTION_INSTANCE')
const webhookUrl = required('EVOLUTION_WEBHOOK_URL')
const secret = required('EVOLUTION_WEBHOOK_SECRET')
if (secret.length < 32 || secret.startsWith('replace-with-')) throw new Error('EVOLUTION_WEBHOOK_SECRET debe ser un secreto aleatorio de al menos 32 caracteres')
const url = new URL(webhookUrl)
if (!['http:', 'https:'].includes(url.protocol)) throw new Error('EVOLUTION_WEBHOOK_URL inválida')

const response = await fetch(`${base}/webhook/set/${encodeURIComponent(instance)}`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', apikey: apiKey },
  body: JSON.stringify({ webhook: { enabled: true, url: webhookUrl, events: ['MESSAGES_UPSERT'],
    byEvents: false, base64: true, headers: { 'x-webhook-secret': secret } } }),
  signal: AbortSignal.timeout(15_000),
})
if (!response.ok) throw new Error(`No se pudo configurar el webhook: HTTP ${response.status}`)
process.stdout.write(`Webhook de ${instance} configurado para MESSAGES_UPSERT.\n`)
