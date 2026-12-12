<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import Modal from './Modal.vue'
import Icon from './Icon.vue'
import { act, money, post, store } from '../store'

// Recarga directa: el monto queda aprobado por quien la hace y el cliente recibe el aviso por WhatsApp
// con su enlace de acceso cuando la carga termina.
const props = defineProps<{ open: boolean; jid: string; name: string; webgunUser: string | null; live: boolean }>()
const emit = defineEmits<{ close: []; done: [code: string] }>()

const amountText = ref('')
const reason = ref('')
const confirming = ref(false)
const QUICK = [5000, 10000, 20000, 50000]

const amount = computed(() => {
  const digits = amountText.value.replace(/[^\d]/g, '')
  return digits ? Number(digits) : null
})
const amountError = computed(() => amount.value === null ? '' : amount.value < 1 || amount.value > 99_999_999 ? 'El monto debe estar entre $1 y $99.999.999.' : '')

watch(() => props.open, open => {
  if (!open) return
  amountText.value = ''; reason.value = ''; confirming.value = false; store.error = ''
})

function format() { if (amount.value !== null) amountText.value = amount.value.toLocaleString('es-CL') }
function pick(value: number) { amountText.value = value.toLocaleString('es-CL') }
function close() { store.error = ''; emit('close') }

async function submit() {
  if (amount.value === null || amountError.value) return
  if (!confirming.value) { confirming.value = true; return }
  let code = ''
  const ok = await act(async () => {
    const result = await post<{ code: string; live: boolean }>(`/api/admin/contacts/${encodeURIComponent(props.jid)}/recharge`,
      { amount: amount.value, reason: reason.value })
    code = result.code
  }, `Recarga de ${money(amount.value)} enviada para ${props.name}. El cliente recibirá el aviso al completarse.`)
  if (ok) emit('done', code)
  else confirming.value = false
}
</script>

<template>
  <Modal :open="open" title="Recargar saldo" @close="close">
    <form class="flex flex-col gap-4" novalidate @submit.prevent="submit">
      <div class="flex items-center gap-3 rounded-xl bg-surface px-4 py-3">
        <Icon name="user-circle" class="size-8 shrink-0 text-mist" />
        <div class="min-w-0">
          <p class="truncate font-medium">{{ name }}</p>
          <p class="truncate text-xs text-mist">{{ webgunUser ? `Usuario ${webgunUser}` : 'Sin cuenta creada' }}</p>
        </div>
        <span class="chip ml-auto shrink-0" :class="live ? 'bg-jade/15 text-jade' : 'bg-gold/15 text-gold-soft'">{{ live ? 'Real' : 'Simulación' }}</span>
      </div>

      <template v-if="!confirming">
        <label class="flex flex-col gap-2">
          <span class="label">Monto en pesos</span>
          <input v-model="amountText" inputmode="numeric" autocomplete="off" placeholder="15.000" class="field text-lg"
            :aria-invalid="!!amountError" aria-describedby="recharge-amount-help" @blur="format" />
          <span id="recharge-amount-help" class="text-xs" :class="amountError ? 'text-[#ff8a90]' : 'text-mist'">{{ amountError || 'Se carga tal cual en la cuenta del cliente.' }}</span>
        </label>
        <div class="flex flex-wrap gap-2" aria-label="Montos rápidos">
          <button v-for="value in QUICK" :key="value" type="button" class="btn-ghost px-3 py-1 text-xs" @click="pick(value)">{{ money(value) }}</button>
        </div>
        <label class="flex flex-col gap-2">
          <span class="label">Motivo (opcional)</span>
          <input v-model="reason" maxlength="300" placeholder="Bono de bienvenida, ajuste, cortesía…" class="field" />
          <span class="text-xs text-mist">Queda en la auditoría. El cliente no lo ve.</span>
        </label>
      </template>

      <div v-else class="flex flex-col gap-2 rounded-xl border border-gold/30 bg-gold/10 px-4 py-3 text-sm">
        <p class="font-medium text-gold-soft">Confirma la recarga</p>
        <p>Se cargarán <strong>{{ money(amount) }}</strong> a {{ name }}{{ webgunUser ? ` (usuario ${webgunUser})` : '' }}.</p>
        <p v-if="reason.trim()" class="text-mist">Motivo: {{ reason.trim() }}</p>
        <p class="text-mist">{{ live ? 'Se ejecuta en la caja real. No se puede deshacer desde el panel.' : 'Es una simulación: no se aplica en la plataforma.' }} El cliente recibe un WhatsApp con el resultado.</p>
      </div>

      <p v-if="store.error" role="alert" class="rounded-xl bg-ruby/15 px-3 py-2 text-sm text-[#ff8a90]">{{ store.error }}</p>

      <div class="flex justify-end gap-2">
        <button type="button" class="btn-ghost" @click="confirming ? confirming = false : close()">{{ confirming ? 'Volver' : 'Cancelar' }}</button>
        <button type="submit" class="btn-primary" :disabled="store.busy || amount === null || !!amountError">
          <Icon name="coins" class="size-4" />{{ confirming ? `Recargar ${money(amount)}` : 'Continuar' }}
        </button>
      </div>
    </form>
  </Modal>
</template>
