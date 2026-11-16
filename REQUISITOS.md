# Requisitos iniciales: entretenimiento-refugio

Estado: borrador de levantamiento, 15 de noviembre de 2026.

La implementación y los criterios de entrega por etapa se describen en [FASES.md](FASES.md). Cada fase tendrá un commit funcional; antes de desarrollar integraciones se consultará documentación vigente mediante Context7.

## Objetivo y sistemas

Automatizar por WhatsApp las solicitudes de registro, recarga y retiro que hoy se gestionan en Webgun, dentro de `https://micaja.cc/ltcashier/`. La conversación usará un agente GPT y la conexión de WhatsApp prevista es Evolution API. Webgun no ofrece una API conocida: las operaciones se ejecutarán mediante automatización de su interfaz.

Un administrador humano debe aprobar cada operación por WhatsApp. La aprobación dispara la tarea en Webgun; el cliente recibe la confirmación cuando se comprueba que terminó correctamente. Habrá una web administrativa para consultar usuarios, vinculaciones, solicitudes y estados, y para actualizar los datos de transferencia entregados a los clientes.

## Preferencias técnicas y despliegue

- Usar TypeScript en los componentes propios del sistema.
- La aplicación inicial será un monolito que reúna backend y web administrativa, y se comunique con Evolution API. La automatización de Webgun podrá ejecutarse como worker separado para aislar el navegador y controlar la cola.
- Si se construye la web administrativa con Vue, usar Composition API, Tailwind CSS y TypeScript.
- Usar Docker para componentes como Evolution API; el objetivo para producción es desplegar todos los componentes propios en contenedores.
- En producción, conectarse a la instancia MySQL externa y dedicada que ya existe. Para desarrollo local, levantar MySQL mediante una imagen Docker.
- El backend usará un ORM y una configuración explícita de conexiones, límites de pool, tiempos de espera, cierre ordenado y recuperación ante desconexiones. Las operaciones de dinero deberán tener estados persistidos e impedir ejecuciones duplicadas al reintentar.
- Proteger credenciales y datos bancarios, autenticar a los administradores, validar entradas y conservar trazabilidad de las operaciones. La automatización del navegador se ejecutará en workers con recursos y concurrencia limitados.

## Identidad y registro

- Cada número de WhatsApp corresponde a una cuenta Webgun nueva. Un número que ya tiene cuenta conserva esa vinculación al volver a escribir.
- Mensajes como «quiero jugar» o «quiero empezar a jugar» se tratan como intención de registro para números sin cuenta. Si el número ya está vinculado, el bot informa la cuenta existente y ofrece recarga o retiro, sin crear otra.
- El registro requiere aprobación de un administrador.
- Al crear el usuario en Webgun se asigna un saldo de bienvenida de 5.000, inicialmente. El administrador puede indicar otro monto al aprobar. Este saldo es independiente de las recargas.
- Webgun devuelve usuario, contraseña y un enlace de acceso inmediato. El bot entrega esos datos al cliente y le indica que guarde sus credenciales.

## Recarga

- El bot informa los datos de transferencia configurables desde la web administrativa.
- El cliente puede indicar el monto con lenguaje informal (por ejemplo, «transferí X»). El bot siempre solicita una foto o comprobante de la transferencia u operación.
- La solicitud, el monto informado cuando exista y el comprobante se envían al administrador por WhatsApp. El administrador comprueba los datos y decide si aprueba.
- El administrador puede confirmar o corregir el monto de la recarga en su respuesta. La cifra que se ejecute debe ser la que él apruebe de forma inequívoca.
- Una aprobación desencadena la recarga en Webgun. El bot confirma al cliente tras comprobar el resultado.

## Retiro

- El mínimo permitido es 10.001.
- Solo puede haber un retiro pendiente por usuario.
- El cliente indica el monto y la cuenta de destino. El sistema consulta el saldo disponible en Webgun y exige fondos suficientes.
- El cliente es responsable de entregar datos de destino correctos. Si el administrador detecta un error, rechaza la solicitud e informa el motivo mediante el bot.
- El administrador realiza la transferencia al cliente y responde por WhatsApp con comprobante o confirmación. Después se descuenta el monto en Webgun.
- El bot confirma al cliente cuando comprueba el descuento. Si el descuento falla después de la transferencia, la solicitud queda para revisión manual y no se repite la transferencia automáticamente.

## Aprobaciones y operación

- Inicialmente habrá un administrador. El diseño debe permitir varios administradores en el futuro, con asignación automática de un responsable por solicitud.
- La futura asignación automática tendrá en cuenta la cantidad de solicitudes asignadas y la carga de trabajo de cada administrador.
- Basta una aprobación. Cada solicitud necesita un identificador y una transición de estado única para evitar ejecuciones duplicadas ante respuestas simultáneas o repetidas.
- El administrador es un usuario no técnico: podrá aprobar o rechazar con lenguaje natural, como «sí» o «crea el usuario, pero el monto es de XX.XXX». El sistema deberá interpretar observaciones y cambios explícitos de monto. La respuesta deberá quedar asociada a una solicitud concreta; ante ambigüedad, el bot pedirá precisión antes de ejecutar.
- Los únicos resultados de decisión por ahora son aprobación o rechazo. Una solicitud sin decisión continúa pendiente. El bot comunica al cliente el motivo del rechazo de forma clara; el LLM puede redactar el mensaje a partir del motivo registrado, sin inventar hechos ni cambiar la decisión.
- Mientras una solicitud espera respuesta, se enviará un recordatorio al administrador cada 30 minutos.
- Las tareas de automatización de Webgun se procesarán mediante una cola con concurrencia controlada.
- Se prefiere una sesión aislada por operación: iniciar sesión en Webgun, ejecutar y verificar la tarea, y cerrar la sesión. Se evaluará un navegador ejecutado en un worker, posiblemente en un contenedor, considerando el consumo de recursos.
- El agente GPT conversa y recopila información; las reglas de montos, identidad, aprobación y ejecución se aplican fuera del modelo. Deben contemplarse instrucciones maliciosas, spam y contenido adversarial en mensajes e imágenes.
- Debe conservarse un historial de solicitudes, aprobaciones, operaciones y resultados para revisión administrativa.

## Pendiente de definir

- Asociación de comprobantes de retiro a una solicitud concreta y criterios de aclaración para ese flujo.
- Datos bancarios que se mostrarán al administrador y validaciones mínimas antes de enviar una solicitud de retiro.
- Cómo se comprueba el éxito de recargas y retiros en Webgun y cómo se concilian resultados inciertos. Para registros, el worker valida el modal y deja en revisión cualquier resultado dudoso después de intentar «Crear».
- Fórmula y reglas de desempate para la futura asignación por cantidad de solicitudes y carga.
- Cuándo se detienen los recordatorios si una solicitud permanece pendiente durante mucho tiempo.
- Vigencia del enlace de acceso inmediato devuelto por Webgun.
- Entorno de despliegue, límites de recursos, acceso de red al MySQL dedicado y copias de seguridad.
