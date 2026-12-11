import assert from 'node:assert/strict'
import { test } from 'node:test'
import { actionLabel, eventSummary, outcomeLabel, stageLabel, who, type RequestEventRow } from '../web/src/audit.js'

const row = (extra: Partial<RequestEventRow>): RequestEventRow => ({ id: 1, requestId: 'r', requestCode: 'R0000ABCD',
  contactJid: '56912345678@s.whatsapp.net', kind: 'registration', event: 'status_changed', fromStatus: null, toStatus: null,
  actor: 'client', admin: null, amount: null, detail: null, createdAt: '2026-12-11T10:00:00Z', ...extra })

test('audit rows read as plain Spanish for the panel', () => {
  assert.match(eventSummary(row({ fromStatus: 'awaiting_approval', toStatus: 'approved' })), /^Registro · .+ → .+$/)
  assert.match(eventSummary(row({ event: 'created', toStatus: 'collecting', kind: 'recharge' })), /^Recarga · /)
  assert.equal(eventSummary(row({ event: 'reminder_sent', kind: 'withdrawal' })).split(' · ')[1], 'Recordatorio al administrador')
  assert.equal(who(row({ actor: 'admin', admin: 'qa_admin' })), 'Administrador (qa_admin)')
  assert.equal(who(row({})), 'Cliente 56912345678')
  assert.equal(who(row({ actor: 'worker' })), 'Plataforma')
  assert.equal(actionLabel('start_registration'), 'Crear cuenta')
  assert.equal(actionLabel(null), '—')
  assert.equal(outcomeLabel('fallback'), 'Usó las reglas')
  assert.equal(stageLabel('withdrawal_confirmation'), 'Retiro: espera confirmación')
})
