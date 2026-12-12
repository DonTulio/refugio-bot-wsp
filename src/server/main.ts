import { and, eq, isNotNull } from 'drizzle-orm'
import { loadConfig } from '../config.js'
import { createDatabase } from '../db/client.js'
import { admins } from '../db/schema.js'
import { createApp } from './app.js'

const config = loadConfig()
const { db, pool } = createDatabase(config)
const app = createApp(config, db, pool)
let closing = false

async function shutdown() {
  if (closing) return
  closing = true
  try {
    await app.close()
    await pool.end()
  } catch (error) {
    app.log.error(error, 'Error al cerrar la aplicación')
    process.exitCode = 1
  }
}

process.once('SIGTERM', () => { void shutdown() })
process.once('SIGINT', () => { void shutdown() })

try {
  await pool.query('SELECT 1')
  if ((config.webgunRegistrationMode === 'live' || config.webgunRechargeMode === 'live' || config.webgunWithdrawalMode === 'live') && config.whatsappMode !== 'evolution') {
    throw new Error('Las operaciones Webgun reales requieren WhatsApp conectado por Evolution')
  }
  if (config.whatsappMode === 'evolution') {
    const [admin] = await db.select({ id: admins.id }).from(admins).where(and(isNotNull(admins.whatsappJid), eq(admins.active, true))).limit(1)
    if (!admin) throw new Error('Antes de activar WhatsApp, crea un administrador con número vinculado')
  }
  await app.listen({ host: config.host, port: config.port })
} catch (error) {
  app.log.error(error, 'No se pudo iniciar la aplicación')
  await shutdown()
  process.exitCode = 1
}
