<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { buildThread, isOpen, kindLabel, openRequestFor, phoneOf, sameDay, statusLabel,
  type IncomingRow, type OutgoingRow, type RequestSummary, type ThreadItem } from './thread'

type ContactRow = { jid: string; name: string | null; customerName?: string | null; webgunUser: string | null; lastMessageAt: string; isAdmin?: boolean }

const props = defineProps<{ contacts: ContactRow[]; requests: RequestSummary[]; tick: number; adminJid: string | null; busy: boolean }>()
const emit = defineEmits<{ select: [jid: string]; retry: [id: number] }>()

const selected = ref<string | null>(null)
const search = ref('')
const thread = ref<ThreadItem[]>([])
const contactRequests = ref<RequestSummary[]>([])
const loadError = ref('')
const scroller = ref<HTMLElement | null>(null)

// El número del admin aparece aunque nunca haya escrito, para ver los avisos que recibe.
const allContacts = computed<ContactRow[]>(() => {
  const list = props.contacts.map(contact => ({ ...contact, isAdmin: contact.isAdmin || contact.jid === props.adminJid }))
  if (props.adminJid && !list.some(contact => contact.jid === props.adminJid)) {
    list.unshift({ jid: props.adminJid, name: null, webgunUser: null, lastMessageAt: '', isAdmin: true })
  }
  return list
})
const filtered = computed(() => {
  const term = search.value.trim().toLocaleLowerCase('es')
  if (!term) return allContacts.value
  return allContacts.value.filter(contact => [contact.customerName, contact.name, contact.jid, contact.webgunUser]
    .some(value => value?.toLocaleLowerCase('es').includes(term)))
})
const current = computed(() => allContacts.value.find(contact => contact.jid === selected.value))

function title(contact: ContactRow) { return contact.isAdmin ? `${contact.name ?? 'Administrador'} (admin)` : contact.customerName || contact.name || phoneOf(contact.jid) }
function money(value: number | null) { return value === null ? 'sin monto' : `$${value.toLocaleString('es-CL')}` }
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
function select(jid: string) {
  selected.value = jid
  emit('select', jid)
}

async function load(scrollToEnd: boolean) {
  if (!selected.value) return
  const jid = selected.value
  try {
    const response = await fetch(`/api/admin/conversations/${encodeURIComponent(jid)}`)
    if (!response.ok) throw new Error('No se pudo cargar la conversación')
    const data = await response.json() as { incoming: IncomingRow[]; outgoing: OutgoingRow[]; requests: RequestSummary[] }
    if (selected.value !== jid) return
    const box = scroller.value
    const nearEnd = !box || box.scrollHeight - box.scrollTop - box.clientHeight < 80
    const previous = thread.value.length
    thread.value = buildThread(data.incoming, data.outgoing)
    contactRequests.value = data.requests
    loadError.value = ''
    if (scrollToEnd || (nearEnd && thread.value.length !== previous)) {
      await nextTick()
      if (scroller.value) scroller.value.scrollTop = scroller.value.scrollHeight
    }
  } catch (cause) { loadError.value = cause instanceof Error ? cause.message : 'Error de conexión' }
}
watch(selected, () => { thread.value = []; contactRequests.value = []; void load(true) })
watch(() => props.tick, () => { void load(false) })
</script>

<template>
  <section class="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
    <div class="border-b border-slate-200 px-6 py-4"><h3 class="text-lg font-semibold">Conversaciones</h3><p class="text-sm text-slate-600">Historial por número: lo que escribe cada persona y lo que responde el bot.</p></div>
    <div class="grid md:h-[640px] md:grid-cols-[300px_1fr]">
      <aside class="flex min-h-0 flex-col border-b border-slate-200 md:border-b-0 md:border-r">
        <div class="p-3"><input v-model="search" type="search" placeholder="Buscar nombre, número o usuario" class="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" /></div>
        <p v-if="!filtered.length" class="px-4 py-6 text-sm text-slate-500">Sin contactos.</p>
        <ul class="max-h-72 flex-1 overflow-y-auto md:max-h-none">
          <li v-for="contact in filtered" :key="contact.jid">
            <button type="button" class="w-full border-b border-slate-100 px-4 py-3 text-left hover:bg-slate-50" :class="contact.jid === selected ? 'bg-teal-50 hover:bg-teal-50' : ''" @click="select(contact.jid)">
              <span class="flex items-center justify-between gap-2"><span class="truncate font-medium">{{ title(contact) }}</span><span class="shrink-0 text-xs text-slate-500">{{ lastSeen(contact.lastMessageAt) }}</span></span>
              <span class="mt-0.5 block truncate text-xs text-slate-500">{{ phoneOf(contact.jid) }}{{ contact.webgunUser ? ` · ${contact.webgunUser}` : contact.isAdmin ? '' : ' · sin cuenta' }}</span>
              <span v-if="openRequestFor(requests, contact.jid)" class="mt-1 inline-block rounded-full bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-800">{{ kindLabel(openRequestFor(requests, contact.jid)!.kind) }}: {{ statusLabel(openRequestFor(requests, contact.jid)!.status) }}</span>
            </button>
          </li>
        </ul>
      </aside>
      <div class="flex min-h-[420px] min-w-0 flex-col bg-slate-50">
        <div v-if="!current" class="m-auto p-8 text-sm text-slate-500">Elige un contacto para ver su conversación.</div>
        <template v-else>
          <header class="border-b border-slate-200 bg-white px-5 py-3">
            <p class="font-semibold">{{ title(current) }}</p>
            <p v-if="title(current) !== phoneOf(current.jid) || current.webgunUser" class="text-xs text-slate-500">{{ [title(current) !== phoneOf(current.jid) ? phoneOf(current.jid) : '', current.webgunUser ? `Usuario WebGun: ${current.webgunUser}` : ''].filter(Boolean).join(' · ') }}</p>
            <div v-if="contactRequests.length" class="mt-2 flex flex-wrap gap-1.5">
              <span v-for="request in contactRequests.slice(0, 6)" :key="request.code" class="rounded-full px-2 py-0.5 text-xs" :class="isOpen(request.status) ? 'bg-amber-50 text-amber-800' : 'bg-slate-100 text-slate-600'" :title="request.code">{{ kindLabel(request.kind) }} {{ money(request.approvedAmount ?? request.requestedAmount) }} · {{ statusLabel(request.status) }}</span>
            </div>
          </header>
          <p v-if="loadError" role="alert" class="bg-red-50 px-5 py-2 text-sm text-red-700">{{ loadError }}</p>
          <div ref="scroller" class="flex-1 space-y-2 overflow-y-auto px-5 py-4">
            <p v-if="!thread.length" class="py-8 text-center text-sm text-slate-500">Sin mensajes todavía.</p>
            <template v-for="(item, index) in thread" :key="item.key">
              <p v-if="index === 0 || !sameDay(thread[index - 1].at, item.at)" class="py-2 text-center text-xs font-medium text-slate-500">{{ day(item.at) }}</p>
              <div class="flex" :class="item.direction === 'out' ? 'justify-end' : 'justify-start'">
                <div class="max-w-[80%] rounded-2xl px-3 py-2 text-sm shadow-sm" :class="item.direction === 'out' ? (item.status === 'failed' ? 'rounded-br-sm bg-red-50 text-red-900' : 'rounded-br-sm bg-teal-700 text-white') : 'rounded-bl-sm bg-white text-slate-800'">
                  <p v-if="item.mediaMime" class="mb-1 text-xs opacity-80">📎 {{ item.mediaMime.startsWith('image/') ? 'Imagen' : 'Archivo' }}</p>
                  <p v-if="item.text" class="whitespace-pre-wrap break-words">{{ item.text }}</p>
                  <p class="mt-1 text-right text-[11px] opacity-70">{{ time(item.at) }}<span v-if="delivery(item)"> · {{ delivery(item) }}</span></p>
                  <button v-if="item.status === 'failed' && item.outgoingId" :disabled="busy" class="mt-1 rounded border border-red-300 bg-white px-2 py-0.5 text-xs text-red-800 disabled:opacity-50" @click="emit('retry', item.outgoingId)">Reintentar envío</button>
                </div>
              </div>
            </template>
          </div>
        </template>
      </div>
    </div>
  </section>
</template>
