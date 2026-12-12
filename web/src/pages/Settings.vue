<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import Icon from '../components/Icon.vue'
import PageHeader from '../components/PageHeader.vue'
import { act, post, store } from '../store'

// Se muestra solo el número; un ID de WhatsApp (@lid) se deja completo.
const shown = (jid: string | null | undefined) => jid?.endsWith('@s.whatsapp.net') ? jid.replace(/@.*$/, '') : jid ?? ''
const phone = ref(shown(store.admin?.whatsappJid))
watch(() => store.admin?.whatsappJid, value => { if (document.activeElement?.id !== 'admin-phone') phone.value = shown(value) })
const instructions = ref('')
const loadedInstructions = ref(false)
onMounted(async () => {
  try {
    const response = await fetch('/api/admin/settings/recharge')
    if (response.ok) instructions.value = (await response.json() as { instructions: string }).instructions
  } finally { loadedInstructions.value = true }
})

const savePhone = () => act(() => post('/api/admin/me/whatsapp', { phone: phone.value }), 'Número guardado.')
const saveInstructions = () => act(() => post('/api/admin/settings/recharge', { instructions: instructions.value }), 'Datos de transferencia guardados.')

// Simulador: solo en modo de prueba local (sin WhatsApp real).
const sender = ref(''), text = ref('')
const file = ref<File | null>(null)
async function simulate() {
  await act(async () => {
    let mediaData: string | undefined, mediaMime: string | undefined
    if (file.value) {
      if (file.value.size > 2_000_000) throw new Error('El comprobante de prueba debe pesar menos de 2 MB')
      mediaMime = file.value.type
      mediaData = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
        reader.onerror = () => reject(new Error('No se pudo leer el archivo'))
        reader.readAsDataURL(file.value!)
      })
    }
    await post('/api/admin/simulate', { sender: sender.value, text: text.value, mediaData, mediaMime })
    text.value = ''; file.value = null
  }, 'Mensaje procesado.')
}
</script>

<template>
  <PageHeader title="Configuración" description="Tu número de administrador, los datos de transferencia que envía el bot y las herramientas de prueba." />

  <div class="grid gap-4 xl:grid-cols-2">
    <section class="card p-6" aria-labelledby="mi-whatsapp">
      <div class="flex items-center gap-3"><Icon name="whatsapp-logo" class="size-6 text-gold" /><h2 id="mi-whatsapp" class="text-lg font-semibold">Mi WhatsApp de administrador</h2></div>
      <p class="mt-2 text-sm text-mist">A este número llegan los avisos para aprobar solicitudes. Código de país, sin + ni espacios.</p>
      <form class="mt-5 flex flex-wrap gap-3" @submit.prevent="savePhone">
        <label class="min-w-60 flex-1"><span class="sr-only">Número</span><input id="admin-phone" v-model="phone" required placeholder="56912345678" class="field" /></label>
        <button :disabled="store.busy" class="btn-primary">Guardar número</button>
      </form>
    </section>

    <section class="card p-6" aria-labelledby="transferencia">
      <div class="flex items-center gap-3"><Icon name="bank" class="size-6 text-gold" /><h2 id="transferencia" class="text-lg font-semibold">Datos de transferencia para recargas</h2></div>
      <p class="mt-2 text-sm text-mist">El bot envía este texto al cliente antes de pedir el comprobante. Si queda vacío, no abre nuevas recargas.</p>
      <form class="mt-5 flex flex-col gap-3" @submit.prevent="saveInstructions">
        <label><span class="sr-only">Datos de transferencia</span>
          <textarea v-model="instructions" maxlength="2000" rows="6" :disabled="!loadedInstructions" placeholder="Titular, RUT, banco, tipo y número de cuenta…" class="field"></textarea>
        </label>
        <div class="flex items-center justify-between gap-3">
          <span class="text-xs text-mist">{{ instructions.length }}/2000</span>
          <button :disabled="store.busy || !loadedInstructions" class="btn-primary">Guardar datos</button>
        </div>
      </form>
    </section>

    <section v-if="store.admin?.whatsappMode === 'mock'" class="card p-6 xl:col-span-2" aria-labelledby="simulador">
      <div class="flex items-center gap-3"><Icon name="paper-plane-right" class="size-6 text-gold" /><h2 id="simulador" class="text-lg font-semibold">Simular mensaje entrante</h2></div>
      <p class="mt-2 text-sm text-mist">Usa un número de cliente. Para decidir como administrador, usa tu número y escribe «sí R…» o «rechazo R…: motivo».</p>
      <form class="mt-5 grid gap-3 md:grid-cols-[14rem_minmax(0,1fr)_auto]" @submit.prevent="simulate">
        <label><span class="sr-only">Número remitente</span><input v-model="sender" required inputmode="numeric" placeholder="Número remitente" class="field" /></label>
        <label><span class="sr-only">Mensaje</span><input v-model="text" placeholder="Mensaje" class="field" /></label>
        <button :disabled="store.busy" class="btn-primary">Enviar prueba</button>
        <label class="text-sm text-mist md:col-span-3">Comprobante opcional:
          <input type="file" accept="image/*,application/pdf" class="ml-2 text-white/80 file:mr-3 file:rounded-lg file:border-0 file:bg-raised file:px-3 file:py-1 file:text-white" @change="file = ($event.target as HTMLInputElement).files?.[0] ?? null" />
        </label>
      </form>
    </section>
  </div>
</template>
