import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { eq } from 'drizzle-orm'
import { loadConfig } from '../config.js'
import { createDatabase } from '../db/client.js'
import { admins } from '../db/schema.js'
import { hashPassword } from '../auth/crypto.js'

// Uso: npm run admin:create -- usuario [número] [--oculto] [--operador]
//   --oculto   usuario de soporte (por ejemplo qa_admin): no aparece en el panel ni puede ser editado por otros.
//   --operador rol operador en lugar de administrador.
const flags = new Set(process.argv.slice(2).filter(arg => arg.startsWith('--')))
const args = process.argv.slice(2).filter(arg => !arg.startsWith('--'))
const unknown = [...flags].filter(flag => !['--oculto', '--operador'].includes(flag))
if (unknown.length) throw new Error(`Opción desconocida: ${unknown.join(', ')}`)
const hidden = flags.has('--oculto')
const role = flags.has('--operador') ? 'operator' as const : 'admin' as const
if (hidden && role !== 'admin') throw new Error('Un usuario oculto debe ser administrador')
const username = args[0]?.trim()
if (!username || !/^[a-zA-Z0-9._-]{3,80}$/.test(username)) {
  throw new Error('Uso: npm run admin:create -- nombre_usuario [número] [--oculto] [--operador] (3-80 caracteres: letras, números, punto, guion)')
}
if (!process.stdin.isTTY) throw new Error('Este comando requiere una terminal para ingresar la contraseña')
const phone = (args[1] ?? process.env.INITIAL_ADMIN_WHATSAPP)?.trim()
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
  await db.insert(admins).values({ id: randomUUID(), username, whatsappJid, role, hidden, passwordHash: await hashPassword(password) })
  process.stdout.write(`${role === 'admin' ? 'Administrador' : 'Operador'} ${username} creado${hidden ? ' (oculto)' : ''}${whatsappJid ? ' y vinculado a WhatsApp' : ''}.\n`)
} finally {
  await pool.end()
}
