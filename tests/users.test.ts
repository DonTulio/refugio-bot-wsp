import { test } from 'node:test'
import assert from 'node:assert/strict'
import { actorName, changeError, normalizeWhatsapp, passwordError, type UserRef } from '../src/auth/users.js'

const admin = (id: string, extra: Partial<UserRef> = {}): UserRef => ({ id, role: 'admin', active: true, hidden: false, ...extra })

test('no se puede dejar el sistema sin un administrador activo', () => {
  const actor = admin('a')
  const other = admin('b')
  assert.equal(changeError(actor, other, { active: false }, 1), 'Debe quedar al menos un administrador activo')
  assert.equal(changeError(actor, other, { role: 'operator' }, 1), 'Debe quedar al menos un administrador activo')
  assert.equal(changeError(actor, other, { active: false }, 2), null)
  assert.equal(changeError(actor, other, { role: 'operator' }, 3), null)
})

test('el administrador oculto cuenta como administrador activo', () => {
  // Con qa_admin oculto activo, hay 2 admins activos: se puede desactivar al único visible.
  assert.equal(changeError(admin('a'), admin('b'), { active: false }, 2), null)
})

test('nadie se desactiva ni se cambia el rol a sí mismo', () => {
  const me = admin('a')
  assert.equal(changeError(me, me, { active: false }, 5), 'No puedes desactivar tu propio usuario')
  assert.equal(changeError(me, me, { role: 'operator' }, 5), 'No puedes cambiar tu propio rol')
  assert.equal(changeError(me, me, { role: 'admin' }, 5), null)
})

test('un usuario oculto no puede ser modificado por otros', () => {
  assert.equal(changeError(admin('a'), admin('qa', { hidden: true }), { active: false }, 5), 'Usuario no encontrado')
  assert.equal(changeError(admin('qa', { hidden: true }), admin('qa', { hidden: true }), {}, 5), null)
})

test('operadores e inactivos no cuentan para el mínimo de administradores', () => {
  const operator = admin('op', { role: 'operator' })
  assert.equal(changeError(admin('a'), operator, { active: false }, 1), null)
  const inactive = admin('old', { active: false })
  assert.equal(changeError(admin('a'), inactive, { role: 'operator' }, 1), null)
})

test('contraseñas y números', () => {
  assert.match(passwordError('corta') ?? '', /al menos 12/)
  assert.equal(passwordError('una-clave-bastante-larga'), null)
  assert.equal(normalizeWhatsapp('56912345678'), '56912345678@s.whatsapp.net')
  assert.equal(normalizeWhatsapp(' 123456789012@lid '), '123456789012@lid')
  assert.equal(normalizeWhatsapp(''), null)
  assert.equal(normalizeWhatsapp('+56 9 1234'), 'invalid')
})

test('los usuarios ocultos aparecen como «Soporte» en la auditoría', () => {
  assert.equal(actorName({ username: 'qa_admin', hidden: true }), 'Soporte')
  assert.equal(actorName({ username: 'jperez', displayName: 'Juan Pérez', hidden: false }), 'Juan Pérez')
  assert.equal(actorName({ username: 'jperez', displayName: null }), 'jperez')
  assert.equal(actorName(null), null)
})
