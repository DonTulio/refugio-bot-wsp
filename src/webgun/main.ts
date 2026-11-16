import { loadConfig } from '../config.js'
import { createDatabase } from '../db/client.js'
import { WebgunWorker } from './worker.js'

const config = loadConfig()
if (config.webgunRegistrationMode !== 'live' && config.webgunRechargeMode !== 'live' && config.webgunWithdrawalMode !== 'live') {
  throw new Error('Worker Webgun requiere al menos una operación real habilitada')
}
const url = process.env.WEBGUN_URL
const username = process.env.WEBGUN_USERNAME
const password = process.env.WEBGUN_PASSWORD
if (!url || !username || !password) throw new Error('Faltan las credenciales Webgun del worker')
if (new URL(url).protocol !== 'https:') throw new Error('WEBGUN_URL debe usar HTTPS')

const { db, pool } = createDatabase(config)
const worker = new WebgunWorker(config, db, { url, username, password })
let closing = false
let timer: NodeJS.Timeout | undefined
let active: Promise<void> | null = null

function run() {
  if (closing || active) return
  active = worker.tick().catch(() => { process.stderr.write('Error del worker Webgun\n') })
    .finally(() => { active = null })
}

async function shutdown() {
  if (closing) return
  closing = true
  if (timer) clearInterval(timer)
  if (active) await active
  await pool.end()
}
process.once('SIGTERM', () => { void shutdown() })
process.once('SIGINT', () => { void shutdown() })

try {
  await pool.query('SELECT 1')
  timer = setInterval(run, 2000)
  run()
  process.stdout.write('Worker Webgun iniciado.\n')
} catch (error) {
  await shutdown()
  throw error
}
