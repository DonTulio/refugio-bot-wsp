<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '../components/Icon.vue'
import StatusChip from '../components/StatusChip.vue'
import RechargeModal from '../components/RechargeModal.vue'
import { act, money, post, store, type ContactRow } from '../store'
import { buildThread, isOpen, kindLabel, openRequestFor, phoneOf, sameDay,
  type IncomingRow, type OutgoingRow, type RequestSummary, type ThreadItem } from '../thread'

// Chats al estilo WhatsApp: lista de conversaciones a la izquierda y el historial a la derecha.
// En celular se ve una cosa a la vez: la lista o el chat abierto.
const route = useRoute()
const router = useRouter()
const selected = computed(() => typeof route.params.jid === 'string' && route.params.jid ? route.params.jid : null)
const search = ref('')
const thread = ref<ThreadItem[]>([])
type ContactRequest = RequestSummary & { id: string; createdAt: string }
type Profile = { name: string | null; customerName: string | null; createdAt: string; lastMessageAt: string
  webgunUser: string | null; accountCreatedAt: string | null; accessSentAt: string | null; isAdmin: boolean }
const contactRequests = ref<ContactRequest[]>([])
const profile = ref<Profile | null>(null)
const rechargeMode = ref({ live: false, available: false })
// En pantallas anchas el perfil se ve junto al chat; en las demás se abre encima.
const showProfile = ref(typeof window !== 'undefined' && window.matchMedia('(min-width: 1280px)').matches)
const recharging = ref(false)
const loadError = ref('')
const loading = ref(false)
const scroller = ref<HTMLElement | null>(null)

// El número del admin aparece aunque nunca haya escrito, para ver los avisos que recibe.
const adminJid = computed(() => store.admin?.whatsappJid ?? null)
const allContacts = computed<ContactRow[]>(() => {
  const list = store.contacts.map(contact => ({ ...contact, isAdmin: contact.isAdmin || contact.jid === adminJid.value }))
  if (adminJid.value && !list.some(contact => contact.jid === adminJid.value)) {
    list.unshift({ jid: adminJid.value, name: null, customerName: null, webgunUser: null, lastMessageAt: '', isAdmin: true })
  }
  return list
})
const filtered = computed(() => {
  const term = search.value.trim().toLocaleLowerCase('es')
  if (!term) return allContacts.value
  return allContacts.value.filter(contact => [contact.customerName, contact.name, phoneOf(contact.jid), contact.webgunUser]
    .some(value => value?.toLocaleLowerCase('es').includes(term)))
})
const current = computed(() => allContacts.value.find(contact => contact.jid === selected.value)
  ?? (selected.value ? { jid: selected.value, name: null, customerName: null, webgunUser: null, lastMessageAt: '', isAdmin: false } : null))

function title(contact: ContactRow) { return contact.isAdmin ? `${contact.name ?? 'Administrador'} (admin)` : contact.customerName || contact.name || phoneOf(contact.jid) }
function initials(contact: ContactRow) {
  const name = contact.isAdmin ? 'Admin' : contact.customerName || contact.name
  if (!name) return '#'
  return name.split(/\s+/).slice(0, 2).map(part => part.charAt(0).toLocaleUpperCase('es')).join('')
}
function time(date: Date) { return date.toLocaleTimeString('es-CL', { hour: '2-digit', minute: '2-digit' }) }
function day(date: Date) {
  const text = date.toLocaleDateString('es-CL', { weekday: 'long', day: 'numeric', month: 'long' })
  return text.charAt(0).toLocaleUpperCase('es') + text.slice(1)
}
function lastSeen(value: string) {
  if (!value) return ''
  const date = new Date(value)
  return sameDay(date, new Date()) ? time(date) : date.toLocaleDateString('es-CL', { day: '2-digit', month: '2-digit' })
}
function delivery(item: ThreadItem) {
  return item.direction === 'in' ? '' : { pending: 'pendiente', sending: 'enviando', sent: '✓', failed: 'falló' }[item.status] ?? item.status
}
function open(jid: string) { void router.push(`/chats/${encodeURIComponent(jid)}`) }
function date(value: string | null) {
  return value ? new Date(value).toLocaleDateString('es-CL', { day: 'numeric', month: 'short', year: 'numeric' }) : '—'
}
function dateTime(value: string | null) {
  return value ? new Date(value).toLocaleString('es-CL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'
}
const busyRequest = computed(() => contactRequests.value.find(request => isOpen(request.status)) ?? null)
const canRecharge = computed(() => !!current.value && !current.value.isAdmin && !profile.value?.isAdmin && rechargeMode.value.available)
const completedRecharges = computed(() => contactRequests.value.filter(request => request.kind === 'recharge' && ['completed', 'simulated'].includes(request.status)))
const rechargedTotal = computed(() => completedRecharges.value.reduce((sum, request) => sum + (request.approvedAmount ?? 0), 0))
function startRecharge() { recharging.value = true }
function rechargeDone() { recharging.value = false; void load(false) }


async function load(scrollToEnd: boolean) {
  const jid = selected.value
  if (!jid) return
  if (scrollToEnd) loading.value = true
  try {
    const response = await fetch(`/api/admin/conversations/${encodeURIComponent(jid)}`)
    if (!response.ok) throw new Error('No se pudo cargar la conversación')
    const data = await response.json() as { incoming: IncomingRow[]; outgoing: OutgoingRow[]; requests: ContactRequest[]
      contact: Profile | null; recharge: { live: boolean; available: boolean } }
    if (selected.value !== jid) return
    const box = scroller.value
    const nearEnd = !box || box.scrollHeight - box.scrollTop - box.clientHeight < 80
    const previous = thread.value.length
    thread.value = buildThread(data.incoming, data.outgoing)
    contactRequests.value = data.requests
    profile.value = data.contact
    rechargeMode.value = data.recharge
    loadError.value = ''
    if (scrollToEnd || (nearEnd && thread.value.length !== previous)) {
      await nextTick()
      if (scroller.value) scroller.value.scrollTop = scroller.value.scrollHeight
    }
  } catch (cause) { loadError.value = cause instanceof Error ? cause.message : 'Error de conexión' }
  finally { loading.value = false }
}
watch(selected, () => { thread.value = []; contactRequests.value = []; profile.value = null; void load(true) }, { immediate: true })
// Desde Contactos se llega con ?recargar=1: abre el perfil y la recarga apenas se sepa si está disponible.
watch([() => route.query.recargar, profile], ([flag]) => {
  if (flag !== '1' || !profile.value) return
  void router.replace({ query: {} })
  showProfile.value = true
  if (canRecharge.value && !busyRequest.value) recharging.value = true
}, { immediate: true })
watch(() => store.tick, () => { void load(false) })

function retry(id: number) { void act(() => post(`/api/admin/messages/${id}/retry`), 'Mensaje reencolado.') }
</script>

<template>
  <h1 class="sr-only">Chats</h1>
  <section class="card relative grid h-[calc(100dvh-7.5rem)] min-h-[32rem] overflow-hidden lg:h-[calc(100dvh-4rem)] md:grid-cols-[20rem_minmax(0,1fr)]"
    :class="current && showProfile ? 'xl:grid-cols-[18rem_minmax(0,1fr)_20rem]' : ''">
    <!-- Lista de conversaciones -->
    <aside class="min-h-0 flex-col border-white/10 md:flex md:border-r" :class="selected ? 'hidden' : 'flex'" aria-label="Conversaciones">
      <div class="border-b border-white/10 p-3">
        <label class="relative block">
          <span class="sr-only">Buscar conversación</span>
          <Icon name="magnifying-glass" class="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-mist" />
          <input v-model="search" type="search" placeholder="Buscar nombre, número o usuario" class="field pl-9" />
        </label>
      </div>
      <p v-if="!filtered.length" class="px-4 py-8 text-center text-sm text-mist">Sin conversaciones.</p>
      <ul class="flex-1 overflow-y-auto">
        <li v-for="contact in filtered" :key="contact.jid">
          <button type="button" class="flex w-full items-center gap-3 border-b border-white/5 px-3 py-3 text-left transition duration-200 ease-out-soft hover:bg-white/5"
            :class="contact.jid === selected ? 'bg-gold/10' : ''" :aria-current="contact.jid === selected ? 'true' : undefined" @click="open(contact.jid)">
            <span class="grid size-10 shrink-0 place-items-center rounded-full text-sm font-semibold" :class="contact.isAdmin ? 'bg-gold text-ink' : 'bg-raised text-white'">{{ initials(contact) }}</span>
            <span class="min-w-0 flex-1">
              <span class="flex items-center justify-between gap-2"><span class="truncate text-sm font-medium">{{ title(contact) }}</span><span class="shrink-0 text-xs text-mist">{{ lastSeen(contact.lastMessageAt) }}</span></span>
              <span class="mt-0.5 block truncate text-xs text-mist">{{ phoneOf(contact.jid) }}{{ contact.webgunUser ? ` · ${contact.webgunUser}` : contact.isAdmin ? '' : ' · sin cuenta' }}</span>
              <span v-if="openRequestFor(store.requests, contact.jid)" class="mt-1 flex items-center gap-1">
                <span class="text-xs text-white/60">{{ kindLabel(openRequestFor(store.requests, contact.jid)!.kind) }}</span>
                <StatusChip :status="openRequestFor(store.requests, contact.jid)!.status" />
              </span>
            </span>
          </button>
        </li>
      </ul>
    </aside>

    <!-- Conversación -->
    <div class="min-h-0 min-w-0 flex-col bg-ink/40 md:flex" :class="selected ? 'flex' : 'hidden'">
      <div v-if="!current" class="m-auto flex flex-col items-center gap-3 p-8 text-center">
        <Icon name="chats-circle" class="size-10 text-mist" />
        <p class="text-sm text-mist">Elige una conversación para ver el historial con el bot.</p>
      </div>
      <template v-else>
        <header class="flex items-center gap-3 border-b border-white/10 bg-navy px-4 py-3">
          <RouterLink to="/chats" class="btn-ghost size-9 p-0 md:hidden" aria-label="Volver a la lista"><Icon name="arrow-left" class="size-4" /></RouterLink>
          <span class="grid size-10 shrink-0 place-items-center rounded-full text-sm font-semibold" :class="current.isAdmin ? 'bg-gold text-ink' : 'bg-raised'">{{ initials(current) }}</span>
          <div class="min-w-0 flex-1">
            <p class="truncate font-semibold">{{ title(current) }}</p>
            <p class="truncate text-xs text-mist">{{ [phoneOf(current.jid), current.webgunUser ? `Usuario ${current.webgunUser}` : ''].filter(Boolean).join(' · ') }}</p>
          </div>
          <button v-if="canRecharge && !showProfile" type="button" class="btn-primary hidden px-3 sm:inline-flex" :disabled="!!busyRequest" @click="startRecharge">
            <Icon name="coins" class="size-4" />Recargar
          </button>
          <button type="button" class="btn-ghost size-9 shrink-0 p-0" :class="showProfile ? 'border-gold/40 text-gold' : ''"
            :aria-pressed="showProfile" aria-controls="perfil-contacto" aria-label="Perfil del contacto" @click="showProfile = !showProfile">
            <Icon name="identification-card" class="size-4" />
          </button>
        </header>
        <div v-if="contactRequests.length && !showProfile" class="flex gap-2 overflow-x-auto border-b border-white/10 bg-navy/60 px-4 py-2">
          <span v-for="request in contactRequests.slice(0, 6)" :key="request.code" class="flex shrink-0 items-center gap-2 rounded-xl bg-surface px-3 py-1 text-xs" :title="request.code">
            {{ kindLabel(request.kind) }} {{ money(request.approvedAmount ?? request.requestedAmount) }}<StatusChip :status="request.status" />
          </span>
        </div>
        <p v-if="loadError" role="alert" class="bg-ruby/15 px-4 py-2 text-sm text-[#ff8a90]">{{ loadError }}</p>
        <div ref="scroller" class="flex-1 overflow-y-auto px-4 py-4" aria-live="polite">
          <div v-if="loading" class="flex flex-col gap-3" aria-label="Cargando conversación">
            <div v-for="n in 4" :key="n" class="h-12 animate-pulse rounded-2xl bg-white/5" :class="n % 2 ? 'mr-auto w-2/3' : 'ml-auto w-1/2'"></div>
          </div>
          <p v-else-if="!thread.length" class="py-10 text-center text-sm text-mist">Sin mensajes todavía.</p>
          <template v-for="(item, index) in thread" :key="item.key">
            <p v-if="index === 0 || !sameDay(thread[index - 1].at, item.at)" class="py-3 text-center"><span class="rounded-full bg-navy px-3 py-1 text-xs text-mist">{{ day(item.at) }}</span></p>
            <div class="mb-2 flex" :class="item.direction === 'out' ? 'justify-end' : 'justify-start'">
              <div class="max-w-[80%] rounded-2xl px-3 py-2 text-sm" :class="item.direction === 'out'
                ? (item.status === 'failed' ? 'rounded-br-sm bg-ruby/20 text-[#ffc2c5]' : 'rounded-br-sm bg-[#1f6f54] text-white')
                : 'rounded-bl-sm bg-raised text-white'">
                <p v-if="item.mediaMime" class="mb-1 flex items-center gap-1 text-xs opacity-80"><Icon name="paperclip" class="size-3" />{{ item.mediaMime.startsWith('image/') ? 'Imagen' : 'Archivo' }}</p>
                <p v-if="item.text" class="whitespace-pre-wrap break-words">{{ item.text }}</p>
                <p class="mt-1 text-right text-[11px] opacity-70">{{ time(item.at) }}<span v-if="delivery(item)"> · {{ delivery(item) }}</span></p>
                <button v-if="item.status === 'failed' && item.outgoingId" type="button" :disabled="store.busy" class="btn-ghost mt-1 px-2 py-1 text-xs" @click="retry(item.outgoingId)">
                  <Icon name="arrow-clockwise" class="size-3" />Reintentar envío
                </button>
              </div>
            </div>
          </template>
        </div>
        <footer class="border-t border-white/10 bg-navy px-4 py-3 text-center text-xs text-mist">El bot atiende esta conversación. Las respuestas se envían por WhatsApp.</footer>
      </template>
    </div>

    <!-- Perfil del contacto: columna propia en pantallas anchas, panel encima del chat en las demás. -->
    <aside v-if="current && showProfile" id="perfil-contacto" aria-label="Perfil del contacto"
      class="absolute inset-y-0 right-0 z-10 flex w-full flex-col overflow-y-auto border-white/10 bg-navy shadow-2xl sm:w-80 sm:border-l xl:static xl:w-auto xl:shadow-none">
      <div class="flex items-center justify-between border-b border-white/10 px-4 py-3">
        <h2 class="font-semibold">Perfil</h2>
        <button type="button" class="btn-ghost size-9 p-0" aria-label="Cerrar perfil" @click="showProfile = false"><Icon name="x" class="size-4" /></button>
      </div>
      <div class="flex flex-col items-center gap-2 px-4 pt-6 pb-4 text-center">
        <span class="grid size-16 place-items-center rounded-full text-xl font-semibold" :class="current.isAdmin ? 'bg-gold text-ink' : 'bg-raised'">{{ initials(current) }}</span>
        <p class="font-semibold text-balance">{{ title(current) }}</p>
        <p class="text-sm text-mist">+{{ phoneOf(current.jid) }}</p>
        <p v-if="profile?.name && profile.name !== profile.customerName" class="text-xs text-mist">Perfil de WhatsApp: {{ profile.name }}</p>
      </div>

      <div v-if="!profile" class="flex flex-col gap-2 px-4" aria-label="Cargando perfil">
        <div v-for="n in 4" :key="n" class="h-10 animate-pulse rounded-xl bg-white/5"></div>
      </div>
      <template v-else>
        <div v-if="!current.isAdmin && !profile.isAdmin" class="px-4 pb-4">
          <button v-if="canRecharge" type="button" class="btn-primary w-full" :disabled="!!busyRequest" @click="startRecharge">
            <Icon name="coins" class="size-4" />Recargar saldo
          </button>
          <p v-if="canRecharge && busyRequest" class="mt-2 text-xs text-mist">Tiene una solicitud en curso ({{ kindLabel(busyRequest.kind).toLocaleLowerCase('es') }}). Resuélvela antes de recargar.</p>
          <p v-else-if="canRecharge" class="mt-2 text-xs text-mist">{{ rechargeMode.live ? 'Se carga en la caja real.' : 'Modo simulación: no se aplica en la plataforma.' }}</p>
          <p v-else class="rounded-xl bg-white/5 px-3 py-2 text-xs text-mist">Las recargas reales están desactivadas para este número.</p>
        </div>

        <dl class="mx-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-3 rounded-xl bg-surface px-4 py-4 text-sm">
          <dt class="text-mist">Usuario</dt><dd class="truncate text-right font-medium">{{ profile.webgunUser ?? 'Sin cuenta' }}</dd>
          <dt class="text-mist">Cuenta creada</dt><dd class="text-right">{{ date(profile.accountCreatedAt) }}</dd>
          <dt class="text-mist">Último enlace</dt><dd class="text-right">{{ dateTime(profile.accessSentAt) }}</dd>
          <dt class="text-mist">Cliente desde</dt><dd class="text-right">{{ date(profile.createdAt) }}</dd>
          <dt class="text-mist">Recargas</dt><dd class="text-right">{{ completedRecharges.length }} · {{ money(rechargedTotal) }}</dd>
        </dl>

        <section class="flex flex-col gap-2 px-4 py-4" aria-labelledby="perfil-solicitudes">
          <div class="flex items-center justify-between">
            <h3 id="perfil-solicitudes" class="text-sm font-medium">Solicitudes</h3>
            <RouterLink :to="{ path: '/auditoria', query: { numero: current.jid } }" class="text-xs text-gold hover:text-gold-soft">Auditoría</RouterLink>
          </div>
          <p v-if="!contactRequests.length" class="rounded-xl bg-white/5 px-3 py-4 text-center text-xs text-mist">Todavía no hay solicitudes.</p>
          <ul v-else class="flex flex-col gap-2">
            <li v-for="request in contactRequests.slice(0, 12)" :key="request.id" class="flex items-center justify-between gap-2 rounded-xl bg-surface px-3 py-2">
              <span class="min-w-0">
                <span class="block truncate text-sm">{{ kindLabel(request.kind) }} · {{ money(request.approvedAmount ?? request.requestedAmount) }}</span>
                <span class="block text-xs text-mist">{{ request.code }} · {{ dateTime(request.createdAt) }}</span>
              </span>
              <StatusChip :status="request.status" />
            </li>
          </ul>
        </section>
      </template>
    </aside>
  </section>
  <RechargeModal v-if="current" :open="recharging" :jid="current.jid" :name="title(current)" :webgun-user="profile?.webgunUser ?? current.webgunUser"
    :live="rechargeMode.live" @close="recharging = false" @done="rechargeDone" />
</template>
