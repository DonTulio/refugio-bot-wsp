import 'dotenv/config'

function required(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} es obligatorio`)
  return value
}

export function loadConfig() {
  const port = Number(process.env.PORT ?? 3000)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT inválido')
  const sessionSecret = required('SESSION_SECRET')
  if (sessionSecret.length < 32 || sessionSecret.startsWith('replace-with-')) {
    throw new Error('SESSION_SECRET debe ser un secreto aleatorio de al menos 32 caracteres')
  }
  return {
    nodeEnv: process.env.NODE_ENV ?? 'development',
    host: process.env.HOST ?? '127.0.0.1',
    port,
    databaseUrl: required('DATABASE_URL'),
    databaseSsl: process.env.DATABASE_SSL === 'true',
    databaseSslCaFile: process.env.DATABASE_SSL_CA_FILE,
    sessionSecret,
  }
}

export type AppConfig = ReturnType<typeof loadConfig>
