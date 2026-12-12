// Service worker mínimo: existe solo para que el panel se pueda instalar como aplicación.
// No guarda nada en caché ni funciona sin conexión: cada pedido va directo a la red.
self.addEventListener('install', () => { self.skipWaiting() })
self.addEventListener('activate', event => { event.waitUntil(self.clients.claim()) })
