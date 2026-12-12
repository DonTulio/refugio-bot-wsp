<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from '../components/Icon.vue'
import PageHeader from '../components/PageHeader.vue'
import StatusChip from '../components/StatusChip.vue'
import { money, store } from '../store'
import { isOpen, kindLabel, phoneOf, statusLabel } from '../thread'

const route = useRoute()
const router = useRouter()
const search = ref('')
const kind = ref('')
const status = ref(String(route.query.estado ?? ''))
watch(() => route.query.estado, value => { status.value = String(value ?? '') })
watch(status, value => { void router.replace({ query: value ? { estado: value } : {} }) })

const STATUSES = ['open', 'awaiting_approval', 'needs_review', 'awaiting_payout', 'processing', 'collecting', 'completed', 'rejected', 'cancelled', 'simulated']
const nameOf = (jid: string) => {
  const contact = store.contacts.find(item => item.jid === jid)
  return contact?.customerName || contact?.name || ''
}
const rows = computed(() => {
  const term = search.value.trim().toLocaleLowerCase('es')
  return store.requests.filter(item => {
    if (kind.value && item.kind !== kind.value) return false
    if (status.value === 'open' ? !isOpen(item.status)
      : status.value === 'processing' ? !['approved', 'processing'].includes(item.status)
      : status.value && item.status !== status.value) return false
    if (!term) return true
    return [item.code, phoneOf(item.contactJid), nameOf(item.contactJid)].some(value => value.toLocaleLowerCase('es').includes(term))
  })
})
const when = (value?: string) => value ? new Date(value).toLocaleString('es-CL', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''
</script>

<template>
  <PageHeader title="Solicitudes" description="Registros, recargas y retiros de los clientes. Se actualiza cada 5 segundos." />

  <section class="card p-4" aria-label="Filtros">
    <div class="grid gap-3 md:grid-cols-[minmax(0,1fr)_12rem_14rem]">
      <label class="relative">
        <span class="sr-only">Buscar</span>
        <Icon name="magnifying-glass" class="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-mist" />
        <input v-model="search" type="search" placeholder="Buscar por código, número o nombre" class="field pl-9" />
      </label>
      <label><span class="sr-only">Tipo</span>
        <select v-model="kind" class="field">
          <option value="">Todos los tipos</option>
          <option value="registration">Registro</option>
          <option value="recharge">Recarga</option>
          <option value="withdrawal">Retiro</option>
        </select>
      </label>
      <label><span class="sr-only">Estado</span>
        <select v-model="status" class="field">
          <option value="">Todos los estados</option>
          <option v-for="value in STATUSES" :key="value" :value="value">{{ value === 'open' ? 'Abiertas' : value === 'processing' ? 'En proceso' : statusLabel(value) }}</option>
        </select>
      </label>
    </div>
  </section>

  <section class="card overflow-hidden" aria-label="Listado de solicitudes">
    <div v-if="!rows.length" class="flex flex-col items-center gap-2 px-6 py-16 text-center">
      <Icon name="funnel" class="size-8 text-mist" />
      <p class="text-sm text-mist">{{ store.requests.length ? 'Ninguna solicitud coincide con los filtros.' : 'Aún no hay solicitudes.' }}</p>
    </div>
    <ul v-else class="divide-y divide-white/5 md:hidden">
      <li v-for="item in rows" :key="item.id">
        <RouterLink :to="`/chats/${encodeURIComponent(item.contactJid)}`" class="flex flex-col gap-2 px-4 py-4 transition duration-200 ease-out-soft hover:bg-white/5">
          <span class="flex items-center justify-between gap-2"><span class="truncate font-medium">{{ nameOf(item.contactJid) || phoneOf(item.contactJid) }}</span><StatusChip :status="item.status" /></span>
          <span class="flex items-center justify-between gap-2 text-sm"><span>{{ kindLabel(item.kind) }}<span v-if="item.origin === 'panel'" class="text-mist"> (panel)</span> · {{ money(item.approvedAmount ?? item.requestedAmount) }}</span><span class="font-mono text-xs text-mist">{{ item.code }}</span></span>
          <span class="text-xs text-mist">{{ when(item.createdAt) }}{{ item.hasProof ? ' · con comprobante' : '' }}</span>
        </RouterLink>
      </li>
    </ul>
    <div v-if="rows.length" class="relative hidden overflow-x-auto md:block">
      <table class="table-base min-w-[860px]">
        <thead><tr><th>Fecha</th><th>Código</th><th>Tipo</th><th>Cliente</th><th>Monto</th><th>Estado</th><th>Comprobante</th><th>Destino</th><th><span class="sr-only">Acciones</span></th></tr></thead>
        <tbody>
          <tr v-for="item in rows" :key="item.id">
            <td class="whitespace-nowrap text-mist">{{ when(item.createdAt) }}</td>
            <td class="font-mono text-xs font-semibold">{{ item.code }}</td>
            <td>{{ kindLabel(item.kind) }}<p v-if="item.origin === 'panel'" class="text-xs text-mist">Desde el panel</p></td>
            <td><p class="font-medium">{{ nameOf(item.contactJid) || phoneOf(item.contactJid) }}</p><p v-if="nameOf(item.contactJid)" class="text-xs text-mist">{{ phoneOf(item.contactJid) }}</p></td>
            <td class="whitespace-nowrap">{{ money(item.approvedAmount ?? item.requestedAmount) }}</td>
            <td><StatusChip :status="item.status" /></td>
            <td>{{ item.hasProof ? 'Sí' : '—' }}</td>
            <td>
              <details v-if="item.kind === 'withdrawal' && item.summary" class="max-w-xs">
                <summary class="cursor-pointer text-gold hover:text-gold-soft">Ver datos</summary>
                <p class="mt-2 whitespace-pre-wrap break-words text-xs text-white/80">{{ item.summary }}</p>
              </details>
              <span v-else class="text-mist">—</span>
            </td>
            <td class="text-right">
              <RouterLink :to="`/chats/${encodeURIComponent(item.contactJid)}`" class="btn-ghost px-2 py-1 text-xs" :aria-label="`Abrir chat de ${phoneOf(item.contactJid)}`">
                <Icon name="chats-circle" class="size-4" />Chat
              </RouterLink>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
