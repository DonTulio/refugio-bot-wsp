# Plan de desarrollo por fases

Cada fase debe terminar con un commit propio, código ejecutable, documentación de arranque, variables de entorno de ejemplo sin secretos, migraciones de base de datos si aplican y verificaciones relevantes. No se incorporarán funciones incompletas al flujo operativo; usar indicadores de activación cuando una integración todavía no esté lista.

Antes de elegir o implementar APIs de frameworks, librerías, SDK y herramientas, consultar su documentación vigente mediante Context7 (`ctx7`): resolver la biblioteca con `library` y luego consultar el concepto concreto con `docs`. Registrar en el commit las versiones y decisiones que afecten al funcionamiento.

## Fase 0: requisitos y diseño

- Consolidar reglas de negocio, estados de solicitudes, roles, manejo de errores y límites de seguridad.
- Definir arquitectura del monolito TypeScript, web administrativa, MySQL, Evolution API y worker de navegador.
- Entregable: requisitos, diagramas y decisiones abiertas identificadas. Commit de documentación.

## Fase 1: base ejecutable

Estado: implementada en el repositorio. Los flujos de operaciones y la integración con Evolution API quedan para las fases siguientes.

- Crear monolito TypeScript, web administrativa en Vue Composition API y Tailwind CSS, ORM y migraciones.
- Preparar Docker Compose local con MySQL y configuración de desarrollo; definir conexión a MySQL externo para producción.
- Incorporar autenticación administrativa, configuración por entorno, registros de eventos y arranque comprobable.
- Entregable: aplicación y base de datos levantables localmente con instrucciones. Commit funcional.

## Fase 2: WhatsApp y solicitudes

Estado: cerrada. Evolution API v2.3.7 quedó conectado a un WhatsApp real y el agente OpenAI configurado. Se verificó de extremo a extremo una solicitud de registro, su asignación al administrador, la aprobación «Ok» y las respuestas enviadas al administrador y al cliente. La operación final fue simulada: no se creó una cuenta en Webgun.

- Integrar Evolution API: recepción de mensajes, envío, archivos y correlación de respuestas.
- Registrar usuarios de WhatsApp, solicitudes, asignaciones, estados y aprobaciones en la base de datos.
- Implementar mensajes al administrador, aprobación o rechazo en lenguaje natural con validación determinista, recordatorios cada 30 minutos y protección contra duplicados.
- Entregable: flujo completo de solicitud y decisión usando una operación simulada. Commit funcional.

## Fase 3: registro en Webgun

Estado: cerrada. Se verificó de extremo a extremo una solicitud real de registro por WhatsApp: aprobación del administrador por $5.000, creación en Webgun, comprobación del modal, vínculo único del número de cliente con la cuenta y entrega de usuario, contraseña y enlace. El cliente confirmó la recepción completa. Las credenciales se cifraron mientras estuvieron pendientes de envío y se retiraron de la cola al enviarse.

- Inspeccionar con el usuario el flujo real de Webgun antes de automatizarlo.
- Implementar worker con sesión aislada por operación, cola, verificación de resultado y manejo de incertidumbre.
- Crear cuenta con saldo de bienvenida aprobado y entregar credenciales y enlace al cliente.
- Entregable: registro real comprobable de principio a fin en un entorno autorizado. Commit funcional.

## Fase 4: recargas

Estado: cerrada. La prueba real `R0BF24150` usó el WhatsApp vinculado `56966120184`, comprobante recibido, aprobación administrativa por $14.000 y recarga confirmada por el modal de WebGun. Una consulta posterior de solo lectura confirmó que el saldo pasó de $5.000 a $19.000. La solicitud y el trabajo quedaron `completed`/`done`; los avisos finales a cliente y administrador quedaron enviados por Evolution y el cliente confirmó la recepción. Después de la prueba se apagó `WEBGUN_RECHARGE_MODE` y se detuvo el worker.

Prueba de usabilidad posterior: una foto con el monto escrito en la descripción abrió `R36E1BE77` con comprobante y $12.000 en el mismo mensaje; la aprobación completó el trabajo WebGun y envió ambos avisos. La solicitud `R95D6F25A` por $15.000 quedó rechazada, avisó al cliente y no generó trabajo WebGun. El usuario retiró saldo manualmente después de la recarga aprobada, por lo que la lectura posterior de $5.000 no permite comparar el saldo antes y después de esa segunda recarga. Se volvió a apagar el modo real y se detuvo el worker.

- Configurar en la web administrativa los datos de transferencia que informa el bot.
- Recibir comprobante, enviar solicitud al administrador, confirmar monto aprobado y ejecutar recarga en Webgun.
- Entregable: recarga real comprobable, con rechazo, reintento seguro y trazabilidad. Commit funcional.

## Fase 5: retiros

Estado: cerrada. Primero se recargó $11.000 por WhatsApp en la cuenta vinculada a `56966120184`, dejando $16.000 verificados en WebGun. El cliente solicitó el retiro `R1A95FAD6` por $11.000, entregó su cuenta de destino y confirmó ambos datos. WebGun descontó $11.000; solo entonces se asignó al administrador la transferencia. El administrador confirmó el pago con comprobante, y el cliente confirmó que recibió mensaje final y archivo. El saldo posterior leído en WebGun fue $5.000, el bloqueo de retiros quedó liberado, y se apagó el modo real con el worker detenido. Antes de esta prueba, el adaptador había detenido un retiro de $10.001 por saldo insuficiente sin pulsar «Retirar» ni «Confirmar».

- Consultar saldo, aplicar mínimo de 10.001 y permitir solo un retiro pendiente por usuario.
- Solicitar al cliente los datos de destino y confirmación expresa del monto y cuenta.
- Descontar en WebGun tras comprobar saldo suficiente; después avisar al administrador para transferir.
- Registrar confirmación o comprobante del administrador para finalizar; mantener casos dudosos en revisión manual sin repetir el descuento.
- Entregable: retiro real comprobable sin ejecuciones duplicadas. Commit funcional.

## Fase 5.1: conversación y seguridad del agente

Estado: implementada. Los prompts de intención del cliente, decisión del administrador y ayuda al cliente se versionan con el código. El modelo entrega categorías estructuradas; las respuestas de ayuda y rechazo usan textos controlados por la aplicación. Se añadieron pruebas de mensajes adversariales y un aviso limitado para ráfagas de mensajes. La ejecución real de WebGun permanece sujeta a los modos de operación y a las validaciones existentes.

- Dar un tono claro, cercano y breve a los mensajes sin alterar montos, estados ni datos de transferencia.
- Tratar mensajes, citas y motivos como datos no confiables. Exigir evidencia directa de aprobación, verificar montos y conservar al administrador como responsable de cada decisión.
- Limitar llamadas al modelo y respuestas durante ráfagas; probar inyecciones de prompt, aprobación ambigua y respuestas de rechazo.
- Entregable: prompts versionados, controles deterministas, pruebas y guía operativa. Commit funcional.

## Fase 5.2: conversación continua y respuestas naturales

Estado: implementada y probada por WhatsApp. La prueba posterior reveló problemas de aprobación con monto, corrección de recargas, comprobante enviado antes del monto y consulta de saldo antes de retirar. Las correcciones se verificaron con pruebas automatizadas y una prueba integral en MySQL aislado; la lectura de saldo se comprobó en WebGun en modo de solo lectura. Falta revalidar estas correcciones en una conversación real antes de darlas por cerradas con clientes.

- Presentar Entretenimiento El Refugio en el saludo inicial. Invitar a crear una cuenta solo ante un saludo sin intención; «hola quiero jugar» abre la solicitud directamente. Reconocer cuentas vinculadas y solicitudes pendientes sin repetir preguntas.
- No anunciar un saldo de bienvenida antes de crear y verificar la cuenta. Al finalizar el registro, mostrar como sorpresa el monto real cargado y entregar usuario, contraseña y enlace. Mantener WebGun como nombre interno, fuera de los mensajes al cliente.
- Reunir hasta ocho mensajes consecutivos del mismo cliente: esperar seis segundos de silencio o, como máximo, veinte segundos desde el primero. Combinar texto, monto y comprobante en una intervención persistida en MySQL. Procesar por separado las respuestas del administrador y la confirmación expresa del retiro.
- Simular escritura antes de enviar mensajes de texto mediante el parámetro `delay` de Evolution API v2.3.7, entre 900 y 2200 ms. Conservar las validaciones de monto, comprobante, saldo, destino y aprobación existentes.
- Entregable: conversación contextual, pruebas de agrupación y reconocimiento de intención, documentación operativa y commit funcional.

### Ajustes de la fase 5.2 tras la primera prueba

- Aceptar «aprobar con 6000» como aprobación administrativa explícita, conservando la validación de administrador asignado y monto.
- En recargas, usar el último monto claro que entrega el cliente. Si lo corrige después de notificar al administrador, enviar un aviso actualizado y bloquear respuestas a avisos anteriores que no indiquen el monto vigente.
- Conservar durante 30 minutos un comprobante enviado antes del monto; reutilizarlo al abrir la recarga y eliminarlo al asociarlo. Limpiar comprobantes caducados.
- Consultar el saldo real mediante una tarea de navegador de solo lectura cuando el cliente pide retirar sin indicar monto. Informar el saldo consultado y preguntar cuánto desea retirar. Mantener el mínimo de $10.001, la confirmación de cuenta y la nueva verificación WebGun justo antes del descuento.
- Aplicar migración `0006` para las consultas de saldo y los comprobantes temporales. Commit de correcciones independiente.

## Fase 6: producción y operación

- Contenerizar los componentes propios y configurar Evolution API y MySQL externo.
- Ajustar límites de recursos, cola, observabilidad, copias de seguridad, recuperación y acceso administrativo.
- Verificar despliegue y documentar operación, actualización y recuperación.
- Entregable: despliegue reproducible y guía operativa. Commit de preparación para producción.

## Dependencias por resolver

- Entorno de producción antes de activar los flujos correspondientes de forma permanente.
