// Oculta (o vuelve a mostrar) un usuario existente del panel, por ejemplo el qa_admin de QA.
// Uso: npm run admin:ocultar -- usuario [--mostrar]
// Un usuario oculto sigue pudiendo ingresar; no aparece en la lista de usuarios, nadie más puede
// editarlo y en la auditoría figura como «Soporte». Debe ser administrador y quedar activo.
import { eq } from 'drizzle-orm'
import { loadConfig } from '../config.js'
import { createDatabase } from '../db/client.js'
import { admins } from '../db/schema.js'

const show = process.argv.includes('--mostrar')
const username = process.argv.slice(2).find(arg => !arg.startsWith('--'))?.trim()
if (!username) throw new Error('Uso: npm run admin:ocultar -- usuario [--mostrar]')

const { db, pool } = createDatabase(loadConfig())
try {
  const [user] = await db.select({ id: admins.id, role: admins.role }).from(admins).where(eq(admins.username, username)).limit(1)
  if (!user) throw new Error(`No existe el usuario ${username}`)
  if (!show && user.role !== 'admin') throw new Error('Solo un administrador puede quedar oculto')
  await db.update(admins).set(show ? { hidden: false } : { hidden: true, active: true }).where(eq(admins.id, user.id))
  process.stdout.write(`${username} ${show ? 'vuelve a aparecer en el panel' : 'queda oculto en el panel'}.\n`)
} finally {
  await pool.end()
}
