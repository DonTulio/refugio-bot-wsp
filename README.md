# Entretenimiento Refugio

Monolito TypeScript con API Fastify, administración Vue y MySQL. Integra solicitudes por WhatsApp mediante Evolution API, registro y recargas en WebGun mediante un worker de navegador, y retiros preparados tras confirmación del cliente. El modo real de cada operación se controla por separado con variables de entorno. Las fases están en [FASES.md](FASES.md).

## Requisitos locales

- Node.js 22 o superior y npm.
- Docker con Compose para MySQL local.

## Arranque de desarrollo

1. Copiar `.env.example` a `.env`. Sustituir `SESSION_SECRET` por un valor aleatorio de al menos 32 caracteres. Para generarlo: `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`.
2. Ejecutar `docker compose up -d mysql`. MySQL se publica solo en `127.0.0.1:3307`; se puede cambiar con `MYSQL_HOST_PORT` y ajustar `DATABASE_URL`.
3. Ejecutar `npm ci` y `npm run db:migrate`.
4. Crear el primer administrador con `npm run admin:create -- nombre_usuario`. La contraseña se solicita por terminal y no se muestra. Si `INITIAL_ADMIN_WHATSAPP` está definido en `.env`, el número se vincula al crear la cuenta; también se puede indicar como segundo argumento.
5. Ejecutar `npm run dev`. Abrir `http://localhost:5173`. Vite envía `/api` al servidor en `127.0.0.1:3000`.

En el panel, guardar primero el número de WhatsApp del administrador. Con `WHATSAPP_MODE=mock`, usar «Simular mensaje entrante» para probar mensajes de un cliente y respuestas del administrador sin enviar nada por WhatsApp. El comando `npm test` comprueba reglas de interpretación y formato del webhook.

La contraseña local de MySQL del ejemplo es solo para desarrollo. Si se cambia `MYSQL_PASSWORD` en Compose, actualizar también `DATABASE_URL` en `.env`. No versionar `.env` ni credenciales.

## Compilación y ejecución

- `npm run build`: compila la web y el servidor.
- `npm start`: sirve la API y la web compilada desde un solo proceso en `http://127.0.0.1:3000`.
- `npm run db:generate`: genera una migración después de cambiar `src/db/schema.ts`; revisar el SQL antes de aplicarlo.
- `npm run db:migrate`: aplica migraciones pendientes mediante una conexión dedicada que se cierra al terminar.
- `GET /api/health/live` comprueba que el proceso responde; `GET /api/health/ready` comprueba MySQL y la tabla administrativa.

## Imagen Docker

Construir con `docker build -t entretenimiento-refugio:phase1 .`. La imagen contiene la web compilada, el servidor y las migraciones, sin herramientas de desarrollo. Antes de iniciar una versión nueva, ejecutar una vez `node dist/db/migrate.js` desde la imagen con la misma configuración de base de datos. Después iniciar `node dist/server/main.js` con `DATABASE_URL`, `SESSION_SECRET`, `HOST=0.0.0.0`, `PORT=3000` y, si corresponde, `DATABASE_SSL=true` y `DATABASE_SSL_CA_FILE` montado en el contenedor. La base MySQL de producción es externa y no forma parte de esta imagen.

El primer administrador también puede crearse desde la imagen con `node dist/scripts/create-admin.js nombre_usuario` en una terminal interactiva conectada a la misma base. No pasar su contraseña como argumento ni variable de entorno.

## Entorno QA en dos servidores

La rama `qa` tiene una configuración separada para app y Evolution en el servidor 1, MySQL de intranet en el servidor 2 y Nginx del host como proxy HTTPS. `python3 scripts/qa_setup.py bundle` crea un ZIP mínimo sin secretos; en el servidor, `python3 scripts/qa_setup.py configure` genera los archivos de entorno y Nginx. Consulta [deploy/QA.md](deploy/QA.md) para el inicio HTTP de Certbot y el paso a HTTPS. `compose.qa.yaml` no crea MySQL local; `compose.qa.mysql-tls.yaml` permite añadir TLS cuando esté disponible. `main` conserva el flujo de desarrollo.

## Evolution API y agente

Evolution API v2.3.7 se ejecuta en Docker con PostgreSQL y Redis propios; el MySQL de esta aplicación permanece separado. Copiar `.env.evolution.example` a `.env.evolution` y reemplazar `EVOLUTION_DB_PASSWORD`, `EVOLUTION_AUTH_KEY` y `EVOLUTION_WEBHOOK_SECRET` con valores aleatorios distintos. Este archivo está ignorado por Git.

Iniciar Evolution con `docker compose --env-file .env.evolution -f compose.evolution.yaml up -d`. El administrador puede abrir `http://localhost:8080/manager`, crear o usar la instancia `refugio` y enlazar el WhatsApp manualmente. El proyecto ya sabe comunicarse con esa instancia; el enlace del número no se automatiza.

Para activar el modo WhatsApp real, ajustar `.env` a `WHATSAPP_MODE=evolution` y `ALLOW_SIMULATION_WHATSAPP=true`. El segundo valor obliga a reconocer que todavía se enviarán **mensajes de simulación**. La aplicación necesita `EVOLUTION_BASE_URL`, `EVOLUTION_API_KEY`, `EVOLUTION_INSTANCE` y `EVOLUTION_WEBHOOK_SECRET`; usando ambos archivos Compose, la clave y el secreto se toman de `.env.evolution`. Antes de arrancar el bot, crear el administrador con `npm run admin:create -- admin` y vincular su número mediante `INITIAL_ADMIN_WHATSAPP` en `.env` o desde la web.

El backend rechaza el arranque en modo Evolution si no existe al menos un administrador con número de WhatsApp vinculado.

La configuración conjunta en Docker se valida y levanta con `docker compose --env-file .env --env-file .env.evolution -f compose.yaml -f compose.evolution.yaml --profile app up -d --build`. Antes del primer arranque de `app`, aplicar migraciones con `docker compose --env-file .env --env-file .env.evolution -f compose.yaml -f compose.evolution.yaml --profile app run --rm app node dist/db/migrate.js`. El webhook por instancia debe usar la URL `http://app:3000/api/webhooks/evolution`, el evento `MESSAGES_UPSERT`, `byEvents=false`, `base64=true` y el encabezado `x-webhook-secret` con el valor de `EVOLUTION_WEBHOOK_SECRET`. Después de compilar, `npm run evolution:webhook` configura este webhook desde el host con los valores de `.env.evolution`. Se puede volver a ejecutar después de reiniciar Evolution.

La clave de OpenAI es una **API key de OpenAI Platform**, distinta del acceso a ChatGPT. Añadir `OPENAI_API_KEY` al entorno del backend para activar el agente. El modelo predeterminado es `gpt-6-luna`, configurable con `OPENAI_MODEL`. Sin clave, el sistema usa interpretación local conservadora para las pruebas. El modelo no recibe herramientas ni puede aprobar operaciones por sí solo.

Los mensajes entrantes se deduplican por instancia e ID. Las respuestas del administrador se asocian por código de solicitud, cita del mensaje o, si solo hay una pendiente asignada, por esa solicitud. Las decisiones se aplican con actualización condicional para evitar duplicar una operación. Las salidas se reintentan; si Evolution confirma un envío y el proceso cae antes de registrar ese resultado, podría repetirse un **mensaje**, aunque no una aprobación. Los comprobantes se guardan temporalmente en MySQL hasta enviarse al administrador y luego se eliminan del registro de mensajes.

Las respuestas breves e inequívocas del administrador, como «sí», «Ok», «rechazo» y «sí, con 10000», se interpretan directamente para que no dependan de la disponibilidad o variación del modelo. Las respuestas con observaciones siguen pasando por el agente y por las validaciones de monto y estado.

En la fase 5.1, los prompts del cliente y del administrador están versionados en `src/agent/prompts.ts`. El modelo devuelve únicamente categorías JSON para intención, decisión y tema de ayuda. Los mensajes de ayuda y rechazo se redactan desde plantillas del backend: el modelo no puede inventar cuentas bancarias, saldos, enlaces ni confirmaciones. Una aprobación requiere una expresión afirmativa directa del administrador asignado; citas, señales contradictorias, múltiples montos e instrucciones para alterar las reglas se dejan sin decisión. El administrador debe responder con «sí», «rechazo: motivo» o una aprobación inequívoca con un solo monto. Si el cliente envía más de ocho mensajes en un minuto, el bot avisa una sola vez por minuto y espera al siguiente intervalo antes de procesar otra solicitud. La entrada admite como máximo 30 mensajes por número y minuto antes de guardar en MySQL; este límite es por proceso y debe complementarse con un control compartido si se despliegan varias réplicas. Estas barreras reducen riesgos de abuso, pero la revisión humana del comprobante y la confirmación bancaria siguen siendo obligatorias.

«Quiero jugar», «empezar a jugar» y expresiones equivalentes abren una solicitud de registro si el WhatsApp no tiene cuenta vinculada. Si ya la tiene, el bot informa el número de cuenta y ofrece recarga o retiro. Una petición explícita de recarga o retiro conserva esa intención aunque mencione jugar.

### Conversación de la fase 5.2

El bot saluda como **Entretenimiento El Refugio**. Si un número nuevo escribe solo «hola» y el registro está habilitado para ese número (o se usa el modo local de simulación), invita a crear la cuenta; una respuesta afirmativa a esa invitación durante las siguientes 24 horas abre el registro. Si el registro real está apagado, informa que aún no se crean cuentas por WhatsApp. Si escribe «hola quiero jugar», reconoce la intención directamente; los modos de operación siguen determinando si la solicitud puede ejecutarse. Si ya hay cuenta vinculada, saluda con el usuario y ofrece ayuda para recarga o retiro; si hay una solicitud activa, informa su estado. Una consulta de saldo no inicia una recarga. El saldo de bienvenida se presenta como sorpresa únicamente en el mensaje de credenciales, una vez que WebGun confirmó el registro y el monto real.

Antes de arrancar esta versión, aplicar la migración `0005`, que añade un índice para consultar por número y estado sin recorrer toda la bandeja. Los mensajes de cada cliente permanecen en MySQL hasta que transcurran seis segundos sin otro mensaje o veinte segundos desde el primero; se agrupan hasta ocho por intervención. Esto permite combinar «quiero recargar», «14 mil» y la foto del comprobante antes de responder. Las decisiones del administrador y la confirmación exacta de monto y destino de un retiro se procesan individualmente. El ciclo de procesamiento es de dos segundos, por lo que puede haber una pequeña espera adicional. Evolution API v2.3.7 muestra «escribiendo…» antes de cada texto mediante `delay` (900 a 2200 ms). No se añadió otra dependencia. Las pruebas automatizadas cubren agrupación e intención; falta validar la sensación de conversación con WhatsApp real. Los modos reales de WebGun siguen controlados por sus variables existentes.

**Correcciones posteriores a la prueba:** aplicar también la migración `0006` antes de actualizar app y worker. «Aprobar con 6000» se interpreta como aprobación explícita del administrador asignado. Durante una recarga, el último monto claro sustituye al anterior. Si el cliente lo cambia después de que llegó al administrador, este recibe un aviso nuevo; un «sí» respondido al aviso antiguo no ejecuta el monto nuevo. El comprobante puede llegar antes que el monto: se conserva hasta 30 minutos, se usa una sola vez en la recarga y después se elimina. El bot no debe pedir que se reenvíe una foto ya guardada.

Si un cliente vinculado dice «quiero retirar» sin monto, la aplicación encola una lectura de saldo en el worker. El navegador inicia sesión, lee el balance del formulario de retiro y cierra sin pulsar «Retirar» ni «Confirmar». El bot comunica ese saldo consultado y pregunta el monto; puede haber cambios posteriores por juego u otras operaciones. Un monto superior al saldo consultado se rechaza antes de abrir la solicitud, y **el worker vuelve a comprobar el saldo inmediatamente antes del descuento real**, además de exigir mínimo, cuenta de destino y confirmación expresa. La consulta no crea retiro ni bloquea saldo por sí sola. La cola de consulta y los comprobantes temporales se limpian con límites de tiempo; la prueba integral se hizo en una base MySQL aislada y la lectura WebGun se verificó sin modificar fondos.

## Registro Webgun (fase 3)

El worker usa Playwright 1.64.1 y Chromium dentro de la imagen oficial `mcr.microsoft.com/playwright:v1.64.1-noble`. El formulario de creación se encuentra dentro del iframe WebGun y solo solicita el monto. Tras pulsar «Crear», el worker comprueba que el modal muestre usuario numérico, contraseña, monto exacto y un enlace HTTPS bajo `WEBGUN_ACCESS_ORIGIN`. Abre una sesión nueva para cada operación y cierra el navegador al terminar.

En `.env` local, configurar `WEBGUN_URL`, `WEBGUN_USERNAME`, `WEBGUN_PASSWORD`, `WEBGUN_ACCESS_ORIGIN` y una clave aleatoria `WEBGUN_MESSAGE_KEY` de al menos 32 caracteres. `.env` no entra en Git ni en el contexto de construcción Docker; Compose pasa las credenciales solo al contenedor del worker. La aplicación recibe únicamente la clave para cifrar y enviar las credenciales del cliente. Conservar esa clave mientras haya mensajes de acceso pendientes de entrega.

Aplicar la migración `0002` antes de usar el worker. El modo predeterminado `WEBGUN_REGISTRATION_MODE=off` mantiene las operaciones simuladas. Para activar registros reales en un entorno autorizado, cambiarlo a `live` y levantar juntos `app` y `webgun-worker` con los perfiles `app` y `webgun`. La cuenta Webgun queda vinculada de forma única al WhatsApp del cliente; la web administrativa muestra el número de cuenta. El mensaje con contraseña y enlace se guarda cifrado mientras está pendiente y se elimina de la cola tras enviarse. Si un envío falla, el administrador puede reintentarlo desde el panel.

Para permitir una sola cuenta de prueba, definir también `WEBGUN_REGISTRATION_ALLOWLIST` con el número de WhatsApp autorizado, incluido el código de país. El filtro se aplica tanto al flujo de aprobación como al worker. Los demás registros permanecen simulados. Después de la prueba, volver a `WEBGUN_REGISTRATION_MODE=off` y detener `webgun-worker`.

```bash
docker compose --env-file .env --env-file .env.evolution -f compose.yaml -f compose.evolution.yaml --profile app --profile webgun up -d --build app webgun-worker
```

Los trabajos se procesan de uno en uno. Si el navegador falla antes del envío del formulario, el worker puede reintentar. Desde que se intenta pulsar «Crear», cualquier resultado incierto pasa a `needs_review` y se avisa al administrador; no se genera otra cuenta automáticamente.

## Recargas WebGun (fase 4)

Aplicar la migración `0003` antes de arrancar la versión nueva. En la web administrativa, guardar el texto de transferencia que recibirá el cliente (titular, RUT, banco, tipo y número de cuenta). Mientras esté vacío, el bot no abre recargas. El flujo requiere que el WhatsApp ya tenga una cuenta WebGun vinculada, monto y comprobante JPG, PNG, WebP o PDF. El comprobante se envía al administrador, quien verifica la transferencia y aprueba, rechaza o cambia el monto por WhatsApp.

`WEBGUN_RECHARGE_MODE=off` es el valor predeterminado. En Evolution, con este valor el bot no entrega datos bancarios ni abre solicitudes de recarga. Para una prueba autorizada, configurar `WEBGUN_RECHARGE_ALLOWLIST` con el número del cliente y activar `WEBGUN_RECHARGE_MODE=live` tanto en `app` como en `webgun-worker`. El worker abre una sesión nueva, busca el usuario vinculado en el formulario de recarga, lee el saldo mostrado, escribe el monto aprobado y envía el formulario. Solo confirma al cliente si el modal devuelve el mismo usuario y monto. Si el resultado tras el envío no puede verificarse, marca `needs_review` y exige revisión manual antes de cualquier reintento. Apagar el modo y detener el worker después de la prueba.

La fase se verificó con una recarga real de prueba por $14.000: comprobante, aprobación, modal de WebGun, saldo de $5.000 a $19.000 y avisos por WhatsApp recibidos. Al terminar se apagó el modo real y se detuvo el worker. Para nuevas pruebas, activar `live` solo para el WhatsApp seleccionado y confirmar la transferencia antes de aprobar.

El cliente puede iniciar una recarga con la foto del comprobante y un texto como «quiero cargar 14 mil» en el mismo mensaje. También se reconocen «14.000», «14 lucas», «14k» y la errata frecuente «14 mio». Si llega la foto sin monto, se conserva y se pide solo el monto; si llega el monto sin foto, se pide solo el comprobante. En ningún caso se ejecuta WebGun sin aprobación del administrador.

## Retiros WebGun (fase 5)

Aplicar la migración `0004` antes de usar esta versión. `WEBGUN_WITHDRAWAL_MODE=off` mantiene desactivados los retiros reales por WhatsApp. Para una prueba autorizada, definir `WEBGUN_WITHDRAWAL_ALLOWLIST` con el WhatsApp del cliente y activar el modo `live` en app y worker. La solicitud requiere una cuenta WebGun vinculada, un monto desde $10.001 y datos bancarios de destino. El bot muestra al cliente el monto y los datos que entregó y exige su confirmación expresa antes de consultar y descontar. Una restricción única en MySQL impide un segundo retiro pendiente para ese WhatsApp.

El worker abre una sesión nueva, consulta el balance mostrado por WebGun y cancela el proceso con aviso de saldo insuficiente si no alcanza. En caso contrario, comprueba el monto del modal «Confirmar retiro», pulsa «Confirmar» una sola vez y verifica usuario y monto en el modal final. **Solo después del descuento confirmado** se asigna al administrador la transferencia bancaria, con los datos confirmados por el cliente. El administrador responde por WhatsApp «transferido» o envía un comprobante; entonces se avisa al cliente y se libera su bloqueo de retiros. Si informa un problema, la solicitud queda en revisión, sin devolución automática ni nuevo descuento. Los datos corregidos del cliente se entregan al administrador para resolverla manualmente.

Un resultado incierto después de pulsar «Confirmar» permanece en revisión y no se reintenta automáticamente. Tras comprobar manualmente WebGun, el administrador responde con el código «descuento confirmado» para continuar con la transferencia o «sin descuento» para cerrar sin pago y liberar otra solicitud. Estas respuestas no vuelven a usar el formulario.

La fase se verificó con un retiro real de $11.000: el saldo pasó de $16.000 a $5.000, el administrador transfirió después del descuento y envió su comprobante, y el cliente confirmó la recepción del mensaje y archivo. Tras la prueba se volvió a `WEBGUN_WITHDRAWAL_MODE=off` y se detuvo el worker.

No ejecutar migraciones simultáneas desde varias réplicas. Guardar una copia de seguridad de la base antes de migraciones de producción. El proceso cierra el servidor y el pool MySQL al recibir SIGTERM o SIGINT.

## Acceso y datos

La contraseña administrativa se guarda con scrypt y sal aleatoria. Las sesiones usan una cookie HttpOnly, SameSite Strict y Secure en producción; el token se guarda como hash en MySQL y se revoca al cerrar sesión. Las operaciones autenticadas que cambien datos deben validar el token CSRF. La API limita el tamaño de las peticiones y los intentos de inicio de sesión por IP.

La configuración del pool MySQL limita conexiones y cola de espera; los errores de conexión no se convierten en reintentos automáticos de operaciones de dinero. Los eventos de acceso y cierre de sesión quedan registrados en `audit_events`.

## Documentación consultada

Las fases 1 a 5 verificaron con Context7 las guías de Fastify, Drizzle ORM, Vue, Tailwind CSS, Evolution API, MySQL2, OpenAI API y Playwright. La elección de [GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna) se basa en la documentación oficial del modelo. Las versiones instaladas quedan fijadas en `package-lock.json`; Playwright y la imagen del worker usan la misma versión.
