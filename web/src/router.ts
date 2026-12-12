import { createRouter, createWebHistory } from 'vue-router'
import Dashboard from './pages/Dashboard.vue'
import { isAdmin, store } from './store'

// Cada sección del panel tiene su propia dirección (el servidor responde index.html a cualquier ruta).
export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'inicio', component: Dashboard, meta: { title: 'Inicio' } },
    { path: '/solicitudes', name: 'solicitudes', component: () => import('./pages/Requests.vue'), meta: { title: 'Solicitudes' } },
    { path: '/chats/:jid?', name: 'chats', component: () => import('./pages/Chats.vue'), meta: { title: 'Chats' } },
    { path: '/contactos', name: 'contactos', component: () => import('./pages/Contacts.vue'), meta: { title: 'Contactos' } },
    { path: '/auditoria', name: 'auditoria', component: () => import('./pages/AuditPage.vue'), meta: { title: 'Auditoría' } },
    { path: '/usuarios', name: 'usuarios', component: () => import('./pages/Users.vue'), meta: { title: 'Usuarios', adminOnly: true } },
    { path: '/configuracion', name: 'configuracion', component: () => import('./pages/Settings.vue'), meta: { title: 'Configuración', adminOnly: true } },
    { path: '/mi-cuenta', name: 'mi-cuenta', component: () => import('./pages/Account.vue'), meta: { title: 'Mi cuenta' } },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
  scrollBehavior: () => ({ top: 0 }),
})

// Las páginas de administración no se abren para operadores (el servidor también lo impide).
router.beforeEach(to => {
  if (to.meta.adminOnly && store.session && !isAdmin()) return { path: '/' }
})

router.afterEach(to => {
  document.title = `${String(to.meta.title ?? 'Panel')} · Refugio Online`
})
