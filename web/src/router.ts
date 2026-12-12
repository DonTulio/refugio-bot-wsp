import { createRouter, createWebHistory } from 'vue-router'
import Dashboard from './pages/Dashboard.vue'

// Cada sección del panel tiene su propia dirección (el servidor responde index.html a cualquier ruta).
export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'inicio', component: Dashboard, meta: { title: 'Inicio' } },
    { path: '/solicitudes', name: 'solicitudes', component: () => import('./pages/Requests.vue'), meta: { title: 'Solicitudes' } },
    { path: '/chats/:jid?', name: 'chats', component: () => import('./pages/Chats.vue'), meta: { title: 'Chats' } },
    { path: '/contactos', name: 'contactos', component: () => import('./pages/Contacts.vue'), meta: { title: 'Contactos' } },
    { path: '/auditoria', name: 'auditoria', component: () => import('./pages/AuditPage.vue'), meta: { title: 'Auditoría' } },
    { path: '/configuracion', name: 'configuracion', component: () => import('./pages/Settings.vue'), meta: { title: 'Configuración' } },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
  scrollBehavior: () => ({ top: 0 }),
})

router.afterEach(to => {
  document.title = `${String(to.meta.title ?? 'Panel')} · Refugio Online`
})
