<script setup lang="ts">
import { computed } from 'vue'
import { statusLabel } from '../thread'

// Color por estado: dorado = requiere acción, azul = en curso, verde = terminada, rojo = problema.
const props = defineProps<{ status: string }>()
const tone = computed(() => {
  if (['awaiting_approval', 'awaiting_payout', 'awaiting_client_confirmation'].includes(props.status)) return 'bg-gold/15 text-gold-soft'
  if (['needs_review', 'insufficient_funds'].includes(props.status)) return 'bg-ruby/20 text-[#ff8a90]'
  if (['collecting', 'approved', 'processing'].includes(props.status)) return 'bg-sea text-[#9cc8f5]'
  if (['completed', 'simulated'].includes(props.status)) return 'bg-jade/15 text-[#8ff0c8]'
  return 'bg-white/10 text-white/70'
})
</script>

<template>
  <span class="chip whitespace-nowrap" :class="tone">{{ statusLabel(status) }}</span>
</template>
