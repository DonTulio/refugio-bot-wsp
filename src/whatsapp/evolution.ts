import type { AppConfig } from '../config.js'

type RecordValue = Record<string, unknown>
function object(value: unknown): RecordValue { return value && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : {} }
function string(value: unknown): string | undefined { return typeof value === 'string' ? value : undefined }

export type Inbound = {
  instance: string
  messageId: string
  senderJid: string
  text: string
  quotedMessageId?: string
  mediaData?: string
  mediaMime?: string
  name?: string
}

export function parseEvolutionWebhook(payload: unknown, expectedInstance: string): Inbound | null {
  const root = object(payload)
  const event = string(root.event)?.toLowerCase().replaceAll('_', '.')
  if (event && event !== 'messages.upsert') return null
  const instance = string(root.instance) ?? expectedInstance
  if (instance !== expectedInstance) return null
  const data = object(root.data ?? root)
  const key = object(data.key)
  if (key.fromMe === true) return null
  const rawJid = string(key.remoteJid)
  const senderJid = rawJid && /^\d{5,20}$/.test(rawJid) ? `${rawJid}@s.whatsapp.net` : rawJid
  const messageId = string(key.id)
  if (!senderJid || !messageId || senderJid.endsWith('@g.us') || senderJid === 'status@broadcast') return null
  const message = object(data.message)
  const extended = object(message.extendedTextMessage)
  const image = object(message.imageMessage)
  const document = object(message.documentMessage)
  const media = Object.keys(image).length ? image : document
  const text = string(message.conversation) ?? string(extended.text) ?? string(media.caption) ?? ''
  const context = object(extended.contextInfo ?? media.contextInfo ?? data.contextInfo ?? root.contextInfo)
  const base64 = string(data.base64) ?? string(message.base64) ?? string(media.base64)
  const mediaMime = string(media.mimetype) ?? (Object.keys(image).length ? 'image/jpeg' : undefined)
  const mediaData = Object.keys(media).length ? (base64?.replace(/^data:[^,]+,/, '') ?? JSON.stringify({ key, message })) : undefined
  return { instance, messageId, senderJid, text: text.slice(0, 4000),
    quotedMessageId: string(context.stanzaId), mediaData, mediaMime, name: string(data.pushName) }
}

export class EvolutionClient {
  constructor(private config: AppConfig) {}

  private async post(path: string, body: unknown): Promise<RecordValue> {
    const url = new URL(path, `${this.config.evolutionBaseUrl!.replace(/\/$/, '')}/`)
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: this.config.evolutionApiKey! },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) throw new Error(`Evolution API devolvió HTTP ${response.status}`)
    return object(await response.json())
  }

  private number(jid: string): string {
    return jid.replace(/@(?:s\.whatsapp\.net|lid)$/, '')
  }

  async sendText(jid: string, text: string): Promise<string | undefined> {
    const delay = Math.min(2200, 900 + Math.round(text.length * 2))
    const result = await this.post(`message/sendText/${encodeURIComponent(this.config.evolutionInstance)}`, { number: this.number(jid), text, delay })
    return string(object(result.key).id)
  }

  async sendMedia(jid: string, base64: string, mime: string, caption: string): Promise<string | undefined> {
    const result = await this.post(`message/sendMedia/${encodeURIComponent(this.config.evolutionInstance)}`, {
      number: this.number(jid), mediatype: mime.startsWith('image/') ? 'image' : 'document',
      mimetype: mime, caption, media: base64, fileName: mime.startsWith('image/') ? 'comprobante.jpg' : 'comprobante.pdf',
    })
    return string(object(result.key).id)
  }

  async getMedia(message: RecordValue): Promise<{ base64: string; mimetype: string }> {
    const result = await this.post(`chat/getBase64FromMediaMessage/${encodeURIComponent(this.config.evolutionInstance)}`, { message })
    const base64 = string(result.base64)
    const mimetype = string(result.mimetype) ?? 'image/jpeg'
    if (!base64) throw new Error('Evolution no devolvió el comprobante')
    return { base64: base64.replace(/^data:[^,]+,/, ''), mimetype }
  }
}
