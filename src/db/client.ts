import mysql from 'mysql2/promise'
import { readFileSync } from 'node:fs'
import { drizzle } from 'drizzle-orm/mysql2'
import type { AppConfig } from '../config.js'

export function mysqlOptions(config: AppConfig) {
  const url = new URL(config.databaseUrl)
  if (url.protocol !== 'mysql:') throw new Error('DATABASE_URL debe usar mysql://')
  return {
    host: url.hostname,
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1)),
    timezone: 'Z' as const,
    ssl: config.databaseSsl ? {
      minVersion: 'TLSv1.2' as const,
      rejectUnauthorized: true,
      ...(config.databaseSslCaFile ? { ca: readFileSync(config.databaseSslCaFile) } : {}),
    } : undefined,
    connectTimeout: 10_000,
    enableKeepAlive: true,
  } as const
}

export function createDatabase(config: AppConfig) {
  const pool = mysql.createPool({
    ...mysqlOptions(config),
    waitForConnections: true,
    connectionLimit: 5,
    queueLimit: 20,
  })
  return { pool, db: drizzle({ client: pool }) }
}

export type Database = ReturnType<typeof createDatabase>['db']
