<script setup lang="ts">
import { computed, ref } from 'vue'
import Icon from '../components/Icon.vue'
import PageHeader from '../components/PageHeader.vue'
import StatusChip from '../components/StatusChip.vue'
import { store } from '../store'
import { kindLabel, openRequestFor, phoneOf } from '../thread'

const search = ref('')
const onlyAccounts = ref(false)
const rows = computed(() => {
  const term = search.value.trim().toLocaleLowerCase('es')
  return store.contacts.filter(contact => !contact.isAdmin)
    .filter(contact => !onlyAccounts.value || !!contact.webgunUser)
    .filter(contact => !term || [contact.customerName, contact.name, phoneOf(contact.jid), contact.webgunUser]
      .some(value => value?.toLocaleLowerCase('es').includes(term)))
})
const when = (value: string) => value ? new Date(value).toLocaleString('es-CL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—'
</script>

<template>
  <PageHeader title="Contactos" description="Clientes que han escrito al bot y su cuenta en la caja." />

  <section class="card p-4" aria-label="Filtros">
    <div class="flex flex-wrap items-center gap-3">
      <label class="relative min-w-60 flex-1">
        <span class="sr-only">Buscar</span>
        <Icon name="magnifying-glass" class="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-mist" />
        <input v-model="search" type="search" placeholder="Buscar por nombre, número o usuario" class="field pl-9" />
      </label>
      <label class="flex items-center gap-2 text-sm text-white/80"><input v-model="onlyAccounts" type="checkbox" class="size-4 accent-[#feae06]" />Solo con cuenta</label>
    </div>
  </section>

  <section class="card overflow-hidden" aria-label="Listado de contactos">
    <p v-if="!rows.length" class="px-6 py-16 text-center text-sm text-mist">{{ store.contacts.length ? 'Ningún contacto coincide con la búsqueda.' : 'Aún no hay contactos.' }}</p>
    <ul v-else class="divide-y divide-white/5 md:hidden">
      <li v-for="contact in rows" :key="contact.jid">
        <RouterLink :to="`/chats/${encodeURIComponent(contact.jid)}`" class="flex flex-col gap-1 px-4 py-4 transition duration-200 ease-out-soft hover:bg-white/5">
          <span class="flex items-center justify-between gap-2"><span class="truncate font-medium">{{ contact.customerName || contact.name || phoneOf(contact.jid) }}</span><span class="shrink-0 text-xs text-mist">{{ when(contact.lastMessageAt) }}</span></span>
          <span class="text-sm text-white/70">{{ phoneOf(contact.jid) }} · <span :class="contact.webgunUser ? 'font-mono' : 'text-mist'">{{ contact.webgunUser ?? 'sin cuenta' }}</span></span>
          <span v-if="openRequestFor(store.requests, contact.jid)" class="flex items-center gap-2 text-xs text-white/70">{{ kindLabel(openRequestFor(store.requests, contact.jid)!.kind) }}<StatusChip :status="openRequestFor(store.requests, contact.jid)!.status" /></span>
        </RouterLink>
      </li>
    </ul>
    <div v-if="rows.length" class="relative hidden overflow-x-auto md:block">
      <table class="table-base min-w-[720px]">
        <thead><tr><th>Cliente</th><th>Número</th><th>Usuario en la caja</th><th>Solicitud abierta</th><th>Último mensaje</th><th><span class="sr-only">Acciones</span></th></tr></thead>
        <tbody>
          <tr v-for="contact in rows" :key="contact.jid">
            <td class="font-medium">{{ contact.customerName || contact.name || '—' }}<p v-if="contact.customerName && contact.name && contact.name !== contact.customerName" class="text-xs font-normal text-mist">WhatsApp: {{ contact.name }}</p></td>
            <td class="whitespace-nowrap">{{ phoneOf(contact.jid) }}</td>
            <td><span v-if="contact.webgunUser" class="font-mono">{{ contact.webgunUser }}</span><span v-else class="text-mist">Sin cuenta</span></td>
            <td>
              <span v-if="openRequestFor(store.requests, contact.jid)" class="flex items-center gap-2">
                <span class="text-xs text-white/70">{{ kindLabel(openRequestFor(store.requests, contact.jid)!.kind) }}</span>
                <StatusChip :status="openRequestFor(store.requests, contact.jid)!.status" />
              </span>
              <span v-else class="text-mist">—</span>
            </td>
            <td class="whitespace-nowrap text-mist">{{ when(contact.lastMessageAt) }}</td>
            <td class="text-right">
              <span class="inline-flex gap-2">
                <RouterLink v-if="!contact.isAdmin" :to="{ path: `/chats/${encodeURIComponent(contact.jid)}`, query: { recargar: '1' } }" class="btn-ghost px-2 py-1 text-xs"><Icon name="coins" class="size-4" />Recargar</RouterLink>
                <RouterLink :to="`/chats/${encodeURIComponent(contact.jid)}`" class="btn-ghost px-2 py-1 text-xs"><Icon name="chats-circle" class="size-4" />Chat</RouterLink>
              </span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
