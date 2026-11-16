export function parseOperationAllowlist(raw: string | undefined, variableName: string): string[] {
  if (!raw?.trim()) return []
  return [...new Set(raw.split(',').map(value => {
    const item = value.trim()
    const jid = /^\d{8,20}$/.test(item) ? `${item}@s.whatsapp.net` : item
    if (!/^\d{5,20}@(s\.whatsapp\.net|lid)$/.test(jid)) {
      throw new Error(`${variableName} contiene un WhatsApp inválido`)
    }
    return jid
  }))]
}

export function operationAllowed(mode: string, allowlist: string[], jid: string): boolean {
  return mode === 'live' && (allowlist.length === 0 || allowlist.includes(jid))
}
