# Despliegue QA (servidor 1 + MySQL en servidor 2)

Esta rama usa `compose.qa.yaml` junto con `compose.evolution.yaml`. No uses `compose.yaml` en QA: ese archivo crea MySQL local y fija `DATABASE_URL` al servicio `mysql`.

## Antes de arrancar

1. En el servidor 2, habilita MySQL con TLS y un certificado cuyo nombre coincida con el host de `DATABASE_URL`. Crea una base y un usuario exclusivos para QA. Permite TCP 3306 **solo** desde el servidor 1 en el firewall y en las concesiones de MySQL. Haz copia de seguridad antes de aplicar migraciones.
2. En el servidor 1, copia `.env.qa.example` a `.env.qa`, ajusta `DATABASE_URL`, `MYSQL_CA_HOST_FILE`, `SESSION_SECRET` y el resto de valores para QA. Copia `.env.evolution.example` a `.env.evolution` y define claves aleatorias. Ambos archivos reales están ignorados por Git; protégelos con `chmod 600`. Si la contraseña de MySQL contiene caracteres reservados de URL, codifícalos en `DATABASE_URL`.
   El certificado CA no contiene secretos; debe poder leerlo el usuario de la app y el del worker dentro de los contenedores (por ejemplo, modo `0644` en el host).
3. Mantén `WEBGUN_*_MODE=off` hasta autorizar operaciones reales. `WHATSAPP_MODE=evolution` y `ALLOW_SIMULATION_WHATSAPP=true` habilitan el canal real con operaciones WebGun simuladas.
4. Sustituye en `deploy/nginx/qa.conf.example` el dominio, las rutas del certificado y el CIDR de la VPN o de los QAs. La red `192.0.2.0/24` es solo un ejemplo documental y debe reemplazarse. No publiques directamente los puertos 3000, 8080 ni 3306.

Usa siempre los dos archivos Compose juntos:

```sh
docker compose --env-file .env.qa --env-file .env.evolution -f compose.qa.yaml -f compose.evolution.yaml config --services
```

La salida debe listar `app`, `evolution`, `evolution-db` y `evolution-redis`, y **no** `mysql`. El perfil `webgun` añade `webgun-worker` solo cuando se solicite.

## Red y proxy de confianza

Levanta primero Evolution y sus almacenes para crear la red Docker de QA:

```sh
docker compose --env-file .env.qa --env-file .env.evolution -f compose.qa.yaml -f compose.evolution.yaml up -d evolution

docker network inspect refugio-qa_qa_app --format '{{(index .IPAM.Config 0).Gateway}}'
```

Escribe esa IP exacta en `TRUSTED_PROXY_IP` de `.env.qa` antes de arrancar `app`. Comprueba en el servidor 1 que Nginx llega a `127.0.0.1:3000`; el puerto Docker permanece ligado a loopback. Nginx **sobrescribe** `X-Forwarded-For` con `$remote_addr`, y Fastify solo lo acepta cuando la conexión viene de `TRUSTED_PROXY_IP`. Si cambias las redes de Docker, vuelve a comprobar el gateway y actualiza el valor.

Instala la configuración de Nginx desde `deploy/nginx/qa.conf.example` como sitio del servidor 1. Comprueba y recarga con `sudo nginx -t` y `sudo systemctl reload nginx`. El certificado HTTPS y la restricción por VPN/IP son obligatorios para el sitio QA. Si otro proxy se sitúa delante de Nginx, configura sus IPs de confianza en Nginx antes de usar `$remote_addr` para restringir QAs.

## Base, administrador y aplicación

Construye la imagen y aplica migraciones una sola vez, antes de iniciar la app:

```sh
docker compose --env-file .env.qa --env-file .env.evolution -f compose.qa.yaml -f compose.evolution.yaml build app

docker compose --env-file .env.qa --env-file .env.evolution -f compose.qa.yaml -f compose.evolution.yaml run --rm --no-deps app node dist/db/migrate.js
```

Crea un administrador de QA y vincula su WhatsApp con el comando interactivo, sustituyendo el número de ejemplo:

```sh
docker compose --env-file .env.qa --env-file .env.evolution -f compose.qa.yaml -f compose.evolution.yaml run --rm --no-deps -it app node dist/scripts/create-admin.js qa_admin 56912345678
```

Luego inicia la app y configura el webhook interno:

```sh
docker compose --env-file .env.qa --env-file .env.evolution -f compose.qa.yaml -f compose.evolution.yaml up -d app

docker compose --env-file .env.qa --env-file .env.evolution -f compose.qa.yaml -f compose.evolution.yaml run --rm --no-deps app node dist/scripts/configure-evolution-webhook.js

curl --fail http://127.0.0.1:3000/api/health/ready
```

El webhook de Evolution usa `http://app:3000/api/webhooks/evolution` dentro de Docker; Nginx bloquea esa ruta desde el sitio QA. Comprueba HTTPS y el inicio de sesión desde una IP autorizada, y confirma que una IP no autorizada reciba 403. El endpoint de readiness queda accesible solo por loopback en el servidor 1.

## TLS de MySQL

`compose.qa.yaml` fuerza `DATABASE_SSL=true`, verifica el certificado y monta `MYSQL_CA_HOST_FILE` de solo lectura en app y worker. Puedes usar el certificado de la CA privada de MySQL o un bundle de CA del servidor 1 si el certificado es de una CA reconocida. No desactives la verificación de certificados para sortear errores de conexión. Tanto el servidor 1 como el servidor 2 necesitan ruta y reglas de firewall que permitan la conexión.
