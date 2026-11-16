<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'

type Session = { username: string; csrfToken: string }
type AdminInfo = { whatsappJid: string | null; whatsappMode: string; webgunRegistrationMode: string; webgunRegistrationRestricted: boolean; webgunRechargeMode: string; webgunRechargeRestricted: boolean; webgunWithdrawalMode: string; webgunWithdrawalRestricted: boolean; agentEnabled: boolean; model: string }
type RequestRow = { id: string; code: string; contactJid: string; kind: string; status: string; requestedAmount: number | null; approvedAmount: number | null; hasProof: number; summary: string | null }
type MessageRow = { id: number; recipientJid: string; body: string; status: string; mediaMime: string | null }
type ContactRow = { jid: string; name: string | null; webgunUser: string | null; lastMessageAt: string }
const session = ref<Session | null>(null)
const admin = ref<AdminInfo | null>(null)
const requests = ref<RequestRow[]>([])
const messages = ref<MessageRow[]>([])
const contacts = ref<ContactRow[]>([])
const transferInstructions = ref('')
const username = ref(''), password = ref(''), phone = ref(''), sender = ref(''), messageText = ref('')
const file = ref<File | null>(null)
const error = ref(''), notice = ref(''), busy = ref(false), loading = ref(true)
let refreshTimer: ReturnType<typeof setInterval> | undefined

async function refresh() {
  if (!session.value) return
  try {
    const [meResponse, requestsResponse, messagesResponse, contactsResponse, settingsResponse] = await Promise.all([
      fetch('/api/admin/me'), fetch('/api/admin/requests'), fetch('/api/admin/messages'), fetch('/api/admin/contacts'),
      fetch('/api/admin/settings/recharge')])
    if (!meResponse.ok || !requestsResponse.ok || !messagesResponse.ok || !contactsResponse.ok || !settingsResponse.ok) throw new Error('No se pudo actualizar el panel')
    admin.value = await meResponse.json() as AdminInfo
    if (document.activeElement?.id !== 'admin-phone') phone.value = admin.value.whatsappJid ?? ''
    requests.value = (await requestsResponse.json() as { requests: RequestRow[] }).requests
    messages.value = (await messagesResponse.json() as { messages: MessageRow[] }).messages
    contacts.value = (await contactsResponse.json() as { contacts: ContactRow[] }).contacts
    const settings = await settingsResponse.json() as { instructions: string }
    if (document.activeElement?.id !== 'transfer-instructions') transferInstructions.value = settings.instructions
  } catch (cause) { error.value = cause instanceof Error ? cause.message : 'Error de conexión' }
}
onMounted(async () => {
  try { const response = await fetch('/api/auth/session'); if (response.ok) { session.value = await response.json() as Session; await refresh() } }
  catch { error.value = 'No se pudo conectar con el servidor.' }
  finally { loading.value = false }
  refreshTimer = setInterval(() => { void refresh() }, 5000)
})
onUnmounted(() => { if (refreshTimer) clearInterval(refreshTimer) })

async function post(path: string, body: object) {
  const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': session.value?.csrfToken ?? '' }, body: JSON.stringify(body) })
  const result = await response.json() as { error?: string }
  if (!response.ok) throw new Error(result.error ?? 'No se pudo completar la acción')
  return result
}
async function login() {
  busy.value = true; error.value = ''
  try {
    const response = await fetch('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: username.value, password: password.value }) })
    const result = await response.json() as Session & { error?: string }
    if (!response.ok) throw new Error(result.error ?? 'No se pudo iniciar sesión')
    session.value = result; password.value = ''; await refresh()
  } catch (cause) { error.value = cause instanceof Error ? cause.message : 'Error de conexión' }
  finally { busy.value = false }
}
async function savePhone() {
  busy.value = true; error.value = ''; notice.value = ''
  try { await post('/api/admin/me/whatsapp', { phone: phone.value }); notice.value = 'Número guardado.'; await refresh() }
  catch (cause) { error.value = cause instanceof Error ? cause.message : 'Error de conexión' }
  finally { busy.value = false }
}
async function saveTransferInstructions() {
  busy.value = true; error.value = ''; notice.value = ''
  try { await post('/api/admin/settings/recharge', { instructions: transferInstructions.value }); notice.value = 'Datos de transferencia guardados.'; await refresh() }
  catch (cause) { error.value = cause instanceof Error ? cause.message : 'Error de conexión' }
  finally { busy.value = false }
}
async function simulate() {
  busy.value = true; error.value = ''; notice.value = ''
  try {
    let mediaData: string | undefined, mediaMime: string | undefined
    if (file.value) {
      if (file.value.size > 2_000_000) throw new Error('El comprobante de prueba debe pesar menos de 2 MB')
      mediaMime = file.value.type
      mediaData = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
        reader.onerror = () => reject(new Error('No se pudo leer el archivo'))
        reader.readAsDataURL(file.value!)
      })
    }
    await post('/api/admin/simulate', { sender: sender.value, text: messageText.value, mediaData, mediaMime })
    notice.value = 'Mensaje procesado.'; messageText.value = ''; file.value = null; await refresh()
  } catch (cause) { error.value = cause instanceof Error ? cause.message : 'Error de conexión' }
  finally { busy.value = false }
}
async function retryMessage(id: number) {
  busy.value = true; error.value = ''; notice.value = ''
  try { await post(`/api/admin/messages/${id}/retry`, {}); notice.value = 'Mensaje reencolado.'; await refresh() }
  catch (cause) { error.value = cause instanceof Error ? cause.message : 'Error de conexión' }
  finally { busy.value = false }
}
async function logout() {
  busy.value = true
  try { await post('/api/auth/logout', {}); session.value = null; admin.value = null; requests.value = []; messages.value = []; contacts.value = [] }
  catch (cause) { error.value = cause instanceof Error ? cause.message : 'Error de conexión' }
  finally { busy.value = false }
}
function money(value: number | null) { return value === null ? 'Por confirmar' : `$${value.toLocaleString('es-CL')}` }
function operationStatus() {
  if (admin.value?.webgunWithdrawalMode === 'live') return admin.value.webgunWithdrawalRestricted ? 'Retiro Webgun limitado' : 'Retiro Webgun activo'
  if (admin.value?.webgunRechargeMode === 'live') return admin.value.webgunRechargeRestricted ? 'Recarga Webgun limitada' : 'Recarga Webgun activa'
  if (admin.value?.webgunRegistrationMode === 'live') return admin.value.webgunRegistrationRestricted ? 'Registro Webgun limitado' : 'Registro Webgun activo'
  return 'Operaciones simuladas'
}
function operationDescription() {
  if (admin.value?.whatsappMode === 'mock') return 'Prueba local: no se envían mensajes reales.'
  if (admin.value?.webgunWithdrawalMode === 'live') return 'Retiros reales: confirmación del cliente, descuento WebGun y transferencia pendiente del administrador.'
  if (admin.value?.webgunRechargeMode === 'live') return 'Recargas reales tras aprobación; retiros siguen simulados.'
  if (admin.value?.webgunRegistrationMode === 'live') return 'Registros reales tras aprobación; recargas y retiros siguen simulados.'
  return 'WhatsApp conectado; las operaciones siguen simuladas.'
}
</script>

<template>
  <main class="min-h-screen bg-slate-50 text-slate-900">
    <header class="border-b border-slate-200 bg-white"><div class="mx-auto flex max-w-6xl items-center justify-between px-6 py-5"><div><p class="text-xs font-semibold uppercase tracking-[0.2em] text-teal-700">Entretenimiento Refugio</p><h1 class="text-xl font-semibold">Administración</h1></div><span class="rounded-full bg-amber-50 px-3 py-1 text-xs font-semibold text-amber-800">{{ operationStatus() }}</span></div></header>
    <div v-if="loading" class="mx-auto max-w-6xl px-6 py-12">Cargando…</div>
    <div v-else-if="!session" class="mx-auto max-w-md px-6 py-16"><form class="rounded-2xl border border-slate-200 bg-white p-8 shadow-sm" @submit.prevent="login"><h2 class="text-2xl font-semibold">Ingresar</h2><label class="mt-6 block text-sm" for="username">Usuario</label><input id="username" v-model="username" required autocomplete="username" class="mt-2 w-full rounded-lg border border-slate-300 p-2" /><label class="mt-4 block text-sm" for="password">Contraseña</label><input id="password" v-model="password" required type="password" autocomplete="current-password" class="mt-2 w-full rounded-lg border border-slate-300 p-2" /><p v-if="error" role="alert" class="mt-4 text-sm text-red-700">{{ error }}</p><button :disabled="busy" class="mt-6 w-full rounded-lg bg-teal-700 p-2 font-semibold text-white disabled:opacity-50">Ingresar</button></form></div>
    <div v-else class="mx-auto max-w-6xl space-y-7 px-6 py-10">
      <div class="flex flex-wrap items-start justify-between gap-4"><div><h2 class="text-2xl font-semibold">Hola, {{ session.username }}</h2><p class="mt-1 text-sm text-slate-600">{{ operationDescription() }}</p></div><button :disabled="busy" class="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm" @click="logout">Cerrar sesión</button></div>
      <p v-if="error" role="alert" class="rounded-lg bg-red-50 p-3 text-sm text-red-700">{{ error }}</p><p v-if="notice" role="status" class="rounded-lg bg-teal-50 p-3 text-sm text-teal-800">{{ notice }}</p>
      <section class="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"><h3 class="text-lg font-semibold">Mi WhatsApp de administrador</h3><p class="mt-1 text-sm text-slate-600">Número con código de país, sin + ni espacios. Agente: {{ admin?.agentEnabled ? admin.model : 'sin clave; interpretación básica local' }}.</p><form class="mt-4 flex flex-wrap gap-3" @submit.prevent="savePhone"><input id="admin-phone" v-model="phone" required placeholder="56912345678" class="min-w-60 flex-1 rounded-lg border border-slate-300 p-2" /><button :disabled="busy" class="rounded-lg bg-teal-700 px-4 py-2 text-white disabled:opacity-50">Guardar número</button></form></section>
      <section class="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"><h3 class="text-lg font-semibold">Datos de transferencia para recargas</h3><p class="mt-1 text-sm text-slate-600">El bot enviará este texto al cliente antes de pedir el comprobante. Si está vacío, no abrirá nuevas solicitudes de recarga.</p><form class="mt-4 space-y-3" @submit.prevent="saveTransferInstructions"><textarea id="transfer-instructions" v-model="transferInstructions" maxlength="2000" rows="6" placeholder="Titular, RUT, banco, tipo y número de cuenta…" class="w-full rounded-lg border border-slate-300 p-3 text-sm"></textarea><button :disabled="busy" class="rounded-lg bg-teal-700 px-4 py-2 text-white disabled:opacity-50">Guardar datos de transferencia</button></form></section>
      <section v-if="admin?.whatsappMode === 'mock'" class="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"><h3 class="text-lg font-semibold">Simular mensaje entrante</h3><p class="mt-1 text-sm text-slate-600">Usa un número de cliente. Para decidir, usa tu número de administrador y escribe «sí R…» o «rechazo R…: motivo».</p><form class="mt-4 grid gap-3 md:grid-cols-[220px_1fr_auto]" @submit.prevent="simulate"><input v-model="sender" required placeholder="Número remitente" class="rounded-lg border border-slate-300 p-2" /><input v-model="messageText" placeholder="Mensaje" class="rounded-lg border border-slate-300 p-2" /><button :disabled="busy" class="rounded-lg bg-teal-700 px-4 py-2 text-white disabled:opacity-50">Enviar prueba</button><label class="text-sm text-slate-600 md:col-span-3">Comprobante opcional: <input type="file" accept="image/*,application/pdf" @change="file = ($event.target as HTMLInputElement).files?.[0] ?? null" /></label></form></section>
      <section class="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"><h3 class="text-lg font-semibold">Solicitudes</h3><p v-if="!requests.length" class="mt-4 text-sm text-slate-500">Aún no hay solicitudes.</p><div v-else class="mt-4 overflow-x-auto"><table class="w-full min-w-[750px] text-left text-sm"><thead><tr class="border-b text-slate-500"><th class="py-2">Código</th><th>Tipo</th><th>Cliente</th><th>Monto</th><th>Estado</th><th>Comprobante</th><th>Destino</th></tr></thead><tbody><tr v-for="item in requests" :key="item.id" class="border-b border-slate-100"><td class="py-3 font-mono font-semibold">{{ item.code }}</td><td>{{ item.kind }}</td><td>{{ item.contactJid }}</td><td>{{ money(item.approvedAmount ?? item.requestedAmount) }}</td><td>{{ item.status }}</td><td>{{ item.hasProof ? 'Sí' : '—' }}</td><td><details v-if="item.kind === 'withdrawal' && item.summary"><summary class="cursor-pointer">Ver datos</summary><p class="mt-2 max-w-xs whitespace-pre-wrap break-words">{{ item.summary }}</p></details><span v-else>—</span></td></tr></tbody></table></div></section>
      <section class="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"><h3 class="text-lg font-semibold">Contactos de WhatsApp</h3><p v-if="!contacts.length" class="mt-3 text-sm text-slate-500">Aún no hay contactos.</p><div v-else class="mt-3 flex flex-wrap gap-2"><span v-for="item in contacts" :key="item.jid" class="rounded-full bg-slate-100 px-3 py-1 text-sm">{{ item.name || item.jid }}{{ item.webgunUser ? ` · Webgun ${item.webgunUser}` : ' · sin cuenta Webgun vinculada' }}</span></div></section>
      <section class="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm"><h3 class="text-lg font-semibold">{{ admin?.whatsappMode === 'mock' ? 'Mensajes simulados' : 'Mensajes salientes' }}</h3><div class="mt-4 max-h-96 space-y-3 overflow-y-auto"><p v-if="!messages.length" class="text-sm text-slate-500">Aún no hay mensajes.</p><article v-for="item in messages" :key="item.id" class="rounded-lg bg-slate-50 p-3 text-sm"><p class="font-semibold">Para {{ item.recipientJid }} · {{ item.status }}{{ item.mediaMime ? ' · archivo adjunto' : '' }}</p><p class="mt-1 whitespace-pre-wrap text-slate-600">{{ item.body }}</p><button v-if="item.status === 'failed'" :disabled="busy" class="mt-2 rounded border border-slate-300 bg-white px-3 py-1 text-xs disabled:opacity-50" @click="retryMessage(item.id)">Reintentar envío</button></article></div></section>
    </div>
  </main>
</template>
