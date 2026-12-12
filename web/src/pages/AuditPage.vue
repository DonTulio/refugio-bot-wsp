<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { actionLabel, adminEventLabel, eventSummary, outcomeLabel, stageLabel, when, who,
  type AdminAuditRow, type AgentLogRow, type RequestEventRow } from '../audit'
import Icon from '../components/Icon.vue'
import PageHeader from '../components/PageHeader.vue'
import { store } from '../store'
import { phoneOf } from '../thread'

// Seguimiento: línea de tiempo de solicitudes, interpretaciones del modelo y acciones del panel.
const route = useRoute()
const router = useRouter()
const jid = computed(() => typeof route.query.numero === 'string' && route.query.numero ? route.query.numero : null)
const tab = ref<'events' | 'agent' | 'audit'>('events')
const events = ref<RequestEventRow[]>([])
const agent = ref<AgentLogRow[]>([])
const audit = ref<AdminAuditRow[]>([])
const loadError = ref('')
const loaded = ref(false)

async function load() {
  try {
    const query = jid.value ? `?jid=${encodeURIComponent(jid.value)}` : ''
    const response = await fetch(`/api/admin/audit${query}`)
    if (!response.ok) throw new Error('No se pudo cargar la auditoría')
    const body = await response.json() as { events: RequestEventRow[]; agent: AgentLogRow[]; audit: AdminAuditRow[] }
    events.value = body.events; agent.value = body.agent; audit.value = body.audit
    loadError.value = ''
  } catch (cause) { loadError.value = cause instanceof Error ? cause.message : 'Error de conexión' }
  finally { loaded.value = true }
}
watch(() => [store.tick, jid.value], () => { void load() }, { immediate: true })
watch(jid, value => { if (value && tab.value === 'audit') tab.value = 'events' })

const contactOptions = computed(() => store.contacts.filter(contact => !contact.isAdmin))
function filterBy(value: string) { void router.replace({ query: value ? { numero: value } : {} }) }
const tabs = computed(() => [
  { id: 'events' as const, label: 'Solicitudes', count: events.value.length },
  { id: 'agent' as const, label: 'Modelo', count: agent.value.length },
  ...(jid.value ? [] : [{ id: 'audit' as const, label: 'Panel', count: audit.value.length }]),
])
const outcomeClass = (outcome: string) => outcome === 'error' ? 'bg-ruby/20 text-[#ff8a90]'
  : outcome === 'fallback' ? 'bg-gold/15 text-gold-soft' : 'bg-jade/15 text-[#8ff0c8]'
</script>

<template>
  <PageHeader title="Auditoría" description="Qué pasó con cada solicitud, cómo interpretó el modelo cada mensaje y qué hizo cada usuario en el panel.">
    <label><span class="sr-only">Filtrar por cliente</span>
      <select class="field min-w-56" :value="jid ?? ''" @change="filterBy(($event.target as HTMLSelectElement).value)">
        <option value="">Todos los clientes</option>
        <option v-for="contact in contactOptions" :key="contact.jid" :value="contact.jid">{{ contact.customerName || contact.name || phoneOf(contact.jid) }} · {{ phoneOf(contact.jid) }}</option>
      </select>
    </label>
  </PageHeader>

  <div role="tablist" aria-label="Tipo de registro" class="flex gap-1 rounded-2xl border border-white/10 bg-navy p-1 sm:w-fit">
    <button v-for="item in tabs" :key="item.id" role="tab" type="button" :aria-selected="tab === item.id"
      class="flex-1 rounded-xl px-4 py-2 text-sm font-medium transition duration-300 ease-out-soft sm:flex-none"
      :class="tab === item.id ? 'bg-gold text-ink' : 'text-white/70 hover:bg-white/5'" @click="tab = item.id">
      {{ item.label }} <span class="opacity-70">({{ item.count }})</span>
    </button>
  </div>
  <p v-if="loadError" role="alert" class="text-sm text-[#ff8a90]">{{ loadError }}</p>

  <section class="card overflow-hidden">
    <div v-if="!loaded" class="flex flex-col gap-2 p-4">
      <div v-for="n in 5" :key="n" class="h-10 animate-pulse rounded-xl bg-white/5"></div>
    </div>
    <div v-else-if="tab === 'events'" class="max-h-[70dvh] overflow-auto">
      <p v-if="!events.length" class="flex flex-col items-center gap-2 px-6 py-16 text-center text-sm text-mist"><Icon name="scroll" class="size-8" />Sin eventos todavía.</p>
      <table v-else class="table-base min-w-[860px]">
        <thead class="sticky top-0 bg-navy"><tr><th>Fecha</th><th>Solicitud</th><th>Qué pasó</th><th>Quién</th><th>Monto</th><th>Detalle</th></tr></thead>
        <tbody>
          <tr v-for="row in events" :key="row.id">
            <td class="whitespace-nowrap text-mist">{{ when(row.createdAt) }}</td>
            <td class="font-mono text-xs">{{ row.requestCode ?? '—' }}</td>
            <td>{{ eventSummary(row) }}</td>
            <td>{{ who(row) }}</td>
            <td class="whitespace-nowrap">{{ row.amount === null ? '—' : `$${row.amount.toLocaleString('es-CL')}` }}</td>
            <td class="max-w-xs break-words text-white/70">{{ row.detail ?? '' }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-else-if="tab === 'agent'" class="max-h-[70dvh] overflow-auto">
      <p v-if="!agent.length" class="flex flex-col items-center gap-2 px-6 py-16 text-center text-sm text-mist"><Icon name="scroll" class="size-8" />Sin interpretaciones del modelo todavía.</p>
      <table v-else class="table-base min-w-[860px]">
        <thead class="sticky top-0 bg-navy"><tr><th>Fecha</th><th>Número</th><th>Etapa</th><th>Interpretó</th><th>Resultado</th><th>Motivo</th><th>Tiempo</th></tr></thead>
        <tbody>
          <tr v-for="row in agent" :key="row.id">
            <td class="whitespace-nowrap text-mist">{{ when(row.createdAt) }}</td>
            <td>{{ row.contactJid ? phoneOf(row.contactJid) : '—' }}</td>
            <td>{{ stageLabel(row.stage) }}</td>
            <td>{{ actionLabel(row.action) }}</td>
            <td><span class="chip" :class="outcomeClass(row.outcome)">{{ outcomeLabel(row.outcome) }}</span></td>
            <td class="max-w-xs break-words text-white/70">{{ row.reason ?? '' }}</td>
            <td class="whitespace-nowrap text-mist">{{ row.latencyMs === null ? '—' : `${(row.latencyMs / 1000).toFixed(1)} s` }}</td>
          </tr>
        </tbody>
      </table>
    </div>
    <div v-else class="max-h-[70dvh] overflow-auto">
      <p v-if="!audit.length" class="flex flex-col items-center gap-2 px-6 py-16 text-center text-sm text-mist"><Icon name="scroll" class="size-8" />Sin acciones registradas.</p>
      <table v-else class="table-base min-w-[640px]">
        <thead class="sticky top-0 bg-navy"><tr><th>Fecha</th><th>Usuario</th><th>Acción</th><th>Detalle</th></tr></thead>
        <tbody>
          <tr v-for="row in audit" :key="row.id">
            <td class="whitespace-nowrap text-mist">{{ when(row.createdAt) }}</td>
            <td>{{ row.admin ?? '—' }}</td>
            <td>{{ adminEventLabel(row.event) }}</td>
            <td class="max-w-sm break-words text-white/70">{{ row.detail ?? '' }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
  <p class="text-xs text-mist">Se muestran los últimos 200 registros de cada tipo.</p>
</template>
