import assert from 'node:assert/strict'
import test from 'node:test'
import { cashierRefreshDue, manualRefreshAllowed, parseCashierBalance, type CashierState } from '../src/webgun/cashier.js'

const now = new Date('2026-12-12T12:00:00Z')
const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000)
const TEN_MIN = 10 * 60_000
const base: CashierState = { balance: 76041, readAt: ago(60), dirty: false, requestedAt: null, panelSeenAt: ago(5), attemptAt: ago(60), error: null }

test('reads the cashier balance as shown in the header', () => {
  assert.equal(parseCashierBalance('76 041.00'), 76041)
  assert.equal(parseCashierBalance('76 041.00 CLP'), 76041)
  assert.equal(parseCashierBalance('1 250 000.00CLP'), 1250000)
  assert.equal(parseCashierBalance('76,041.00'), 76041)
  assert.equal(parseCashierBalance('0.00'), 0)
  assert.equal(parseCashierBalance('-1 500.00'), -1500)
  for (const bad of ['', 'CLP', 'abc', '76.041,00', '1.2.3']) assert.throws(() => parseCashierBalance(bad), /CASHIER_BALANCE_UNAVAILABLE/)
})

test('a fresh reading with the panel open does not trigger another login', () => {
  assert.equal(cashierRefreshDue(base, now, TEN_MIN), null)
})

test('scheduled reading only when the panel is open and the value is old or outdated', () => {
  assert.equal(cashierRefreshDue({ ...base, readAt: ago(11 * 60), attemptAt: ago(11 * 60) }, now, TEN_MIN), 'scheduled')
  assert.equal(cashierRefreshDue({ ...base, dirty: true, attemptAt: ago(90) }, now, TEN_MIN), 'scheduled')
  assert.equal(cashierRefreshDue({ ...base, readAt: null, attemptAt: null }, now, TEN_MIN), 'scheduled')
  assert.equal(cashierRefreshDue({ ...base, readAt: ago(3600), attemptAt: ago(3600), panelSeenAt: ago(5 * 60) }, now, TEN_MIN), null)
  assert.equal(cashierRefreshDue({ ...base, readAt: ago(3600), attemptAt: ago(3600), panelSeenAt: null }, now, TEN_MIN), null)
})

test('never two attempts within a minute, and errors back off scheduled readings', () => {
  assert.equal(cashierRefreshDue({ ...base, dirty: true, attemptAt: ago(30) }, now, TEN_MIN), null)
  assert.equal(cashierRefreshDue({ ...base, readAt: ago(3600), attemptAt: ago(120), error: 'WEBGUN_FRAME_UNAVAILABLE' }, now, TEN_MIN), null)
  assert.equal(cashierRefreshDue({ ...base, readAt: ago(3600), attemptAt: ago(400), error: 'WEBGUN_FRAME_UNAVAILABLE' }, now, TEN_MIN), 'scheduled')
})

test('manual refresh: one pending request at a time and a one minute wait', () => {
  assert.equal(manualRefreshAllowed(base, now), true)
  assert.equal(manualRefreshAllowed({ ...base, readAt: ago(20) }, now), false)
  const requested = { ...base, requestedAt: ago(1) }
  assert.equal(manualRefreshAllowed(requested, now), false)
  assert.equal(cashierRefreshDue({ ...requested, panelSeenAt: null }, now, TEN_MIN), 'manual')
  // Un pedido atendido (aunque haya fallado) no se repite solo.
  assert.equal(cashierRefreshDue({ ...requested, attemptAt: now, panelSeenAt: null }, new Date(now.getTime() + 61_000), TEN_MIN), null)
})
