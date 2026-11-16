import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { eq } from 'drizzle-orm'
import { loadConfig } from '../config.js'
import { createDatabase } from '../db/client.js'
import { admins } from '../db/schema.js'
import { hashPassword } from '../auth/crypto.js'

const username = process.argv[2]?.trim()
if (!username || !/^[a-zA-Z0-9._-]{3,80}$/.test(username)) {
  throw new Error('Uso: npm run admin:create -- nombre_usuario (3-80 caracteres: letras, números, punto, guion)')
}
if (!process.stdin.isTTY) throw new Error('Este comando requiere una terminal para ingresar la contraseña')
const phone = (process.argv[3] ?? process.env.INITIAL_ADMIN_WHATSAPP)?.trim()
const whatsappJid = phone ? /^\d{8,20}$/.test(phone) ? `${phone}@s.whatsapp.net` : phone : undefined
if (whatsappJid && !/^\d{5,20}@(s\.whatsapp\.net|lid)$/.test(whatsappJid)) {
  throw new Error('INITIAL_ADMIN_WHATSAPP debe ser un número con código de país o un ID de WhatsApp válido')
}

process.stdout.write('Contraseña del nuevo administrador: ')
const hiddenOutput = new Writable({ write(_chunk, _encoding, callback) { callback() } })
const rl = createInterface({ input: process.stdin, output: hiddenOutput, terminal: true })
const password = await rl.question('')
rl.close()
process.stdout.write('\n')
if (password.length < 12) throw new Error('La contraseña debe tener al menos 12 caracteres')

const { db, pool } = createDatabase(loadConfig())
try {
  const [existing] = await db.select({ id: admins.id }).from(admins).where(eq(admins.username, username)).limit(1)
  if (existing) throw new Error('Ya existe un administrador con ese nombre')
  await db.insert(admins).values({ id: randomUUID(), username, whatsappJid, passwordHash: await hashPassword(password) })
  process.stdout.write(`Administrador ${username} creado${whatsappJid ? ' y vinculado a WhatsApp' : ''}.\n`)
} finally {
  await pool.end()
}
