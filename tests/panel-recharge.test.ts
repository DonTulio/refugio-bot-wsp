import assert from 'node:assert/strict'
import test from 'node:test'
import { FlowService } from '../src/flow/service.js'
import { contacts, outgoingMessages, requests, webgunAccounts } from '../src/db/schema.js'

const jid = '56933333333@s.whatsapp.net'

function config(overrides: Record<string, unknown> = {}) {
  return { whatsappMode: 'mock', webgunRegistrationMode: 'off', webgunRechargeMode: 'off', webgunWithdrawalMode: 'off',
    webgunRegistrationAllowlist: [], webgunRechargeAllowlist: [], webgunWithdrawalAllowlist: [],
    webgunAccessOrigin: 'https://refugionline.com', ...overrides } as any
}

// Base de datos falsa: cada tabla devuelve las filas indicadas y se guardan los inserts.
function fakeDb(rows: Map<unknown, unknown[]>) {
  const inserted: Array<{ table: unknown; value: Record<string, any> }> = []
  const select = () => ({ from(table: unknown) {
    const chain: any = { leftJoin() { return chain }, where() { return chain }, limit() { return chain }, for() { return chain },
      then(resolve: (value: unknown) => unknown) { return Promise.resolve(resolve(rows.get(table) ?? [])) } }
    return chain
  } })
  const insert = (table: unknown) => ({ values(value: Record<string, any>) {
    inserted.push({ table, value })
    return Promise.resolve([{ affectedRows: 1 }])
  } })
  const db: any = { select, insert, update: () => ({ set: () => ({ where: () => Promise.resolve([{ affectedRows: 1 }]) }) }) }
  db.transaction = (fn: (tx: unknown) => unknown) => fn(db)
  return { db, inserted }
}

const recharge = (service: FlowService, amount: number) => service.panelRecharge({ contactJid: jid, amount, reason: ' bono demo ', adminId: 'admin-1' })

test('panel recharge rejects invalid amounts before touching the database', async () => {
  const { db, inserted } = fakeDb(new Map())
  const service = new FlowService(config(), db)
  for (const amount of [0, -5, 1.5, Number.NaN, 100_000_000]) assert.deepEqual(await recharge(service, amount), { ok: false, status: 400, error: 'El monto no es válido.' })
  assert.equal(inserted.length, 0)
})

test('panel recharge is blocked when real recharges are off on a real WhatsApp line', async () => {
  const { db } = fakeDb(new Map())
  const service = new FlowService(config({ whatsappMode: 'evolution' }), db)
  assert.deepEqual(service.panelRechargeMode(jid), { live: false, available: false })
  const result = await recharge(service, 15000)
  assert.equal(result.ok, false)
  assert.equal(!result.ok && result.status, 409)
})

test('a real panel recharge needs a linked account', async () => {
  const { db, inserted } = fakeDb(new Map([[contacts, [{ jid }]]]))
  const service = new FlowService(config({ webgunRechargeMode: 'live' }), db)
  const result = await recharge(service, 15000)
  assert.deepEqual(result, { ok: false, status: 409, error: 'Este contacto todavía no tiene una cuenta creada.' })
  assert.equal(inserted.length, 0)
})

test('panel recharge does not overlap a request already in progress', async () => {
  const { db, inserted } = fakeDb(new Map<unknown, unknown[]>([[contacts, [{ jid }]], [requests, [{ code: 'R1234ABCD' }]]]))
  const result = await recharge(new FlowService(config(), db), 15000)
  assert.equal(result.ok, false)
  assert.match(!result.ok ? result.error : '', /R1234ABCD/)
  assert.equal(inserted.length, 0)
})

test('panel recharge is created approved, from the panel, and audited', async () => {
  const { db, inserted } = fakeDb(new Map([[contacts, [{ jid }]]]))
  const result = await recharge(new FlowService(config(), db), 15000)
  assert.equal(result.ok, true)
  const created = inserted.find(row => row.table === requests)!.value
  assert.equal(created.status, 'approved')
  assert.equal(created.origin, 'panel')
  assert.equal(created.approvedAmount, 15000)
  assert.equal(created.assignedAdminId, 'admin-1')
  assert.equal(created.summary, 'Recarga desde el panel: bono demo')
  const events = inserted.filter(row => row.table !== requests).map(row => row.value.event)
  assert.deepEqual(events, ['created', 'request.panel_recharge'])
})

test('a simulated panel recharge tells the client the amount was loaded', async () => {
  const request = { id: 'req-9', code: 'R0000PANL', kind: 'recharge', status: 'simulated', origin: 'panel', contactJid: jid, approvedAmount: 15000 }
  const outgoing: Array<Record<string, any>> = []
  const db = {
    select: () => ({ from(table: unknown) {
      let joined = false
      const result = () => table === requests ? (joined ? [{ request }] : []) : table === webgunAccounts ? [] : []
      const chain: any = { leftJoin() { joined = true; return chain }, where() { return chain }, limit() { return chain },
        then(resolve: (value: unknown) => unknown) { return Promise.resolve(resolve(result())) } }
      return chain
    } }),
    insert: (table: unknown) => ({ values(value: Record<string, any>) {
      if (table === outgoingMessages) outgoing.push(value)
      return Promise.resolve([{ affectedRows: 1 }])
    } }),
    update: () => ({ set: () => ({ where: () => Promise.resolve([{ affectedRows: 1 }]) }) }),
  }
  await (new FlowService(config(), db as any) as any).finalizeDecisions()
  const message = outgoing.find(row => row.dedupeKey === 'client:decision:req-9')!
  assert.match(message.body, /^✅ ¡Listo! Cargamos \$15\.000 en tu cuenta\. \(Simulación/)
})
