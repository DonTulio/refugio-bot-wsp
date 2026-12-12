<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from 'vue'
import Icon from './Icon.vue'

// Ventana modal sobre <dialog>: atrapa el foco, se cierra con Escape y devuelve el foco al cerrar.
const props = defineProps<{ open: boolean; title: string }>()
const emit = defineEmits<{ close: [] }>()
const dialog = ref<HTMLDialogElement | null>(null)

function sync() {
  if (!dialog.value) return
  if (props.open && !dialog.value.open) dialog.value.showModal()
  else if (!props.open && dialog.value.open) dialog.value.close()
}
watch(() => props.open, sync)
onMounted(sync)
onUnmounted(() => dialog.value?.open && dialog.value.close())
</script>

<template>
  <dialog ref="dialog" class="m-auto w-[calc(100%-2rem)] max-w-lg rounded-2xl border border-white/10 bg-navy p-0 text-white backdrop:bg-ink/80 backdrop:backdrop-blur-sm"
    :aria-label="title" @close="emit('close')" @cancel.prevent="emit('close')">
    <div class="flex items-center justify-between gap-4 border-b border-white/10 px-6 py-4">
      <h2 class="text-lg font-semibold">{{ title }}</h2>
      <button type="button" class="btn-ghost size-9 p-0" aria-label="Cerrar" @click="emit('close')"><Icon name="x" class="size-4" /></button>
    </div>
    <div class="px-6 py-5"><slot /></div>
  </dialog>
</template>
