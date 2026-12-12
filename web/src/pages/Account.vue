<script setup lang="ts">
import { ref, watch } from 'vue'
import Icon from '../components/Icon.vue'
import PageHeader from '../components/PageHeader.vue'
import { act, post, roleLabel, store } from '../store'

// Se muestra solo el número; un ID de WhatsApp (@lid) se deja completo.
const shown = (jid: string | null | undefined) => jid?.endsWith('@s.whatsapp.net') ? jid.replace(/@.*$/, '') : jid ?? ''
const phone = ref(shown(store.admin?.whatsappJid))
const name = ref(store.session?.displayName ?? '')
watch(() => store.admin?.whatsappJid, value => { if (document.activeElement?.id !== 'mi-numero') phone.value = shown(value) })
watch(() => store.session?.displayName, value => { if (document.activeElement?.id !== 'mi-nombre') name.value = value ?? '' })

const savePhone = () => act(() => post('/api/admin/me/whatsapp', { phone: phone.value }), 'Número guardado.')
const saveName = () => act(() => post('/api/admin/me/profile', { displayName: name.value }), 'Nombre guardado.')

const current = ref(''), next = ref(''), repeat = ref(''), passwordError = ref('')
async function savePassword() {
  passwordError.value = ''
  if (next.value.length < 12) { passwordError.value = 'La nueva contraseña debe tener al menos 12 caracteres.'; return }
  if (next.value !== repeat.value) { passwordError.value = 'Las contraseñas nuevas no coinciden.'; return }
  const ok = await act(() => post('/api/admin/me/password', { current: current.value, next: next.value }),
    'Contraseña cambiada. Las otras sesiones abiertas se cerraron.')
  if (ok) { current.value = ''; next.value = ''; repeat.value = '' }
}
</script>

<template>
  <PageHeader title="Mi cuenta" :description="`${store.session?.username} · ${roleLabel(store.session?.role)}`" />

  <div class="grid gap-4 xl:grid-cols-2">
    <section class="card p-6" aria-labelledby="perfil">
      <div class="flex items-center gap-3"><Icon name="user-circle" class="size-6 text-gold" /><h2 id="perfil" class="text-lg font-semibold">Nombre visible</h2></div>
      <p class="mt-2 text-sm text-mist">Así te verá el resto del equipo en el panel y en la auditoría.</p>
      <form class="mt-5 flex flex-wrap gap-3" @submit.prevent="saveName">
        <label class="min-w-60 flex-1"><span class="sr-only">Nombre visible</span><input id="mi-nombre" v-model="name" maxlength="80" :placeholder="store.session?.username" class="field" /></label>
        <button :disabled="store.busy" class="btn-primary">Guardar nombre</button>
      </form>
    </section>

    <section class="card p-6" aria-labelledby="mi-whatsapp">
      <div class="flex items-center gap-3"><Icon name="whatsapp-logo" class="size-6 text-gold" /><h2 id="mi-whatsapp" class="text-lg font-semibold">Mi WhatsApp</h2></div>
      <p class="mt-2 text-sm text-mist">A este número llegan los avisos para aprobar solicitudes. Código de país, sin + ni espacios.</p>
      <form class="mt-5 flex flex-wrap gap-3" @submit.prevent="savePhone">
        <label class="min-w-60 flex-1"><span class="sr-only">Número</span><input id="mi-numero" v-model="phone" required placeholder="56912345678" class="field" /></label>
        <button :disabled="store.busy" class="btn-primary">Guardar número</button>
      </form>
    </section>

    <section class="card p-6 xl:col-span-2" aria-labelledby="clave">
      <div class="flex items-center gap-3"><Icon name="check-circle" class="size-6 text-gold" /><h2 id="clave" class="text-lg font-semibold">Cambiar contraseña</h2></div>
      <p class="mt-2 text-sm text-mist">Mínimo 12 caracteres. Al cambiarla se cierran tus otras sesiones abiertas.</p>
      <form class="mt-5 grid gap-3 md:grid-cols-3" @submit.prevent="savePassword">
        <label><span class="label">Contraseña actual</span><input v-model="current" required type="password" autocomplete="current-password" class="field" /></label>
        <label><span class="label">Nueva contraseña</span><input v-model="next" required minlength="12" type="password" autocomplete="new-password" class="field" /></label>
        <label><span class="label">Repite la nueva</span><input v-model="repeat" required minlength="12" type="password" autocomplete="new-password" class="field" /></label>
        <p v-if="passwordError" role="alert" class="text-sm text-[#ff8a90] md:col-span-3">{{ passwordError }}</p>
        <div class="md:col-span-3"><button :disabled="store.busy" class="btn-primary">Cambiar contraseña</button></div>
      </form>
    </section>
  </div>
</template>
