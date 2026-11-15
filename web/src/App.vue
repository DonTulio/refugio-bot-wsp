<script setup lang="ts">
import { onMounted, ref } from 'vue'

type Session = { username: string; csrfToken: string }
const session = ref<Session | null>(null)
const username = ref('')
const password = ref('')
const error = ref('')
const busy = ref(false)
const loading = ref(true)

onMounted(async () => {
  try {
    const response = await fetch('/api/auth/session', { credentials: 'same-origin' })
    if (response.ok) session.value = await response.json() as Session
  } catch {
    error.value = 'No se pudo conectar con el servidor.'
  } finally {
    loading.value = false
  }
})

async function login() {
  busy.value = true
  error.value = ''
  try {
    const response = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ username: username.value, password: password.value }),
    })
    const result = await response.json() as Session & { error?: string }
    if (!response.ok) throw new Error(result.error ?? 'No se pudo iniciar sesión')
    session.value = result
    password.value = ''
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Error de conexión'
  } finally {
    busy.value = false
  }
}

async function logout() {
  if (!session.value) return
  busy.value = true
  try {
    const response = await fetch('/api/auth/logout', {
      method: 'POST',
      headers: { 'X-CSRF-Token': session.value.csrfToken },
      credentials: 'same-origin',
    })
    if (!response.ok) throw new Error('No se pudo cerrar la sesión')
    session.value = null
  } catch (cause) {
    error.value = cause instanceof Error ? cause.message : 'Error de conexión'
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="min-h-screen bg-slate-50 text-slate-900">
    <header class="border-b border-slate-200 bg-white">
      <div class="mx-auto flex max-w-6xl items-center justify-between px-6 py-5">
        <div>
          <p class="text-xs font-semibold uppercase tracking-[0.25em] text-teal-700">Entretenimiento Refugio</p>
          <h1 class="mt-1 text-xl font-semibold">Administración</h1>
        </div>
        <span class="rounded-full bg-teal-50 px-3 py-1 text-xs font-medium text-teal-800">Fase 1 · Base</span>
      </div>
    </header>

    <div v-if="loading" class="mx-auto max-w-6xl px-6 py-12 text-slate-500">Cargando…</div>
    <div v-else-if="!session" class="mx-auto flex max-w-6xl justify-center px-6 py-16">
      <form class="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-8 shadow-sm" @submit.prevent="login">
        <h2 class="text-2xl font-semibold">Ingresar</h2>
        <p class="mt-2 text-sm text-slate-600">Acceso exclusivo para administradores.</p>
        <label class="mt-7 block text-sm font-medium" for="username">Usuario</label>
        <input id="username" v-model="username" autocomplete="username" required class="mt-2 w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-teal-600" />
        <label class="mt-5 block text-sm font-medium" for="password">Contraseña</label>
        <input id="password" v-model="password" type="password" autocomplete="current-password" required class="mt-2 w-full rounded-lg border border-slate-300 px-3 py-2 outline-none focus:border-teal-600" />
        <p v-if="error" role="alert" class="mt-4 text-sm text-red-700">{{ error }}</p>
        <button :disabled="busy" class="mt-6 w-full rounded-lg bg-teal-700 px-4 py-2.5 font-semibold text-white hover:bg-teal-800 disabled:opacity-50">{{ busy ? 'Ingresando…' : 'Ingresar' }}</button>
      </form>
    </div>
    <div v-else class="mx-auto max-w-6xl px-6 py-10">
      <div class="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 class="text-2xl font-semibold">Bienvenido, {{ session.username }}</h2>
          <p class="mt-1 text-slate-600">La base administrativa está lista.</p>
        </div>
        <button :disabled="busy" class="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium hover:bg-slate-100 disabled:opacity-50" @click="logout">Cerrar sesión</button>
      </div>
      <p v-if="error" role="alert" class="mt-6 text-sm text-red-700">{{ error }}</p>
      <div class="mt-10 grid gap-5 md:grid-cols-3">
        <section v-for="item in [
          { title: 'Solicitudes', detail: 'Registro, recarga y retiro', phase: 'Fase 2' },
          { title: 'Usuarios', detail: 'Cuentas y vinculaciones', phase: 'Fase 3' },
          { title: 'Configuración', detail: 'Datos de transferencia', phase: 'Fase 4' },
        ]" :key="item.title" class="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
          <span class="text-xs font-semibold uppercase tracking-wider text-teal-700">{{ item.phase }}</span>
          <h3 class="mt-3 text-lg font-semibold">{{ item.title }}</h3>
          <p class="mt-1 text-sm text-slate-600">{{ item.detail }}</p>
        </section>
      </div>
    </div>
  </main>
</template>
