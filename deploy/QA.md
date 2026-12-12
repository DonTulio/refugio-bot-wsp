# Despliegue QA: servidor 1 con Docker y Nginx; servidor 2 con MySQL

La rama `qa` usa `compose.qa.yaml` junto con `compose.evolution.yaml`. No combines `compose.qa.yaml` con `compose.yaml`: este último crea MySQL local. El ZIP contiene únicamente fuentes, Dockerfiles, Compose, guías, plantillas de Nginx y el script de preparación. **No contiene secretos, archivos `.env` reales, certificados ni dependencias instaladas.**

## 1. Crear y trasladar el paquete

En la rama `qa` del equipo de desarrollo:

```sh
python3 scripts/qa_setup.py bundle
```

El script imprime la ruta del ZIP y su SHA-256. Copia ese ZIP al servidor 1 por el canal seguro disponible, verifica el hash allí y extráelo en un directorio propio. El contenido queda bajo `refugio-qa/`. El servidor 1 necesita Docker, Compose, Python 3 y Nginx; no necesita Node.js en el host.

## 2. Preparar MySQL y generar los archivos locales

En el servidor 2, usa una base y un usuario exclusivos de QA. Autoriza TCP 3306 solo desde el servidor 1 mediante firewall y permisos de MySQL. Guarda una copia de seguridad antes de migrar. Si MySQL de QA aún no tiene TLS, `DATABASE_SSL=false` permite iniciar por la intranet; el tráfico MySQL viaja sin cifrar, por lo que esta opción se limita al entorno QA y a esa ruta privada. Para habilitar TLS más adelante, usa `compose.qa.mysql-tls.yaml` con un certificado CA cuyo nombre de servidor coincida con `DATABASE_URL`.

Si usas TLS para MySQL, coloca el certificado CA fuera del directorio del proyecto. El certificado CA no es secreto y debe ser legible por los usuarios de los contenedores (por ejemplo, modo `0644`); el archivo Compose opcional lo montará de solo lectura. Desde el directorio extraído:

```sh
python3 scripts/qa_setup.py configure
```

El script pide dominio QA, IPs o redes autorizadas, puerto local para Nginx, conexión MySQL, CA opcional y una clave OpenAI opcional. La contraseña MySQL y la clave OpenAI se leen sin mostrarlas. Genera aleatoriamente `SESSION_SECRET`, `EVOLUTION_DB_PASSWORD`, `EVOLUTION_AUTH_KEY` y `EVOLUTION_WEBHOOK_SECRET`. Crea `.env.qa` y `.env.evolution` con modo `0600`, además de `deploy/nginx/qa.http.conf` y `deploy/nginx/qa.conf`. Rechaza sobrescribir archivos existentes. No vuelvas a incluir estos cuatro archivos generados en el ZIP.

Si ya tienes `.env` y `.env.evolution`, no ejecutes `configure`: copia `.env` a `.env.qa` sin sobrescribir uno existente, revisa que `DATABASE_URL` apunte al servidor 2 y agrega `TRUSTED_PROXY_IP=127.0.0.1` como valor temporal. Para MySQL de intranet sin TLS, agrega `DATABASE_SSL=false`; no necesitas `MYSQL_CA_HOST_FILE`. Después de crear la red Docker, `proxy-ip` sustituye la IP temporal por el gateway real.

Para usar el puerto local 3110, define `QA_HOST_PORT=3110` en `.env.qa` y apunta Nginx a `http://127.0.0.1:3110`. Mantén `PORT: "3000"` y el destino Docker `:3000` en Compose; Evolution sigue llamando a `http://app:3000`. El mapeo resultante es `127.0.0.1:3110:3000`.

`WEBGUN_*_MODE=off` deja las operaciones WebGun simuladas. El canal de WhatsApp usa Evolution y exige `ALLOW_SIMULATION_WHATSAPP=true`. Activa operaciones reales solo después de la autorización específica y con allowlist.

## 3. Instalar Nginx HTTP solo para Certbot

`qa.http.conf` atiende **únicamente** `/.well-known/acme-challenge/`; cualquier otra ruta responde 404. No expone la web ni el login por HTTP. El dominio debe resolver al servidor 1 y el puerto 80 debe ser accesible para la validación HTTP-01 de Let's Encrypt.

```sh
sudo mkdir -p /var/www/letsencrypt/.well-known/acme-challenge
sudo install -m 644 deploy/nginx/qa.http.conf /etc/nginx/sites-available/refugio-qa.conf
sudo ln -s /etc/nginx/sites-available/refugio-qa.conf /etc/nginx/sites-enabled/refugio-qa.conf
sudo nginx -t && sudo systemctl reload nginx
sudo certbot certonly --webroot -w /var/www/letsencrypt -d TU_DOMINIO_QA
```

Si ya existe el enlace en `sites-enabled`, no lo crees de nuevo. Si hay otro sitio Nginx para ese mismo dominio, resuelve el conflicto antes de recargar. Si el dominio solo existe en la intranet o el puerto 80 no puede recibir validaciones públicas, usa un desafío DNS-01 de Certbot en lugar de webroot.

Después de emitir el certificado, instala la configuración final. Esta mantiene el desafío HTTP para renovaciones y redirige el resto de HTTP a HTTPS. El sitio HTTPS restringe IPs, limita intentos de login y tamaño de peticiones, bloquea el webhook y readiness externos, y conserva los encabezados seguros hacia Fastify.

```sh
sudo install -m 644 deploy/nginx/qa.conf /etc/nginx/sites-available/refugio-qa.conf
sudo install -m 755 deploy/nginx/reload-nginx.sh /etc/letsencrypt/renewal-hooks/deploy/reload-refugio-qa.sh
sudo nginx -t && sudo systemctl reload nginx
```

El hook recarga Nginx cuando Certbot renueva el certificado. El webhook de Evolution sigue entrando directamente por Docker a `http://app:3000/api/webhooks/evolution`, sin pasar por Nginx. Los puertos 3000 y 8080 solo se publican en loopback; no publiques MySQL en el servidor 1.

Si MySQL informa `Incorrect string value` al guardar un mensaje con emoji, la base QA tiene columnas con codificación anterior a `utf8mb4`. Detén `app`, respalda la base y ejecuta [qa_utf8mb4.sql](mysql/qa_utf8mb4.sql) con la base QA seleccionada desde tu cliente SQL. El script convierte únicamente los campos de texto libre que reciben mensajes o respuestas, sin cambiar las claves foráneas. Comprueba que la consulta final devuelva `utf8mb4` para las seis columnas y vuelve a iniciar `app`. Para las tablas que se creen en el futuro, aplica también el `ALTER DATABASE` opcional indicado al final del archivo, con el nombre real de la base QA.

## 4. Crear la red y fijar la IP del proxy

Inicia Evolution y sus almacenes para crear la red Docker. El script usa de momento `TRUSTED_PROXY_IP=127.0.0.1` si la red aún no existe; ese valor no confía en el proxy real y es seguro para el arranque inicial.

```sh
docker compose --env-file .env.qa --env-file .env.evolution -f compose.qa.yaml -f compose.evolution.yaml config --services
docker compose --env-file .env.qa --env-file .env.evolution -f compose.qa.yaml -f compose.evolution.yaml up -d evolution
python3 scripts/qa_setup.py proxy-ip
```

Comprueba que `config --services` no liste `mysql`. `proxy-ip` lee el gateway real de `refugio-qa_qa_app` y actualiza `.env.qa` sin revelar sus secretos. Ejecútalo de nuevo si se recrea la red. Nginx reemplaza cualquier `X-Forwarded-For` recibido por la IP de la conexión; Fastify solo acepta ese encabezado si la petición viene desde la IP configurada. El login conserva su límite por cliente.

## 5. Construir, migrar y arrancar

```sh
docker compose --env-file .env.qa --env-file .env.evolution -f compose.qa.yaml -f compose.evolution.yaml build app
docker compose --env-file .env.qa --env-file .env.evolution -f compose.qa.yaml -f compose.evolution.yaml run --rm --no-deps app node dist/db/migrate.js
```

Crea un administrador con contraseña interactiva y vincula su número de WhatsApp, sustituyendo el número de ejemplo:

```sh
docker compose --env-file .env.qa --env-file .env.evolution -f compose.qa.yaml -f compose.evolution.yaml run --rm --no-deps -it app node dist/scripts/create-admin.js qa_admin 56912345678 --oculto
```

`--oculto` crea un usuario de soporte: puede ingresar y es administrador, pero no aparece en la lista de usuarios del panel, nadie más puede editarlo y en la auditoría figura como «Soporte». Sin `--oculto` se crea un administrador visible; con `--operador`, un operador. El resto de los usuarios se crea desde el panel (**Usuarios**).

Para ocultar un usuario que ya existe (por ejemplo el `qa_admin` creado antes de esta opción), o volver a mostrarlo:

```sh
docker compose --env-file .env.qa --env-file .env.evolution -f compose.qa.yaml -f compose.evolution.yaml run --rm --no-deps app node dist/scripts/hide-admin.js qa_admin
docker compose --env-file .env.qa --env-file .env.evolution -f compose.qa.yaml -f compose.evolution.yaml run --rm --no-deps app node dist/scripts/hide-admin.js qa_admin --mostrar
```

Arranca la app y configura el webhook interno:

```sh
docker compose --env-file .env.qa --env-file .env.evolution -f compose.qa.yaml -f compose.evolution.yaml up -d app
docker compose --env-file .env.qa --env-file .env.evolution -f compose.qa.yaml -f compose.evolution.yaml run --rm --no-deps app node dist/scripts/configure-evolution-webhook.js
curl --fail http://127.0.0.1:3000/api/health/ready
```

Comprueba que el sitio HTTPS funciona desde una IP autorizada y que una IP no autorizada recibe 403. El perfil `webgun` incorpora el worker solo cuando se habilite una operación real y se configuren sus credenciales. Si MySQL usa TLS, añade `-f compose.qa.mysql-tls.yaml` a todos los comandos Compose y configura `MYSQL_CA_HOST_FILE` en `.env.qa`; el cliente verificará el certificado. No uses `rejectUnauthorized=false` para sortear errores de certificados.
En el ejemplo de readiness, cambia el puerto `3000` por `QA_HOST_PORT` si elegiste otro valor, como `3110`.

Las decisiones del administrador por WhatsApp deben responder al aviso de la solicitud o incluir su código `R...` en el texto. Un «sí» suelto no aprueba ninguna solicitud, incluso cuando solo haya una pendiente. Esta regla evita asociar una respuesta de otra conversación a una cuenta nueva.
