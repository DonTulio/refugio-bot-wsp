export function parseRegistrationAllowlist(raw: string | undefined): string[] {
  if (!raw?.trim()) return []
  return [...new Set(raw.split(',').map(value => {
    const item = value.trim()
    const jid = /^\d{8,20}$/.test(item) ? `${item}@s.whatsapp.net` : item
    if (!/^\d{5,20}@(s\.whatsapp\.net|lid)$/.test(jid)) {
      throw new Error('WEBGUN_REGISTRATION_ALLOWLIST contiene un WhatsApp inválido')
    }
    return jid
  }))]
}

export function registrationAllowed(mode: string, allowlist: string[], jid: string): boolean {
  return mode === 'live' && (allowlist.length === 0 || allowlist.includes(jid))
}
