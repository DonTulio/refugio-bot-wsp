<script setup lang="ts">
import { ref, watch } from 'vue'
import { actionLabel, adminEventLabel, eventSummary, outcomeLabel, stageLabel, when, who,
  type AdminAuditRow, type AgentLogRow, type RequestEventRow } from './audit'
import { phoneOf } from './thread'

// Seguimiento: línea de tiempo de solicitudes, interpretaciones del modelo y acciones del panel.
const props = defineProps<{ tick: number; jid: string | null }>()
const emit = defineEmits<{ clear: [] }>()

const tab = ref<'events' | 'agent' | 'audit'>('events')
const events = ref<RequestEventRow[]>([])
const agent = ref<AgentLogRow[]>([])
const audit = ref<AdminAuditRow[]>([])
const loadError = ref('')

async function load() {
  try {
    const query = props.jid ? `?jid=${encodeURIComponent(props.jid)}` : ''
    const response = await fetch(`/api/admin/audit${query}`)
    if (!response.ok) throw new Error('No se pudo cargar la auditoría')
    const body = await response.json() as { events: RequestEventRow[]; agent: AgentLogRow[]; audit: AdminAuditRow[] }
    events.value = body.events; agent.value = body.agent; audit.value = body.audit
    loadError.value = ''
  } catch (cause) { loadError.value = cause instanceof Error ? cause.message : 'Error de conexión' }
}
watch(() => [props.tick, props.jid], () => { void load() }, { immediate: true })

const tabClass = (name: string) => tab.value === name
  ? 'rounded-lg bg-slate-900 px-3 py-1.5 text-sm font-medium text-white'
  : 'rounded-lg px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100'
const outcomeClass = (outcome: string) => outcome === 'error' ? 'bg-red-100 text-red-800'
  : outcome === 'fallback' ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-800'
</script>

<template>
  <section class="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h3 class="text-lg font-semibold">Auditoría y seguimiento</h3>
        <p class="text-sm text-slate-500">
          <template v-if="jid">Filtrado por {{ phoneOf(jid) }} · <button class="text-slate-900 underline" @click="emit('clear')">ver todo</button></template>
          <template v-else>Últimos 200 registros. Selecciona una conversación para filtrar por número.</template>
        </p>
      </div>
      <div class="flex gap-1">
        <button :class="tabClass('events')" @click="tab = 'events'">Solicitudes ({{ events.length }})</button>
        <button :class="tabClass('agent')" @click="tab = 'agent'">Modelo ({{ agent.length }})</button>
        <button v-if="!jid" :class="tabClass('audit')" @click="tab = 'audit'">Panel ({{ audit.length }})</button>
      </div>
    </div>
    <p v-if="loadError" class="mt-3 text-sm text-red-700">{{ loadError }}</p>

    <div v-if="tab === 'events'" class="mt-4 max-h-[480px] overflow-auto">
      <p v-if="!events.length" class="text-sm text-slate-500">Sin eventos todavía.</p>
      <table v-else class="w-full min-w-[760px] text-left text-sm">
        <thead class="sticky top-0 bg-white"><tr class="border-b text-slate-500"><th class="py-2">Fecha</th><th>Solicitud</th><th>Qué pasó</th><th>Quién</th><th>Monto</th><th>Detalle</th></tr></thead>
        <tbody>
          <tr v-for="row in events" :key="row.id" class="border-b border-slate-100 align-top">
            <td class="whitespace-nowrap py-2 text-slate-500">{{ when(row.createdAt) }}</td>
            <td class="font-mono text-xs">{{ row.requestCode ?? '—' }}</td>
            <td>{{ eventSummary(row) }}</td>
            <td>{{ who(row) }}</td>
            <td>{{ row.amount === null ? '—' : `$${row.amount.toLocaleString('es-CL')}` }}</td>
            <td class="max-w-xs break-words text-slate-600">{{ row.detail ?? '' }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-else-if="tab === 'agent'" class="mt-4 max-h-[480px] overflow-auto">
      <p v-if="!agent.length" class="text-sm text-slate-500">Sin interpretaciones del modelo todavía.</p>
      <table v-else class="w-full min-w-[760px] text-left text-sm">
        <thead class="sticky top-0 bg-white"><tr class="border-b text-slate-500"><th class="py-2">Fecha</th><th>Número</th><th>Etapa</th><th>Interpretó</th><th>Resultado</th><th>Motivo</th><th>Tiempo</th></tr></thead>
        <tbody>
          <tr v-for="row in agent" :key="row.id" class="border-b border-slate-100 align-top">
            <td class="whitespace-nowrap py-2 text-slate-500">{{ when(row.createdAt) }}</td>
            <td>{{ row.contactJid ? phoneOf(row.contactJid) : '—' }}</td>
            <td>{{ stageLabel(row.stage) }}</td>
            <td>{{ actionLabel(row.action) }}</td>
            <td><span class="rounded-full px-2 py-0.5 text-xs font-medium" :class="outcomeClass(row.outcome)">{{ outcomeLabel(row.outcome) }}</span></td>
            <td class="max-w-xs break-words text-slate-600">{{ row.reason ?? '' }}</td>
            <td class="whitespace-nowrap text-slate-500">{{ row.latencyMs === null ? '—' : `${(row.latencyMs / 1000).toFixed(1)} s` }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-else class="mt-4 max-h-[480px] overflow-auto">
      <p v-if="!audit.length" class="text-sm text-slate-500">Sin acciones registradas.</p>
      <table v-else class="w-full min-w-[640px] text-left text-sm">
        <thead class="sticky top-0 bg-white"><tr class="border-b text-slate-500"><th class="py-2">Fecha</th><th>Administrador</th><th>Acción</th><th>Detalle</th></tr></thead>
        <tbody>
          <tr v-for="row in audit" :key="row.id" class="border-b border-slate-100 align-top">
            <td class="whitespace-nowrap py-2 text-slate-500">{{ when(row.createdAt) }}</td>
            <td>{{ row.admin ?? '—' }}</td>
            <td>{{ adminEventLabel(row.event) }}</td>
            <td class="max-w-sm break-words text-slate-600">{{ row.detail ?? '' }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
