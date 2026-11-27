# Plan por fases: puntos ficticios y mensajes

Estado: propuesta para revisión. Fecha: 27 de noviembre de 2026.

## Alcance confirmado

WebGun gestiona **puntos ficticios sin valor monetario**. El registro crea una cuenta y le asigna puntos; la recarga suma puntos; el retiro busca la cuenta y resta puntos, que vuelven al sistema. Ninguna de esas acciones mueve dinero. Este documento usa «retiro» solo con ese significado.

**Responsabilidades.** El backend recibe solicitudes, registra estados y automatiza en WebGun la creación de cuentas y los cambios de puntos. El administrador **solo revisa y aprueba o rechaza**. Ningún componente verifica, ejecuta ni evalúa transferencias bancarias; el administrador tampoco hace transferencias. Las fotografías, si se conservan, son material recibido para revisión humana y no comprobantes validados por una entidad financiera.

**Discrepancia del repositorio.** `README.md`, `REQUISITOS.md` y algunas ramas de código aún contienen palabras como «CLP», «transferencia», «cuenta bancaria» y «pago pendiente». Son referencias heredadas que deben inventariarse y corregirse; **no son una descripción del alcance confirmado**. La etiqueta «CLP» de la interfaz externa tampoco convierte por sí sola los puntos en dinero.

La URL que se enviará al cliente será una **dirección pública fija**, sin credenciales, token de sesión ni acceso automático. Una futura recuperación de cuenta será un trabajo distinto.

Cada fase termina con un commit propio, documentación actualizada y pruebas relevantes. No activar una fase posterior si su condición de entrada no se cumple. Para cambios que dependan de APIs o bibliotecas, consultar la documentación vigente mediante Context7 antes de implementar, según `AGENTS.md` y `FASES.md`.

## Fase T0: documentar el significado de cada operación

**Objetivo.** Dejar como contrato del proyecto la definición de registro, recarga y retiro de puntos ficticios, y el papel limitado del administrador.

**Trabajo.** Actualizar los requisitos y elaborar un inventario de mensajes, estados, campos y pantallas que contradicen el alcance confirmado. Revisar `REQUISITOS.md`, `FASES.md`, `README.md`, `src/flow`, `src/webgun`, la web administrativa y la base de datos. Definir qué se conserva de los datos históricos sin borrarlos en esta fase.

**Salida verificable.** Matriz «se conserva / se renombra / se elimina» por flujo. El documento explica expresamente que «retirar» resta puntos y los devuelve al sistema, sin pago a terceros. Los términos heredados quedan identificados para corregirlos en T1.

**Condición para las fases de experiencia.** Confirmar también que los puntos no se usan para apuestas. Si se usan para apuestas, detener T3–T5 y revisar el alcance antes de mejorar acceso o interacción.

**Commit.** Requisitos y decisiones de alcance; sin cambios operativos.

## Fase T1: corregir referencias y estados heredados

**Objetivo.** Hacer coincidir las respuestas y estados del sistema con las operaciones de puntos, sin insinuar pagos o validaciones financieras inexistentes.

**Trabajo.** Mantener desactivados los modos reales mientras se corrigen mensajes que muestran instrucciones de pago, piden cuentas bancarias o esperan una transferencia. Conservar la operación «Retirar» de WebGun como resta de puntos, sujeta a las validaciones de saldo y aprobación ya definidas. Definir el propósito y la retención de fotografías que el administrador revisa; no atribuirles una validación financiera inexistente. Tratar las solicitudes antiguas pendientes sin reinterpretarlas silenciosamente y conservar la auditoría necesaria.

**Salida verificable.** Una prueba de extremo a extremo en entorno aislado confirma que el bot no pide datos bancarios ni crea estados de pago pendiente. Las tres acciones cambian exclusivamente puntos en WebGun tras la decisión correspondiente. Si recibe una fotografía prevista por T0, la conserva para revisión del administrador sin afirmar que fue verificada por una entidad financiera.

**Commit.** Aislamiento de flujos, migraciones si hacen falta, pruebas y guía de arranque.

## Fase T2: modelo de solicitudes de puntos

**Objetivo.** Definir solicitudes de alta, suma y resta de puntos con nombres y estados coherentes con el alcance confirmado.

**Trabajo.** Definir unidades de puntos, límites, estados e historial. En una recarga, el administrador puede aprobar, rechazar o indicar una cantidad distinta de puntos **antes** de confirmar. En un retiro, la cantidad se resta de la cuenta y vuelve al sistema, sin cuenta de destino. La cantidad final debe quedar visible en el registro y aplicarse una sola vez. Mantener un responsable por solicitud, control de duplicados y revisión de resultados inciertos. El identificador interno se conserva para auditoría y correlación, aunque el cliente no lo vea.

**Salida verificable.** Pruebas con cantidades corregidas, respuestas duplicadas, administradores simultáneos y fallas del worker. El saldo de puntos refleja una única suma o resta por solicitud; ninguna cantidad cambia después de ejecutarse.

**Commit.** Modelo, migración y pruebas de estados.

## Fase T3: acceso público y vinculación

**Objetivo.** Dar al cliente una ruta estable para volver a la plataforma sin reenviar una credencial de sesión.

**Trabajo.** Configurar una URL pública fija y validada. Enviarla cuando una persona con cuenta vinculada pide acceso o inicia una conversación sin otra solicitud, y al terminar una suma o resta de puntos cuando corresponda. Para una persona sin cuenta, responder con el estado del alta y los pasos permitidos. Evitar mensajes repetidos dentro de una misma conversación. No enviar contraseñas ni enlaces de acceso automático en estas respuestas.

**Salida verificable.** Pruebas para número vinculado, número nuevo, saludo, petición explícita de acceso, solicitud pendiente y URL ausente o inválida. El enlace enviado nunca contiene tokens ni credenciales.

**Commit.** Configuración de URL, flujo de WhatsApp y pruebas.

## Fase T4: mensajes breves para clientes

**Objetivo.** Una idea por mensaje y el menor número de mensajes compatible con claridad y seguridad.

**Trabajo.** Revisar saludo, alta, solicitud de puntos, rechazo, espera y resultado. Ocultar el código interno en los mensajes ordinarios al cliente. Mantener instrucciones claras de confirmación o corrección cuando sean necesarias; no quitar una confirmación imprescindible solo para reducir texto. El agente puede ayudar a redactar, pero el backend determina el estado, la cantidad y el siguiente paso permitido.

**Salida verificable.** Pruebas de conversaciones de varios turnos: el cliente entiende qué pasó y qué puede hacer después; no recibe un código interno ni mensajes redundantes. Los rechazos no prometen puntos ni resultados no confirmados.

**Commit.** Textos, prompts acotados y pruebas de conversación.

## Fase T5: mensajes y decisión del administrador

**Objetivo.** Solicitudes de aprobación fáciles de leer y avisos que informen solo resultados útiles.

**Trabajo.** Una solicitud de aprobación debe mostrar persona, tipo de acción y cantidad propuesta en lenguaje simple. Al decidir, el administrador puede aceptar la cantidad o escribir otra cantidad de puntos; una cifra ambigua exige aclaración antes de ejecutar. Suprimir avisos del tipo «se iniciará el proceso» y enviar el resultado final. Mantener avisos excepcionales cuando una tarea falle, quede incierta o requiera intervención; de lo contrario, un silencio podría ocultar un problema.

**Salida verificable.** Pruebas de aprobación con cantidad modificada, rechazo, respuesta ambigua, aviso antiguo, duplicados y error de ejecución. La asignación final coincide con la última decisión válida y el administrador recibe un único resultado normal.

**Commit.** Flujo administrativo, textos y pruebas.

## Fase T6: revisión integral y entrega de QA

**Objetivo.** Verificar que los seis ajustes de experiencia funcionan juntos en la versión de puntos virtuales.

**Trabajo.** Probar conversaciones completas en memoria y en QA aislado con usuarios de prueba: nuevo usuario, usuario vinculado que borró el chat, suma de puntos aprobada con cantidad corregida, resta de puntos, rechazo, reintento, administrador que no responde y error del worker. Revisar longitud de mensajes con personas no técnicas. Comprobar que no salen enlaces de sesión, instrucciones de pago, afirmaciones de verificación financiera ni pedidos de cuenta bancaria. Actualizar `README.md`, `REQUISITOS.md`, `FASES.md` y la guía de despliegue para que la versión vigente no contradiga el código.

**Salida verificable.** Evidencia de pruebas, lista de incidencias resueltas y procedimiento de despliegue/reversión. Activación gradual solo tras pasar los criterios de T0 y T1.

**Commit.** Correcciones finales y documentación de QA.

## Mapa de las seis mejoras solicitadas

| Mejora | Fase principal |
| --- | --- |
| Cliente: mensajes cortos y directos | T4 |
| Cliente: sin código interno y menos mensajes | T4, con trazabilidad definida en T2 |
| Cliente: URL fija al pedir acceso, volver al chat y tras sumar o restar puntos | T3 |
| Administrador: mensajes cortos y precisos | T5 |
| Administrador: avisos de resultado, sin avisos de inicio | T5 |
| Administrador: ajustar cantidad al aprobar | T2 y T5 |
