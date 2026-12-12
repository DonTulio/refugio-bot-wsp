import { chromium, type Frame, type Page } from 'playwright'
import { parseCashierBalance } from './cashier.js'

// onCashierBalance: cada inicio de sesión aprovecha para leer el saldo de la caja (cabecera, arriba a la derecha).
export type WebgunSettings = { url: string; username: string; password: string; onCashierBalance?: (balance: number) => void }

export type RegistrationResult = { user: string; password: string; amount: number; accessUrl: string }
export type RechargeResult = { user: string; amount: number; previousBalance: number }
export type WithdrawalResult = { user: string; amount: number; previousBalance: number }

function modalAmount(value: string | undefined): number {
  const text = value?.trim() ?? ''
  return /^\d[\d.]*\s*CLP$/i.test(text) ? Number(text.replace(/[^\d]/g, '')) : NaN
}

export function parseRechargeResult(values: Record<string, string>, expectedUser: string,
  expectedAmount: number, previousBalance: number): RechargeResult {
  const user = values['Nombre de usuario']?.trim()
  const amount = modalAmount(values.Monto)
  if (user !== expectedUser || !/^\d{6}$/.test(user) || amount !== expectedAmount ||
      !Number.isFinite(previousBalance) || previousBalance < 0) throw new Error('RESULT_UNVERIFIED')
  return { user, amount, previousBalance }
}

export function parseBalanceLegend(legend: string): number {
  const match = legend.match(/Balance:\s*(\d+(?:\.\d{2})?)\s*CLP/i)
  if (!match) throw new Error('WEBGUN_BALANCE_UNAVAILABLE')
  const balance = Number(match[1])
  if (!Number.isFinite(balance) || balance < 0) throw new Error('WEBGUN_BALANCE_UNAVAILABLE')
  return balance
}

export function parseWithdrawalConfirmation(text: string, expectedAmount: number): void {
  const shown = text.match(/Confirmar retiro de\s+(\d[\d.]*)\s+CLP\?/i)?.[1]
  if (!shown || Number(shown.replace(/\./g, '')) !== expectedAmount) throw new Error('WITHDRAWAL_CONFIRMATION_MISMATCH')
}

export function parseWithdrawalResult(values: Record<string, string>, expectedUser: string,
  expectedAmount: number, previousBalance: number): WithdrawalResult {
  const user = values['Nombre de usuario']?.trim()
  const amount = modalAmount(values.Monto)
  if (user !== expectedUser || !/^\d{6}$/.test(user) || amount !== expectedAmount ||
      !Number.isFinite(previousBalance) || previousBalance < expectedAmount) throw new Error('RESULT_UNVERIFIED')
  return { user, amount, previousBalance }
}

export function parseRegistrationResult(values: Record<string, string>, href: string, expectedAmount: number,
  accessOrigin: string): RegistrationResult {
  const user = values['Nombre de usuario']?.trim()
  const password = values['Contraseña']?.trim()
  const amount = modalAmount(values.Monto)
  if (!user || !/^\d{6}$/.test(user) || !password || !/^\S{4,100}$/.test(password) ||
      amount !== expectedAmount) throw new Error('RESULT_UNVERIFIED')
  let accessUrl: URL
  try { accessUrl = new URL(href) } catch { throw new Error('RESULT_UNVERIFIED') }
  if (accessUrl.protocol !== 'https:' || accessUrl.origin !== new URL(accessOrigin).origin ||
      !accessUrl.pathname.startsWith('/auth/')) throw new Error('RESULT_UNVERIFIED')
  return { user, password, amount, accessUrl: accessUrl.href }
}

async function webgunFrame(page: Page): Promise<Frame> {
  const end = Date.now() + 20_000
  while (Date.now() < end) {
    const frame = page.frames().find(item => item.url().includes('/cashdesk-wagergun/'))
    if (frame) return frame
    await page.waitForTimeout(250)
  }
  throw new Error('WEBGUN_FRAME_UNAVAILABLE')
}

function checkedLoginUrl(url: string): URL {
  const loginUrl = new URL(url)
  if (loginUrl.protocol !== 'https:' || loginUrl.hostname !== 'micaja.cc' ||
      !loginUrl.pathname.startsWith('/ltcashier/')) throw new Error('WEBGUN_URL_INVALID')
  return loginUrl
}

// Busca «.right .money» en la página y en sus marcos; el texto sin la moneda es el saldo («76 041.00»).
async function cashierFromPage(page: Page, timeoutMs: number): Promise<number> {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    for (const frame of page.frames()) {
      // Solo los nodos de texto propios: la moneda va en un <span class="currency"> aparte.
      const text = await frame.locator('.right .money').first().evaluate(element => Array.from(element.childNodes as ArrayLike<{ nodeType: number; textContent: string | null }>)
        .filter(node => node.nodeType === 3).map(node => node.textContent ?? '').join(''), undefined, { timeout: 250 }).catch(() => null)
      if (text?.trim()) return parseCashierBalance(text)
    }
    await page.waitForTimeout(250)
  }
  throw new Error('CASHIER_BALANCE_UNAVAILABLE')
}

async function login(page: Page, settings: WebgunSettings): Promise<void> {
  const loginUrl = checkedLoginUrl(settings.url)
  await page.goto(loginUrl.href, { waitUntil: 'domcontentloaded', timeout: 30_000 })
  await page.locator('input[name="login.login"]:visible').first().fill(settings.username)
  await page.locator('input[name="login.password"]:visible').first().fill(settings.password)
  await page.getByText('Iniciar sesión', { exact: true }).filter({ visible: true }).first().click()
  await page.waitForURL(/\/ltcashier\/main\.php/, { timeout: 20_000 })
}

async function openWebgun(page: Page, settings: WebgunSettings): Promise<Frame> {
  await login(page, settings)
  // Lectura de paso: si falla no afecta la operación.
  if (settings.onCashierBalance) {
    try { settings.onCashierBalance(await cashierFromPage(page, 5_000)) } catch { /* sin lectura */ }
  }
  await page.getByRole('link', { name: 'WebGun', exact: true }).filter({ visible: true }).first().click()
  return webgunFrame(page)
}

async function modalValues(modal: ReturnType<Frame['locator']>): Promise<Record<string, string>> {
  return modal.locator('.modal-item').evaluateAll(items => Object.fromEntries(items.flatMap(item => {
    const label = item.querySelector('b')?.textContent?.trim()
    const value = item.querySelector('.modal-item-value')?.textContent?.trim()
    return label && value ? [[label, value]] : []
  }))) as Promise<Record<string, string>>
}

export async function createWebgunAccount(settings: WebgunSettings & { accessOrigin: string }, amount: number, beforeSubmit: () => Promise<void>): Promise<RegistrationResult> {
  checkedLoginUrl(settings.url)
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('WEBGUN_AMOUNT_INVALID')
  const browser = await chromium.launch({ headless: true })
  try {
    const context = await browser.newContext({ acceptDownloads: false })
    context.setDefaultTimeout(15_000)
    const page = await context.newPage()
    const frame = await openWebgun(page, settings)
    await frame.locator('#create-user #amount-create').fill(String(amount))
    await beforeSubmit()
    await frame.locator('#create-user button[type="submit"]').click()
    const modal = frame.locator('.modal-content:visible').filter({ hasText: 'Crear Usuario' }).first()
    await modal.waitFor({ state: 'visible', timeout: 30_000 })
    const values = await modalValues(modal)
    const href = await modal.locator('.OperationSuccess__authUrl a').getAttribute('href')
    return parseRegistrationResult(values, href ?? '', amount, settings.accessOrigin)
  } finally {
    await browser.close()
  }
}

export async function rechargeWebgunAccount(settings: WebgunSettings,
  user: string, amount: number, beforeSubmit: () => Promise<void>): Promise<RechargeResult> {
  checkedLoginUrl(settings.url)
  if (!/^\d{6}$/.test(user)) throw new Error('WEBGUN_USER_INVALID')
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 99_999_999) throw new Error('WEBGUN_AMOUNT_INVALID')
  const browser = await chromium.launch({ headless: true })
  try {
    const context = await browser.newContext({ acceptDownloads: false })
    context.setDefaultTimeout(15_000)
    const page = await context.newPage()
    const frame = await openWebgun(page, settings)
    await frame.locator('#refill-user #login-refill').fill(user)
    await frame.locator('#refill-user #amount-refill').click()
    await frame.locator('#refill-user .form-legend').filter({ hasText: 'Balance:' }).waitFor({ state: 'visible', timeout: 20_000 })
    const legend = await frame.locator('#refill-user .form-legend').innerText()
    const previousBalance = parseBalanceLegend(legend)
    await frame.locator('#refill-user #amount-refill').fill(String(amount))
    await beforeSubmit()
    await frame.locator('#refill-user button[type="submit"]').click()
    const modal = frame.locator('.modal-content:visible').filter({ has: frame.locator('.modal-title', { hasText: 'Recargar Usuario' }) }).first()
    await modal.waitFor({ state: 'visible', timeout: 30_000 })
    return parseRechargeResult(await modalValues(modal), user, amount, previousBalance)
  } finally {
    await browser.close()
  }
}

export async function withdrawWebgunFunds(settings: WebgunSettings,
  user: string, amount: number, beforeConfirm: () => Promise<void>): Promise<WithdrawalResult> {
  checkedLoginUrl(settings.url)
  if (!/^\d{6}$/.test(user)) throw new Error('WEBGUN_USER_INVALID')
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 99_999_999) throw new Error('WEBGUN_AMOUNT_INVALID')
  const browser = await chromium.launch({ headless: true })
  try {
    const context = await browser.newContext({ acceptDownloads: false })
    context.setDefaultTimeout(15_000)
    const page = await context.newPage()
    const frame = await openWebgun(page, settings)
    await frame.locator('#request-withdrawal #login-withdrawal').fill(user)
    await frame.locator('#request-withdrawal #amount-withdrawal').click()
    await frame.locator('#request-withdrawal .form-legend').filter({ hasText: 'Balance:' }).waitFor({ state: 'visible', timeout: 20_000 })
    const previousBalance = parseBalanceLegend(await frame.locator('#request-withdrawal .form-legend').innerText())
    if (previousBalance < amount) throw new Error('WEBGUN_INSUFFICIENT_FUNDS')
    await frame.locator('#request-withdrawal #amount-withdrawal').fill(String(amount))
    await frame.locator('#request-withdrawal button[type="submit"]').filter({ hasText: /^Retirar$/ }).click()
    const confirmation = frame.locator('.modal-content:visible').filter({ has: frame.locator('.modal-title', { hasText: 'Confirmar retiro' }) }).first()
    await confirmation.waitFor({ state: 'visible', timeout: 20_000 })
    parseWithdrawalConfirmation(await confirmation.locator('.modal-item').innerText(), amount)
    await beforeConfirm()
    await confirmation.getByRole('button', { name: 'Confirmar', exact: true }).click()
    const success = frame.locator('.modal-content:visible').filter({ has: frame.locator('.modal-title', { hasText: 'Retiro de fondos' }) }).first()
    await success.waitFor({ state: 'visible', timeout: 30_000 })
    return parseWithdrawalResult(await modalValues(success), user, amount, previousBalance)
  } finally {
    await browser.close()
  }
}

export async function readWebgunBalance(settings: WebgunSettings, user: string): Promise<number> {
  checkedLoginUrl(settings.url)
  if (!/^\d{6}$/.test(user)) throw new Error('WEBGUN_USER_INVALID')
  const browser = await chromium.launch({ headless: true })
  try {
    const context = await browser.newContext({ acceptDownloads: false })
    try {
      context.setDefaultTimeout(15_000)
      const page = await context.newPage()
      const frame = await openWebgun(page, settings)
      await frame.locator('#request-withdrawal #login-withdrawal').fill(user)
      await frame.locator('#request-withdrawal #amount-withdrawal').click()
      await frame.locator('#request-withdrawal .form-legend').filter({ hasText: 'Balance:' }).waitFor({ state: 'visible', timeout: 20_000 })
      const balance = parseBalanceLegend(await frame.locator('#request-withdrawal .form-legend').innerText())
      if (!Number.isSafeInteger(balance)) throw new Error('WEBGUN_BALANCE_UNAVAILABLE')
      return balance
    } finally { await context.close() }
  } finally { await browser.close() }
}

/** Solo inicia sesión y lee el saldo de la caja; no toca ningún formulario. */
export async function readCashierBalance(settings: WebgunSettings): Promise<number> {
  checkedLoginUrl(settings.url)
  const browser = await chromium.launch({ headless: true })
  try {
    const context = await browser.newContext({ acceptDownloads: false })
    try {
      context.setDefaultTimeout(15_000)
      const page = await context.newPage()
      await login(page, settings)
      return await cashierFromPage(page, 15_000)
    } finally { await context.close() }
  } finally { await browser.close() }
}
