// Reglas de los usuarios del panel (puras, probadas en tests/users.test.ts).

export type Role = 'admin' | 'operator'
export type UserRef = { id: string; role: Role; active: boolean; hidden: boolean }
export type UserChange = { role?: Role; active?: boolean }

export const USERNAME_PATTERN = /^[a-zA-Z0-9._-]{3,80}$/
export const MIN_PASSWORD = 12
export const ROLE_LABELS: Record<Role, string> = { admin: 'Administrador', operator: 'Operador' }

// Error a mostrar si el cambio no está permitido, o null si se puede aplicar.
// activeAdmins cuenta a todos los administradores activos, incluidos los ocultos.
export function changeError(actor: UserRef, target: UserRef, change: UserChange, activeAdmins: number): string | null {
  if (target.hidden && target.id !== actor.id) return 'Usuario no encontrado'
  const self = target.id === actor.id
  if (self && change.active === false) return 'No puedes desactivar tu propio usuario'
  if (self && change.role && change.role !== target.role) return 'No puedes cambiar tu propio rol'
  const losesAdmin = target.role === 'admin' && target.active &&
    (change.active === false || (change.role !== undefined && change.role !== 'admin'))
  if (losesAdmin && activeAdmins <= 1) return 'Debe quedar al menos un administrador activo'
  return null
}

export function passwordError(password: string): string | null {
  if (password.length < MIN_PASSWORD) return `La contraseña debe tener al menos ${MIN_PASSWORD} caracteres`
  if (password.length > 1024) return 'La contraseña es demasiado larga'
  return null
}

// Nombre visible de quien hizo una acción: los usuarios ocultos aparecen como «Soporte».
export function actorName(user: { username: string | null; displayName?: string | null; hidden?: boolean | null } | null): string | null {
  if (!user?.username) return null
  if (user.hidden) return 'Soporte'
  return user.displayName?.trim() || user.username
}

// Número de WhatsApp o ID (@lid) en el formato que guarda la base; null si viene vacío.
export function normalizeWhatsapp(raw: string | null | undefined): string | null | 'invalid' {
  const value = raw?.trim()
  if (!value) return null
  const jid = /^\d{8,20}$/.test(value) ? `${value}@s.whatsapp.net` : value
  return /^\d{5,20}@(s\.whatsapp\.net|lid)$/.test(jid) ? jid : 'invalid'
}
