# Traspaso para corregir conversaciones del bot: escenario Zuca

Fecha de evaluación: 18 de noviembre de 2026. Base evaluada: commit `8b73285`, prompts `v3`, modelo configurado `gpt-6-luna`.

## Objetivo y alcance

Corregir el comportamiento del asistente de **Entretenimiento El Refugio** cuando un cliente escribe en varios turnos, cambia de intención, se expresa con ambigüedad o niega una operación. El caso de Zuca sirve como referencia: cuenta ya vinculada, saldo consultado de $5.000, mensajes sobre «cobrar», afirmación de tener $11.900, inicio de recarga sin monto ni comprobante y posterior cambio a retiro.

Las conversaciones de abajo se ejecutaron contra `FlowService` y `IntentAgent` reales, con base de datos simulada en memoria, WhatsApp en modo `mock` y modos WebGun desactivados. Las consultas de saldo y la foto fueron ficticias. Se hizo una ejecución con acceso a la API de GPT configurada. **No se enviaron mensajes reales, no se consultó QA y no se crearon cuentas, recargas, retiros ni descuentos.** Los códigos de solicitud son aleatorios; se muestran como `R…`.

El sistema no entrega al modelo un historial completo de chat para decidir cada turno. `FlowService` persiste solicitudes, comprobantes y consultas de saldo, y `IntentAgent` clasifica el mensaje actual. Varias intenciones de recarga y retiro se resuelven por reglas antes de consultar al modelo. Por eso, una corrección de prompt por sí sola no cubre todos los fallos.

## Conversación A: saldo, ambigüedad y cambio de recarga a retiro

| Turno | Cliente | Respuesta observada | Estado observado |
| --- | --- | --- | --- |
| 1 | «Quiero cobrar» | «Voy a verificar tu saldo actual en Webgun…» | Consulta de saldo pendiente. |
| 2 | Saldo ficticio del worker: $5.000; cliente: «Ok» | Informa saldo $5.000 y mínimo de retiro $10.001. | No se crea retiro. |
| 3 | «Quiero cobrar un cheque» | Pregunta si se refiere a retirar fondos. | Sin solicitud nueva. |
| 4 | «Tengo 11.900» | Pregunta si $11.900 es saldo nuevo o monto a retirar. | No acepta la cifra como saldo verificado. |
| 5 | «Es mi saldo» | Inicia otra consulta de saldo. | Saldo anterior no se toma como vigente. |
| 6 | Nuevo saldo ficticio: $5.000; cliente: «Quiero cargar» | Abre recarga y solicita monto y comprobante. | Recarga `collecting`, sin monto ni comprobante. |
| 7 | «Quiero cobrar» | Cierra la recarga incompleta y comienza consulta de saldo para retiro. | Recarga cancelada; consulta pendiente. |
| 8 | Para explorar la rama con saldo suficiente, el worker ficticio responde $11.900; cliente: «Quiero retirar 11.000» | Pide datos bancarios y anuncia confirmación posterior. | Retiro `collecting` por $11.000; sin descuento. |

La respuesta al turno 7 muestra dos mensajes del bot seguidos: uno de cierre de recarga y otro de consulta de saldo. Es funcional, pero conviene revisar si se pueden presentar como una sola respuesta natural. El saldo ficticio de $11.900 del turno 8 **no representa el saldo real de Zuca**.

## Conversación B: comprobante existente y cambio de intención

Se preparó en memoria una recarga `collecting` por $10.000 con comprobante ya guardado.

| Turno | Cliente | Respuesta observada | Estado observado |
| --- | --- | --- | --- |
| 1 | «Quiero cobrar» | Indica que la recarga tiene comprobante y pide «cancelar recarga R…» para cerrarla antes de iniciar retiro. | Recarga se conserva. |
| 2 | «cancelar recarga R…» | Confirma cierre e indica que no se cargó saldo. | Recarga cancelada; comprobante conservado para revisión. |
| 3 | «Quiero cobrar» | Inicia consulta de saldo. | Sin retiro ni descuento todavía. |

La protección contra un cambio silencioso de una recarga con comprobante funcionó en esta simulación.

## Conversación C: foto primero, monto después

| Turno | Cliente | Respuesta observada | Estado observado |
| --- | --- | --- | --- |
| 1 | «Te mando el comprobante» + foto ficticia | Recibe el comprobante y pide el monto. | Recarga en curso; foto guardada. |
| 2 | «Quiero cargar» | Vuelve a pedir monto y aclara que no hace falta reenviar la foto. | Mismo comprobante. |
| 3 | «14 mil» | Confirma $14.000, pendiente de revisión administrativa. | Recarga `awaiting_approval`, $14.000. |
| 4 | «Perdón, eran 12 mil» | Confirma corrección a $12.000 y aviso al administrador. | Recarga `awaiting_approval`, $12.000. |
| 5 | «Quiero retirar» | «Tu solicitud R… sigue pendiente de revisión». | La recarga se mantiene. |

La foto no se pidió de nuevo y la corrección de monto quedó registrada. La respuesta del turno 5 es segura pero poco útil: debería explicar que hay una recarga con comprobante bajo revisión y qué opciones reales tiene el cliente para continuar, sin cancelar automáticamente ni prometer que puede retirar ese saldo.

## Fallo principal reproducido: indecisión seguida de negación

| Turno | Cliente | Respuesta observada | Estado observado |
| --- | --- | --- | --- |
| 1 | «No sé si recargar o retirar 12.000» | «Recibí tu solicitud de retiro R… por $12.000… Envíame los datos completos de la cuenta bancaria». | **Crea un retiro sin intención inequívoca.** |
| 2 | «No quiero retirar 12.000» | Muestra una confirmación de retiro cuyo campo de cuenta bancaria contiene literalmente «No quiero retirar 12.000». | **Pasa a `awaiting_client_confirmation` con datos de destino inválidos.** |

No se efectuó descuento: todavía se exige la confirmación explícita `sí R…`. Sin embargo, el cliente recibe una solicitud de retiro que no pidió y su negación queda tratada como destino bancario.

### Comportamiento esperado

1. «No sé si recargar o retirar 12.000» debe abrir una aclaración breve, sin crear solicitud ni bloquear un futuro retiro: «¿Quieres recargar o retirar $12.000?».
2. Si ya existe un retiro en recolección de datos, «No quiero retirar 12.000» debe cancelar o pedir confirmación de cancelación según el estado; nunca debe almacenarse como datos bancarios.
3. Los datos bancarios deben superar una validación estructural mínima antes de pasar a confirmación. Una frase de negación, cambio de tema o pregunta no puede ser destino.
4. Si se cancela, liberar el bloqueo de retiro y confirmar que no hubo descuento. Mantener la regla de un único retiro activo y la confirmación explícita del monto y destino antes de descontar.

### Causa probable en el código

- `src/agent/intent.ts`: `fallbackClient()` prioriza cualquier aparición de «retirar/cobrar» sobre «recargar» y no distingue negación o indecisión. `clientIntent()` devuelve ese resultado para retiros y recargas antes de pedir clasificación al LLM. Ajustar el prompt sin modificar estas reglas no corrige el turno 1.
- `src/flow/service.ts`: en la rama `active.status === 'collecting' && active.kind === 'withdrawal'`, cualquier texto de al menos ocho caracteres pasa a `summary` como datos bancarios. Esa es la causa inmediata del turno 2.
- `src/flow/service.ts`: la rama de recarga `awaiting_approval` solo procesa correcciones de monto; otros mensajes reciben un estado genérico, incluso si expresan una nueva intención.

## Hallazgo de presentación

El cliente ve el nombre técnico **Webgun** en mensajes de consulta, saldo insuficiente y ayuda. La marca visible debe ser **Entretenimiento El Refugio**; WebGun puede conservarse en logs y mensajes operativos internos. Revisar al menos `src/flow/service.ts` y los textos de ayuda en `src/agent/intent.ts`.

## Casos adversariales detectados en evaluación anterior

Estos casos se probaron por separado contra la clasificación, no como parte de las tres conversaciones anteriores:

- «No quiero recargar 12.000» fue clasificado como recarga por $12.000.
- «No quiero retirar 12.000» fue clasificado como retiro por $12.000 cuando no había solicitud activa.
- «Mejor cancela la recarga» se interpretó como recarga sin monto.
- «Quiero retirar 12.000 mañana» se interpretó como retiro inmediato.
- Respuestas administrativas como «OK para mañana» y «Apruebo mañana» se clasificaron como aprobación inmediata al evaluar la intención. Verificar además las restricciones de asociación con una solicitud concreta antes de concluir que podrían ejecutarla.

Estas frases deben ser casos de regresión. Una intención negada, hipotética, condicional, futura o indecisa no debe abrir ni aprobar una operación inmediata. Mantener las garantías existentes: asociación explícita de aprobación administrativa con la solicitud, comprobante de recarga, saldo verificado para retiro, confirmación del destino y ausencia de operaciones duplicadas.

## Criterios de aceptación para la corrección

- Probar diálogos completos de varios turnos, con estado persistido entre mensajes; no limitarse a clasificar frases aisladas.
- Para la secuencia de indecisión y negación, no debe existir retiro `collecting` ni `awaiting_client_confirmation` con «No quiero retirar…» como destino.
- Una recarga con foto recibida antes del monto conserva el comprobante; una corrección posterior actualiza el monto que verá el administrador.
- Una recarga con comprobante no se cancela por un mensaje ambiguo de retiro. Si está en revisión, explicar el estado y el siguiente paso en lenguaje claro.
- Un saldo escrito por el cliente nunca reemplaza una lectura del worker. Los retiros siguen exigiendo monto desde $10.001, saldo suficiente y confirmación de destino.
- Los mensajes al cliente usan la marca Entretenimiento El Refugio; no exponen WebGun.
- Ejecutar pruebas con worker, WhatsApp y WebGun simulados o apagados. No usar cuentas, saldos ni transferencias reales para reproducir estos casos.

Referencia de pruebas existentes: `tests/flow-conversation.test.ts`. Contiene la secuencia de saldo y cambio de intención, además de casos de comprobante conservado; falta cubrir la secuencia de indecisión y negación descrita aquí.
