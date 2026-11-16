import { chromium, type Frame, type Page } from 'playwright'

export type RegistrationResult = { user: string; password: string; amount: number; accessUrl: string }

export function parseRegistrationResult(values: Record<string, string>, href: string, expectedAmount: number,
  accessOrigin: string): RegistrationResult {
  const user = values['Nombre de usuario']?.trim()
  const password = values['Contraseña']?.trim()
  const displayedAmount = values['Monto']?.trim()
  const amount = displayedAmount && /^\d[\d.]*\s*CLP$/i.test(displayedAmount)
    ? Number(displayedAmount.replace(/[^\d]/g, '')) : NaN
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

export async function createWebgunAccount(settings: { url: string; username: string; password: string;
  accessOrigin: string }, amount: number, beforeSubmit: () => Promise<void>): Promise<RegistrationResult> {
  const loginUrl = new URL(settings.url)
  if (loginUrl.protocol !== 'https:' || loginUrl.hostname !== 'micaja.cc' ||
      !loginUrl.pathname.startsWith('/ltcashier/')) throw new Error('WEBGUN_URL_INVALID')
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('WEBGUN_AMOUNT_INVALID')
  const browser = await chromium.launch({ headless: true })
  try {
    const context = await browser.newContext({ acceptDownloads: false })
    context.setDefaultTimeout(15_000)
    const page = await context.newPage()
    await page.goto(loginUrl.href, { waitUntil: 'domcontentloaded', timeout: 30_000 })
    await page.locator('input[name="login.login"]:visible').first().fill(settings.username)
    await page.locator('input[name="login.password"]:visible').first().fill(settings.password)
    await page.getByText('Iniciar sesión', { exact: true }).filter({ visible: true }).first().click()
    await page.waitForURL(/\/ltcashier\/main\.php/, { timeout: 20_000 })
    await page.getByRole('link', { name: 'WebGun', exact: true }).filter({ visible: true }).first().click()
    const frame = await webgunFrame(page)
    await frame.locator('#create-user #amount-create').fill(String(amount))
    await beforeSubmit()
    await frame.locator('#create-user button[type="submit"]').click()
    const modal = frame.locator('.modal-content:visible').filter({ hasText: 'Crear Usuario' }).first()
    await modal.waitFor({ state: 'visible', timeout: 30_000 })
    const values = await modal.locator('.modal-item').evaluateAll(items => Object.fromEntries(items.flatMap(item => {
      const label = item.querySelector('b')?.textContent?.trim()
      const value = item.querySelector('.modal-item-value')?.textContent?.trim()
      return label && value ? [[label, value]] : []
    }))) as Record<string, string>
    const href = await modal.locator('.OperationSuccess__authUrl a').getAttribute('href')
    return parseRegistrationResult(values, href ?? '', amount, settings.accessOrigin)
  } finally {
    await browser.close()
  }
}
