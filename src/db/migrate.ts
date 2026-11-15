import { resolve } from 'node:path'
import mysql from 'mysql2/promise'
import { drizzle } from 'drizzle-orm/mysql2'
import { migrate } from 'drizzle-orm/mysql2/migrator'
import { loadConfig } from '../config.js'
import { mysqlOptions } from './client.js'

const connection = await mysql.createConnection(mysqlOptions(loadConfig()))
try {
  await migrate(drizzle({ client: connection }), { migrationsFolder: resolve(process.cwd(), 'drizzle') })
  process.stdout.write('Migraciones aplicadas.\n')
} finally {
  await connection.end()
}
