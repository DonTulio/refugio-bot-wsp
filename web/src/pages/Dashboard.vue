<script setup lang="ts">
import { computed } from 'vue'
import Icon from '../components/Icon.vue'
import PageHeader from '../components/PageHeader.vue'
import StatusChip from '../components/StatusChip.vue'
import type { IconName } from '../icons'
import { displayName, money, operationStatus, store } from '../store'
import { kindLabel, phoneOf } from '../thread'

const status = computed(() => operationStatus(store.admin))
const count = (statuses: string[]) => store.requests.filter(item => statuses.includes(item.status)).length
const today = (value?: string) => !!value && new Date(value).toDateString() === new Date().toDateString()

type Kpi = { label: string; value: number; hint: string; icon: IconName; tone: string; to: string }
const kpis = computed<Kpi[]>(() => [
  { label: 'Por aprobar', value: count(['awaiting_approval']), hint: 'Esperan decisión de un administrador', icon: 'hourglass', tone: 'text-gold', to: '/solicitudes?estado=awaiting_approval' },
  { label: 'Por transferir', value: count(['awaiting_payout']), hint: 'Retiros descontados, falta la transferencia', icon: 'bank', tone: 'text-gold', to: '/solicitudes?estado=awaiting_payout' },
  { label: 'En revisión', value: count(['needs_review']), hint: 'El worker necesita que alguien revise', icon: 'warning', tone: 'text-ruby', to: '/solicitudes?estado=needs_review' },
  { label: 'En proceso', value: count(['approved', 'processing']), hint: 'Aprobadas, ejecutándose en la caja', icon: 'clock', tone: 'text-[#9cc8f5]', to: '/solicitudes?estado=processing' },
])
const clients = computed(() => store.contacts.filter(contact => !contact.isAdmin))
const withAccount = computed(() => clients.value.filter(contact => contact.webgunUser).length)
const todayRequests = computed(() => store.requests.filter(item => today(item.createdAt)))
const todayCompleted = computed(() => todayRequests.value.filter(item => ['completed', 'simulated'].includes(item.status)))
const attention = computed(() => store.requests
  .filter(item => ['awaiting_approval', 'needs_review', 'awaiting_payout'].includes(item.status)).slice(0, 6))
const recent = computed(() => store.requests.slice(0, 8))
const nameOf = (jid: string) => {
  const contact = store.contacts.find(item => item.jid === jid)
  return contact?.customerName || contact?.name || phoneOf(jid)
}
const when = (value?: string) => value ? new Date(value).toLocaleString('es-CL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : ''
</script>

<template>
  <PageHeader :title="`Hola, ${displayName()}`" description="Resumen de la operación del bot y de la caja.">
    <span class="chip px-3 py-1" :class="status.live ? 'bg-jade/15 text-[#8ff0c8]' : 'bg-gold/15 text-gold-soft'">{{ status.label }}</span>
  </PageHeader>

  <section aria-label="Indicadores" class="grid grid-cols-2 gap-3 md:gap-4 xl:grid-cols-4">
    <RouterLink v-for="kpi in kpis" :key="kpi.label" :to="kpi.to"
      class="card group p-4 transition md:p-5 duration-300 ease-out-soft hover:border-gold/40 hover:bg-surface">
      <div class="flex items-center justify-between">
        <p class="text-sm font-medium text-mist">{{ kpi.label }}</p>
        <Icon :name="kpi.icon" class="size-5" :class="kpi.tone" />
      </div>
      <p class="mt-2 text-3xl font-semibold md:mt-3 md:text-4xl">{{ kpi.value }}</p>
      <p class="mt-2 hidden text-xs text-white/50 sm:block">{{ kpi.hint }}</p>
    </RouterLink>
  </section>

  <section aria-label="Actividad" class="grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-3">
    <div class="card p-4 md:p-5">
      <p class="text-sm font-medium text-mist">Clientes</p>
      <p class="mt-3 text-3xl font-semibold">{{ clients.length }}</p>
      <p class="mt-2 text-xs text-white/50">{{ withAccount }} con cuenta</p>
    </div>
    <div class="card p-4 md:p-5">
      <p class="text-sm font-medium text-mist">Solicitudes de hoy</p>
      <p class="mt-3 text-3xl font-semibold">{{ todayRequests.length }}</p>
      <p class="mt-2 text-xs text-white/50">{{ todayCompleted.length }} {{ todayCompleted.length === 1 ? 'completada' : 'completadas' }}</p>
    </div>
    <div class="card col-span-2 p-4 md:p-5 lg:col-span-1">
      <p class="text-sm font-medium text-mist">Asistente</p>
      <p class="mt-3 text-xl font-semibold">{{ store.admin?.agentEnabled ? 'Modelo activo' : 'Solo reglas' }}</p>
      <p class="mt-2 text-xs text-white/50">{{ store.admin?.agentEnabled ? store.admin.model : 'Sin clave del modelo: interpreta con reglas locales' }}</p>
    </div>
  </section>

  <div class="grid gap-4 xl:grid-cols-2">
    <section class="card p-5" aria-labelledby="atencion">
      <div class="flex items-center justify-between">
        <h2 id="atencion" class="text-lg font-semibold">Requieren atención</h2>
        <RouterLink to="/solicitudes" class="text-sm text-gold hover:text-gold-soft">Ver todas</RouterLink>
      </div>
      <div v-if="!attention.length" class="mt-6 flex flex-col items-center gap-2 py-6 text-center">
        <Icon name="check-circle" class="size-8 text-jade" />
        <p class="text-sm text-mist">Todo al día: no hay solicitudes esperando acción.</p>
      </div>
      <ul v-else class="mt-4 flex flex-col divide-y divide-white/5">
        <li v-for="item in attention" :key="item.id">
          <RouterLink :to="`/chats/${encodeURIComponent(item.contactJid)}`" class="flex items-center gap-3 rounded-xl px-2 py-3 transition duration-200 ease-out-soft hover:bg-white/5">
            <div class="min-w-0 flex-1">
              <p class="truncate text-sm font-medium">{{ nameOf(item.contactJid) }}</p>
              <p class="text-xs text-mist">{{ kindLabel(item.kind) }} · {{ money(item.approvedAmount ?? item.requestedAmount) }} · {{ when(item.createdAt) }}</p>
            </div>
            <StatusChip :status="item.status" />
          </RouterLink>
        </li>
      </ul>
    </section>

    <section class="card p-5" aria-labelledby="recientes">
      <div class="flex items-center justify-between">
        <h2 id="recientes" class="text-lg font-semibold">Actividad reciente</h2>
        <RouterLink to="/auditoria" class="text-sm text-gold hover:text-gold-soft">Auditoría</RouterLink>
      </div>
      <p v-if="!recent.length" class="mt-6 py-6 text-center text-sm text-mist">Aún no hay solicitudes. Aparecerán cuando los clientes escriban al bot.</p>
      <ul v-else class="mt-4 flex flex-col divide-y divide-white/5">
        <li v-for="item in recent" :key="item.id" class="flex items-center gap-3 px-2 py-3">
          <span class="grid size-9 shrink-0 place-items-center rounded-xl bg-surface text-gold">
            <Icon :name="item.kind === 'registration' ? 'user-circle' : item.kind === 'recharge' ? 'coins' : 'bank'" class="size-5" />
          </span>
          <div class="min-w-0 flex-1">
            <p class="truncate text-sm font-medium">{{ kindLabel(item.kind) }}{{ item.origin === 'panel' ? ' desde el panel' : '' }} · {{ nameOf(item.contactJid) }}</p>
            <p class="text-xs text-mist">{{ money(item.approvedAmount ?? item.requestedAmount) }} · {{ when(item.createdAt) }}</p>
          </div>
          <StatusChip :status="item.status" />
        </li>
      </ul>
    </section>
  </div>
</template>
