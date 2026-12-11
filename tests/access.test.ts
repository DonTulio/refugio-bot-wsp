import assert from 'node:assert/strict'
import test from 'node:test'
import { accessText, rechargeDoneMessage, welcomeMessage } from '../src/flow/access.js'

test('welcome message follows the client format with user, password, amount and access link', () => {
  assert.equal(welcomeMessage({ user: '750588', password: 'abc123', amount: 5000, accessUrl: 'https://refugionline.com/auth/x' }),
    '¡Bienvenido a Refugio Online! Ahora puedes disfrutar de tu primera visita en nuestro sitio:\n' +
    'Nombre de usuario: 750588\nContraseña: abc123\nMonto: 5.000 CLP\nURL de autorización: https://refugionline.com/auth/x')
})

test('recharge result carries the saved access link, hidden from the panel', () => {
  const done = rechargeDoneMessage(15000, '750588', accessText('https://refugionline.com/auth/x', 'https://refugionline.com', '750588'))
  assert.match(done.plain, /Cargamos \$15\.000 en tu cuenta 750588\.\n.*\[enlace de acceso\]$/)
  assert.doesNotMatch(done.plain, /auth\/x/)
  assert.match(done.secret ?? '', /Cargamos \$15\.000[\s\S]*https:\/\/refugionline\.com\/auth\/x$/)
})

test('recharge result without a saved link points to the site with the user', () => {
  const done = rechargeDoneMessage(15000, '750588', accessText(null, 'https://refugionline.com', '750588'))
  assert.equal(done.secret, null)
  assert.match(done.plain, /ve a https:\/\/refugionline\.com con tu usuario 750588\.$/)
})

test('a simulated recharge also sends the saved access link to the customer', async () => {
  const { FlowService } = await import('../src/flow/service.js')
  const { requests, webgunAccounts, outgoingMessages } = await import('../src/db/schema.js')
  const { seal, unseal } = await import('../src/security/sealed.js')
  const key = 'k'.repeat(32)
  const jid = '56922222222@s.whatsapp.net'
  const request = { id: 'req-1', code: 'R0000ABCD', kind: 'recharge', status: 'simulated', contactJid: jid, approvedAmount: 15000 }
  const account = { user: '750588', webgunUser: '750588', accessUrlSealed: seal('https://refugionline.com/auth/x', key), accessSentAt: null }
  const outgoing: Array<Record<string, any>> = []
  const db = {
    select: () => ({ from(table: unknown) {
      let joined = false
      const result = () => table === webgunAccounts ? [account] : table === requests ? (joined ? [{ request }] : []) : []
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
  const config = { whatsappMode: 'mock', webgunRegistrationMode: 'off', webgunRechargeMode: 'off', webgunWithdrawalMode: 'off',
    webgunRegistrationAllowlist: [], webgunRechargeAllowlist: [], webgunWithdrawalAllowlist: [],
    webgunAccessOrigin: 'https://refugionline.com', webgunMessageKey: key }
  await (new FlowService(config as any, db as any) as any).finalizeDecisions()
  const message = outgoing.find(row => row.dedupeKey === 'client:decision:req-1')!
  assert.equal(message.requestId, 'req-1')
  assert.match(message.body, /Aprobado por \$15\.000[\s\S]*\[enlace de acceso\]$/)
  assert.match(unseal(message.encryptedBody, key), /https:\/\/refugionline\.com\/auth\/x$/)
})
