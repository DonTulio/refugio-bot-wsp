// Textos con datos de acceso, compartidos por el bot (app) y el worker de WebGun.
// `plain` es lo que se guarda y ve el panel; `secret`, el texto real que se envía cifrado.

export type AccessText = { plain: string; secret: string | null }

function clp(amount: number): string { return `${amount.toLocaleString('es-CL')} CLP` }

export function accessText(url: string | null, origin: string, user: string): AccessText {
  if (url) return { plain: 'Para entrar a jugar usa tu enlace de acceso: [enlace de acceso]',
    secret: `Para entrar a jugar usa tu enlace de acceso: ${url}` }
  return { plain: `Para entrar a jugar ve a ${origin} con tu usuario ${user}.`, secret: null }
}

// Formato pedido por el cliente (feedback del 11-dic-2026).
export function welcomeMessage(result: { user: string; password: string; amount: number; accessUrl: string }): string {
  return `¡Bienvenido a Refugio Online! Ahora puedes disfrutar de tu primera visita en nuestro sitio:\n` +
    `Nombre de usuario: ${result.user}\nContraseña: ${result.password}\nMonto: ${clp(result.amount)}\n` +
    `URL de autorización: ${result.accessUrl}`
}

export function rechargeDoneMessage(amount: number, user: string, access: AccessText): AccessText {
  const body = `✅ ¡Listo! Cargamos $${amount.toLocaleString('es-CL')} en tu cuenta ${user}.`
  return { plain: `${body}\n${access.plain}`, secret: access.secret ? `${body}\n${access.secret}` : null }
}
