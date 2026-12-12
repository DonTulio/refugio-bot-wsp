<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from './components/Icon.vue'
import type { IconName } from './icons'
import { displayName, isAdmin, login, logout, message, operationStatus, roleLabel, start, store } from './store'

const route = useRoute()
const router = useRouter()
const menuOpen = ref(false)
const username = ref(''), password = ref(''), loginError = ref(''), loggingIn = ref(false)

type NavItem = { to: string; label: string; icon: IconName; badge?: () => number; adminOnly?: boolean }
const pendingCount = () => store.requests.filter(item => ['awaiting_approval', 'needs_review', 'awaiting_payout'].includes(item.status)).length
const nav: NavItem[] = [
  { to: '/', label: 'Inicio', icon: 'house' },
  { to: '/solicitudes', label: 'Solicitudes', icon: 'list-checks', badge: pendingCount },
  { to: '/chats', label: 'Chats', icon: 'chats-circle' },
  { to: '/contactos', label: 'Contactos', icon: 'address-book' },
  { to: '/auditoria', label: 'Auditoría', icon: 'scroll' },
  { to: '/usuarios', label: 'Usuarios', icon: 'users-three', adminOnly: true },
  { to: '/configuracion', label: 'Configuración', icon: 'gear-six', adminOnly: true },
]
const visibleNav = computed(() => nav.filter(item => !item.adminOnly || isAdmin()))
const status = computed(() => operationStatus(store.admin))
const active = (to: string) => to === '/' ? route.path === '/' : route.path.startsWith(to)
watch(() => route.fullPath, () => { menuOpen.value = false; store.notice = '' })
// Si la sesión resulta ser de un operador (o le quitan el rol), sale de las páginas de administración.
watch(() => [store.session?.role, route.meta.adminOnly], () => {
  if (route.meta.adminOnly && store.session && !isAdmin()) void router.replace('/')
})

// Instalación como aplicación (PWA): el navegador avisa cuando se puede instalar.
type InstallPrompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }
const installPrompt = ref<InstallPrompt | null>(null)
const onInstallable = (event: Event) => { event.preventDefault(); installPrompt.value = event as InstallPrompt }
const onInstalled = () => { installPrompt.value = null }
async function install() {
  const prompt = installPrompt.value
  if (!prompt) return
  await prompt.prompt()
  await prompt.userChoice
  installPrompt.value = null
}

onMounted(() => {
  window.addEventListener('beforeinstallprompt', onInstallable)
  window.addEventListener('appinstalled', onInstalled)
  void start()
})
onUnmounted(() => {
  window.removeEventListener('beforeinstallprompt', onInstallable)
  window.removeEventListener('appinstalled', onInstalled)
})

async function submitLogin() {
  loggingIn.value = true; loginError.value = ''
  try { await login(username.value.trim(), password.value); password.value = '' }
  catch (cause) { loginError.value = message(cause) }
  finally { loggingIn.value = false }
}
</script>

<template>
  <div v-if="!store.ready" class="grid min-h-dvh place-items-center bg-ink">
    <img src="/img/logo-refugio.png" alt="Refugio Online" width="227" height="52" class="h-10 w-auto animate-pulse" />
  </div>

  <!-- Ingreso -->
  <main v-else-if="!store.session" class="grid min-h-dvh place-items-center bg-ink px-4 py-12">
    <form class="card w-full max-w-sm p-8" @submit.prevent="submitLogin">
      <img src="/img/logo-refugio.png" alt="Refugio Online" width="227" height="52" class="h-10 w-auto" />
      <h1 class="mt-8 text-2xl font-semibold">Panel de administración</h1>
      <p class="mt-1 text-sm text-mist">Ingresa con tu usuario del equipo.</p>
      <label class="label mt-6" for="username">Usuario</label>
      <input id="username" v-model="username" required autocomplete="username" class="field" />
      <label class="label mt-4" for="password">Contraseña</label>
      <input id="password" v-model="password" required type="password" autocomplete="current-password" class="field" />
      <p v-if="loginError || store.error" role="alert" class="mt-4 rounded-xl bg-ruby/15 px-3 py-2 text-sm text-[#ff8a90]">{{ loginError || store.error }}</p>
      <button :disabled="loggingIn" class="btn-primary mt-6 w-full">{{ loggingIn ? 'Ingresando…' : 'Ingresar' }}</button>
    </form>
  </main>

  <!-- Panel -->
  <div v-else class="min-h-dvh bg-ink lg:grid lg:grid-cols-[16rem_minmax(0,1fr)]">
    <a href="#contenido" class="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-gold focus:px-3 focus:py-2 focus:text-ink">Saltar al contenido</a>

    <!-- Barra superior en celular -->
    <header class="sticky top-0 z-30 flex items-center justify-between border-b border-white/10 bg-navy/90 px-4 py-3 backdrop-blur lg:hidden">
      <img src="/img/logo-refugio.png" alt="Refugio Online" width="227" height="52" class="h-8 w-auto" />
      <button type="button" class="btn-ghost size-10 p-0" :aria-expanded="menuOpen" aria-controls="menu-lateral" :aria-label="menuOpen ? 'Cerrar menú' : 'Abrir menú'" @click="menuOpen = !menuOpen">
        <Icon :name="menuOpen ? 'x' : 'list'" class="size-5" />
      </button>
    </header>

    <!-- Menú lateral -->
    <aside id="menu-lateral" class="fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r border-white/10 bg-navy transition-transform duration-300 ease-out-soft lg:sticky lg:top-0 lg:h-dvh lg:translate-x-0"
      :class="menuOpen ? 'translate-x-0' : '-translate-x-full'">
      <div class="px-6 py-6">
        <img src="/img/logo-refugio.png" alt="Refugio Online" width="227" height="52" class="h-9 w-auto" />
        <p class="mt-2 text-xs font-semibold uppercase tracking-widest text-mist">Administración</p>
      </div>
      <nav aria-label="Secciones" class="flex-1 overflow-y-auto px-3">
        <ul class="flex flex-col gap-1">
          <li v-for="item in visibleNav" :key="item.to">
            <RouterLink :to="item.to" :aria-current="active(item.to) ? 'page' : undefined"
              class="flex items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium transition duration-300 ease-out-soft"
              :class="active(item.to) ? 'bg-gold/15 text-gold' : 'text-white/75 hover:bg-white/5 hover:text-white'">
              <Icon :name="item.icon" class="size-5" />
              <span class="flex-1">{{ item.label }}</span>
              <span v-if="item.badge && item.badge() > 0" class="chip bg-ruby text-white">{{ item.badge() }}</span>
            </RouterLink>
          </li>
        </ul>
      </nav>
      <div class="flex flex-col gap-3 border-t border-white/10 p-4">
        <button v-if="installPrompt" type="button" class="btn-ghost w-full" @click="install">
          <Icon name="download-simple" class="size-4" />Instalar aplicación
        </button>
        <p class="truncate px-1 text-xs" :class="status.live ? 'text-jade' : 'text-gold-soft'">{{ status.label }}</p>
        <div class="flex items-center gap-2">
          <RouterLink to="/mi-cuenta" class="flex min-w-0 flex-1 items-center gap-3 rounded-xl p-1 transition duration-300 ease-out-soft hover:bg-white/5"
            :class="active('/mi-cuenta') ? 'bg-gold/15' : ''" :aria-current="active('/mi-cuenta') ? 'page' : undefined" title="Mi cuenta">
            <Icon name="user-circle" class="size-9 text-mist" />
            <span class="min-w-0 flex-1">
              <span class="block truncate text-sm font-medium">{{ displayName() }}</span>
              <span class="block truncate text-xs text-mist">{{ roleLabel(store.session.role) }}</span>
            </span>
          </RouterLink>
          <button type="button" class="btn-ghost size-9 p-0" aria-label="Cerrar sesión" title="Cerrar sesión" :disabled="store.busy" @click="logout">
            <Icon name="sign-out" class="size-4" />
          </button>
        </div>
      </div>
    </aside>
    <div v-if="menuOpen" class="fixed inset-0 z-30 bg-ink/70 backdrop-blur-sm lg:hidden" aria-hidden="true" @click="menuOpen = false"></div>

    <main id="contenido" class="min-w-0 px-4 py-6 md:px-8 md:py-8">
      <div class="mx-auto flex max-w-7xl flex-col gap-4 *:min-w-0">
        <p v-if="store.error" role="alert" class="flex items-start gap-2 rounded-xl border border-ruby/40 bg-ruby/10 px-4 py-3 text-sm text-[#ff8a90]">
          <Icon name="warning" class="mt-0.5 size-4" /><span class="flex-1">{{ store.error }}</span>
          <button type="button" class="text-white/60 hover:text-white" aria-label="Cerrar aviso" @click="store.error = ''"><Icon name="x" class="size-4" /></button>
        </p>
        <p v-if="store.notice" role="status" class="flex items-start gap-2 rounded-xl border border-jade/40 bg-jade/10 px-4 py-3 text-sm text-[#8ff0c8]">
          <Icon name="check-circle" class="mt-0.5 size-4" /><span class="flex-1">{{ store.notice }}</span>
          <button type="button" class="text-white/60 hover:text-white" aria-label="Cerrar aviso" @click="store.notice = ''"><Icon name="x" class="size-4" /></button>
        </p>
        <RouterView v-slot="{ Component, route: current }">
          <Transition name="page" mode="out-in">
            <div :key="String(current.name)" class="flex flex-col gap-4 *:min-w-0"><component :is="Component" /></div>
          </Transition>
        </RouterView>
      </div>
    </main>
  </div>
</template>
