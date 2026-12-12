<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import Icon from '../components/Icon.vue'
import Modal from '../components/Modal.vue'
import PageHeader from '../components/PageHeader.vue'
import { act, message, post, roleLabel, store, type Role } from '../store'

type UserRow = { id: string; username: string; displayName: string | null; role: Role; active: boolean
  whatsappJid: string | null; lastLoginAt: string | null; createdAt: string; self: boolean }

const users = ref<UserRow[]>([])
const loaded = ref(false)
const loadError = ref('')
async function load() {
  try {
    const response = await fetch('/api/admin/users')
    if (!response.ok) throw new Error((await response.json().catch(() => ({})) as { error?: string }).error ?? 'No se pudieron cargar los usuarios')
    users.value = (await response.json() as { users: UserRow[] }).users
    loadError.value = ''
  } catch (cause) { loadError.value = message(cause) }
  finally { loaded.value = true }
}
watch(() => store.tick, () => { void load() }, { immediate: true })

const phoneOf = (jid: string | null) => jid ? jid.replace(/@s\.whatsapp\.net$/, '') : '—'
const when = (value: string | null) => value ? new Date(value).toLocaleString('es-CL', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'Nunca'

// Ventanas: crear, editar, contraseña y activar/desactivar.
type Dialog = { kind: 'create' } | { kind: 'edit'; user: UserRow } | { kind: 'password'; user: UserRow } | { kind: 'toggle'; user: UserRow }
const dialog = ref<Dialog | null>(null)
const form = ref({ username: '', displayName: '', role: 'operator' as Role, password: '', phone: '' })
function open(next: Dialog) {
  store.error = ''
  form.value = next.kind === 'edit'
    ? { username: next.user.username, displayName: next.user.displayName ?? '', role: next.user.role, password: '', phone: '' }
    : { username: '', displayName: '', role: 'operator', password: '', phone: '' }
  dialog.value = next
}
const close = () => { dialog.value = null; store.error = '' }
const dialogTitle = computed(() => {
  const value = dialog.value
  if (!value) return ''
  if (value.kind === 'create') return 'Nuevo usuario'
  if (value.kind === 'edit') return `Editar ${value.user.username}`
  if (value.kind === 'password') return `Nueva contraseña para ${value.user.username}`
  return value.user.active ? `Desactivar a ${value.user.username}` : `Reactivar a ${value.user.username}`
})

async function submit() {
  const value = dialog.value
  if (!value) return
  let ok = false
  if (value.kind === 'create') {
    ok = await act(() => post('/api/admin/users', { username: form.value.username.trim(), displayName: form.value.displayName,
      role: form.value.role, password: form.value.password, ...(form.value.phone.trim() ? { phone: form.value.phone.trim() } : {}) }),
      `Usuario ${form.value.username.trim()} creado.`)
  } else if (value.kind === 'edit') {
    ok = await act(() => post(`/api/admin/users/${value.user.id}`, { displayName: form.value.displayName, role: form.value.role }), 'Cambios guardados.')
  } else if (value.kind === 'password') {
    ok = await act(() => post(`/api/admin/users/${value.user.id}/password`, { password: form.value.password }),
      value.user.self ? 'Contraseña cambiada.' : 'Contraseña restablecida. Sus sesiones abiertas se cerraron.')
  } else {
    ok = await act(() => post(`/api/admin/users/${value.user.id}`, { active: !value.user.active }),
      value.user.active ? `${value.user.username} quedó desactivado.` : `${value.user.username} quedó activo de nuevo.`)
  }
  if (ok) { dialog.value = null; await load() }
}
</script>

<template>
  <PageHeader title="Usuarios" description="Quién puede entrar al panel y qué puede hacer. Los usuarios desactivados no pueden ingresar ni reciben avisos.">
    <button type="button" class="btn-primary" @click="open({ kind: 'create' })"><Icon name="plus" class="size-4" />Nuevo usuario</button>
  </PageHeader>

  <section class="grid gap-3 md:grid-cols-2" aria-label="Roles">
    <div class="card flex gap-3 p-4"><span class="chip h-fit bg-gold/15 text-gold-soft">Administrador</span><p class="text-sm text-white/75">Todo el panel, incluida la gestión de usuarios y la configuración.</p></div>
    <div class="card flex gap-3 p-4"><span class="chip h-fit bg-sea text-[#9cc8f5]">Operador</span><p class="text-sm text-white/75">Solicitudes, chats, contactos y auditoría. No gestiona usuarios ni configuración.</p></div>
  </section>

  <p v-if="loadError" role="alert" class="text-sm text-[#ff8a90]">{{ loadError }}</p>

  <section class="card overflow-hidden" aria-label="Listado de usuarios">
    <div v-if="!loaded" class="flex flex-col gap-2 p-4"><div v-for="n in 3" :key="n" class="h-12 animate-pulse rounded-xl bg-white/5"></div></div>
    <p v-else-if="!users.length" class="px-6 py-16 text-center text-sm text-mist">Aún no hay usuarios visibles.</p>
    <ul v-else class="divide-y divide-white/5">
      <li v-for="user in users" :key="user.id" class="flex flex-wrap items-center gap-4 px-4 py-4 md:px-6" :class="user.active ? '' : 'opacity-60'">
        <Icon name="user-circle" class="size-10 text-mist" />
        <div class="min-w-48 flex-1">
          <p class="font-medium">{{ user.displayName || user.username }} <span v-if="user.self" class="text-xs text-mist">(tú)</span></p>
          <p class="text-xs text-mist">{{ user.username }} · WhatsApp {{ phoneOf(user.whatsappJid) }} · Último ingreso: {{ when(user.lastLoginAt) }}</p>
        </div>
        <span class="chip" :class="user.role === 'admin' ? 'bg-gold/15 text-gold-soft' : 'bg-sea text-[#9cc8f5]'">{{ roleLabel(user.role) }}</span>
        <span class="chip" :class="user.active ? 'bg-jade/15 text-[#8ff0c8]' : 'bg-white/10 text-white/70'">{{ user.active ? 'Activo' : 'Desactivado' }}</span>
        <div class="flex flex-wrap gap-2">
          <button type="button" class="btn-ghost px-2 py-1 text-xs" @click="open({ kind: 'edit', user })">Editar</button>
          <button type="button" class="btn-ghost px-2 py-1 text-xs" @click="open({ kind: 'password', user })">Contraseña</button>
          <button v-if="!user.self" type="button" class="px-2 py-1 text-xs" :class="user.active ? 'btn-danger' : 'btn-ghost'" @click="open({ kind: 'toggle', user })">{{ user.active ? 'Desactivar' : 'Reactivar' }}</button>
        </div>
      </li>
    </ul>
  </section>

  <Modal :open="!!dialog" :title="dialogTitle" @close="close">
    <form v-if="dialog" class="flex flex-col gap-4" @submit.prevent="submit">
      <template v-if="dialog.kind === 'create' || dialog.kind === 'edit'">
        <label v-if="dialog.kind === 'create'"><span class="label">Usuario para ingresar</span>
          <input v-model="form.username" required minlength="3" maxlength="80" pattern="[a-zA-Z0-9._\-]{3,80}" autocomplete="off" placeholder="jperez" class="field" />
          <span class="mt-1 block text-xs text-mist">Letras, números, punto, guion o guion bajo.</span></label>
        <label><span class="label">Nombre visible (opcional)</span><input v-model="form.displayName" maxlength="80" placeholder="Juan Pérez" class="field" /></label>
        <fieldset>
          <legend class="label">Rol</legend>
          <div class="grid grid-cols-2 gap-2">
            <label v-for="role in (['operator', 'admin'] as Role[])" :key="role" class="flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-sm transition duration-300 ease-out-soft"
              :class="form.role === role ? 'border-gold/60 bg-gold/10' : 'border-white/10 hover:bg-white/5'">
              <input v-model="form.role" type="radio" name="rol" :value="role" class="accent-[#feae06]" :disabled="dialog.kind === 'edit' && dialog.user.self" />{{ roleLabel(role) }}
            </label>
          </div>
          <p v-if="dialog.kind === 'edit' && dialog.user.self" class="mt-1 text-xs text-mist">No puedes cambiar tu propio rol.</p>
        </fieldset>
        <template v-if="dialog.kind === 'create'">
          <label><span class="label">Contraseña inicial</span><input v-model="form.password" required minlength="12" type="password" autocomplete="new-password" class="field" />
            <span class="mt-1 block text-xs text-mist">Mínimo 12 caracteres. La persona puede cambiarla en Mi cuenta.</span></label>
          <label><span class="label">WhatsApp (opcional)</span><input v-model="form.phone" placeholder="56912345678" class="field" />
            <span class="mt-1 block text-xs text-mist">Para recibir los avisos de aprobación. También puede agregarlo después.</span></label>
        </template>
      </template>
      <template v-else-if="dialog.kind === 'password'">
        <p class="text-sm text-mist">{{ dialog.user.self ? 'Tu contraseña cambiará de inmediato.' : 'Se cerrarán sus sesiones abiertas y deberá ingresar con la nueva contraseña.' }}</p>
        <label><span class="label">Nueva contraseña</span><input v-model="form.password" required minlength="12" type="password" autocomplete="new-password" class="field" /></label>
      </template>
      <template v-else>
        <p v-if="dialog.user.active" class="text-sm text-white/80">No podrá ingresar al panel, se cerrarán sus sesiones y sus solicitudes pendientes pasarán a otro administrador. La auditoría conserva todo lo que hizo.</p>
        <p v-else class="text-sm text-white/80">Podrá volver a ingresar con su contraseña actual y recibirá avisos si tiene WhatsApp registrado.</p>
      </template>
      <p v-if="store.error" role="alert" class="rounded-xl bg-ruby/15 px-3 py-2 text-sm text-[#ff8a90]">{{ store.error }}</p>
      <div class="flex justify-end gap-2">
        <button type="button" class="btn-ghost" @click="close">Cancelar</button>
        <button :disabled="store.busy" :class="dialog.kind === 'toggle' && dialog.user.active ? 'btn-danger' : 'btn-primary'">
          {{ dialog.kind === 'create' ? 'Crear usuario' : dialog.kind === 'edit' ? 'Guardar cambios' : dialog.kind === 'password' ? 'Guardar contraseña' : dialog.user.active ? 'Desactivar' : 'Reactivar' }}
        </button>
      </div>
    </form>
  </Modal>
</template>
