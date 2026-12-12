<script setup lang="ts">
// Ícono Phosphor (importados uno a uno en icons.ts para no cargar la librería completa).
import { computed } from 'vue'
import { ICONS, type IconName } from '../icons'

const props = defineProps<{ name: IconName }>()
const svg = computed(() => ICONS[props.name].replace('<svg ', '<svg aria-hidden="true" focusable="false" width="100%" height="100%" '))
</script>

<template>
  <span class="inline-block shrink-0" v-html="svg"></span>
</template>
