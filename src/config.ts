import 'dotenv/config'
import { isIP } from 'node:net'
import { parseOperationAllowlist } from './webgun/scope.js'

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
  const trustedProxyIp = process.env.TRUSTED_PROXY_IP?.trim()
  if (trustedProxyIp && !isIP(trustedProxyIp)) throw new Error('TRUSTED_PROXY_IP debe ser una dirección IP concreta')
  const whatsappMode = process.env.WHATSAPP_MODE ?? 'mock'
  if (whatsappMode !== 'mock' && whatsappMode !== 'evolution') throw new Error('WHATSAPP_MODE inválido')
  const webgunRegistrationMode = process.env.WEBGUN_REGISTRATION_MODE ?? 'off'
  if (webgunRegistrationMode !== 'off' && webgunRegistrationMode !== 'live') throw new Error('WEBGUN_REGISTRATION_MODE inválido')
  const webgunRechargeMode = process.env.WEBGUN_RECHARGE_MODE ?? 'off'
  if (webgunRechargeMode !== 'off' && webgunRechargeMode !== 'live') throw new Error('WEBGUN_RECHARGE_MODE inválido')
  const webgunWithdrawalMode = process.env.WEBGUN_WITHDRAWAL_MODE ?? 'off'
  if (webgunWithdrawalMode !== 'off' && webgunWithdrawalMode !== 'live') throw new Error('WEBGUN_WITHDRAWAL_MODE inválido')
  const webgunMessageKey = process.env.WEBGUN_MESSAGE_KEY
  if (webgunRegistrationMode === 'live' && (!webgunMessageKey || webgunMessageKey.length < 32 ||
      webgunMessageKey.startsWith('replace-with-'))) {
    throw new Error('WEBGUN_MESSAGE_KEY debe tener al menos 32 caracteres para activar el registro real')
  }
  const webgunAccessOrigin = process.env.WEBGUN_ACCESS_ORIGIN ?? 'https://refugionline.com'
  // Cada cuántos minutos se relee el saldo de la caja mientras el panel está abierto (2 a 240).
  const webgunCashierRefreshMinutes = Number(process.env.WEBGUN_CASHIER_REFRESH_MIN ?? 10)
  if (!Number.isInteger(webgunCashierRefreshMinutes) || webgunCashierRefreshMinutes < 2 || webgunCashierRefreshMinutes > 240) {
    throw new Error('WEBGUN_CASHIER_REFRESH_MIN debe ser un entero entre 2 y 240')
  }
  if (webgunRegistrationMode === 'live') {
    const accessUrl = new URL(webgunAccessOrigin)
    if (accessUrl.protocol !== 'https:' || accessUrl.href !== `${accessUrl.origin}/`) {
      throw new Error('WEBGUN_ACCESS_ORIGIN debe ser un origen HTTPS sin ruta')
    }
  }
  const evolutionWebhookSecret = process.env.EVOLUTION_WEBHOOK_SECRET
  if (whatsappMode === 'evolution') {
    for (const name of ['EVOLUTION_BASE_URL', 'EVOLUTION_API_KEY', 'EVOLUTION_INSTANCE']) required(name)
    if (!evolutionWebhookSecret || evolutionWebhookSecret.length < 32 || evolutionWebhookSecret.startsWith('replace-with-')) {
      throw new Error('EVOLUTION_WEBHOOK_SECRET debe ser un secreto aleatorio de al menos 32 caracteres')
    }
    if (process.env.ALLOW_SIMULATION_WHATSAPP !== 'true') throw new Error('La integración real solo puede iniciarse con ALLOW_SIMULATION_WHATSAPP=true durante la fase 2')
  }
  return {
    nodeEnv: process.env.NODE_ENV ?? 'development',
    host: process.env.HOST ?? '127.0.0.1',
    port,
    databaseUrl: required('DATABASE_URL'),
    databaseSsl: process.env.DATABASE_SSL === 'true',
    databaseSslCaFile: process.env.DATABASE_SSL_CA_FILE,
    sessionSecret,
    trustedProxyIp,
    whatsappMode,
    evolutionBaseUrl: process.env.EVOLUTION_BASE_URL,
    evolutionApiKey: process.env.EVOLUTION_API_KEY,
    evolutionInstance: process.env.EVOLUTION_INSTANCE ?? 'refugio',
    evolutionWebhookSecret,
    openaiApiKey: process.env.OPENAI_API_KEY,
    openaiModel: process.env.OPENAI_MODEL ?? 'gpt-6-luna',
    webgunRegistrationMode,
    webgunRechargeMode,
    webgunWithdrawalMode,
    webgunAccessOrigin,
    webgunCashierRefreshMinutes,
    webgunMessageKey,
    webgunRegistrationAllowlist: parseOperationAllowlist(process.env.WEBGUN_REGISTRATION_ALLOWLIST, 'WEBGUN_REGISTRATION_ALLOWLIST'),
    webgunRechargeAllowlist: parseOperationAllowlist(process.env.WEBGUN_RECHARGE_ALLOWLIST, 'WEBGUN_RECHARGE_ALLOWLIST'),
    webgunWithdrawalAllowlist: parseOperationAllowlist(process.env.WEBGUN_WITHDRAWAL_ALLOWLIST, 'WEBGUN_WITHDRAWAL_ALLOWLIST'),
  }
}

export type AppConfig = ReturnType<typeof loadConfig>
