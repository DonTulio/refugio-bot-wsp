# Entretenimiento Refugio

Monolito TypeScript con API Fastify, administración Vue y MySQL. La fase 1 incluye la base ejecutable, migraciones y acceso administrativo. Los flujos de WhatsApp y Webgun se incorporarán en las fases siguientes descritas en [FASES.md](FASES.md).

## Requisitos locales

- Node.js 22 o superior y npm.
- Docker con Compose para MySQL local.

## Arranque de desarrollo

1. Copiar `.env.example` a `.env`. Sustituir `SESSION_SECRET` por un valor aleatorio de al menos 32 caracteres. Para generarlo: `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`.
2. Ejecutar `docker compose up -d mysql`. MySQL se publica solo en `127.0.0.1:3307`; se puede cambiar con `MYSQL_HOST_PORT` y ajustar `DATABASE_URL`.
3. Ejecutar `npm ci` y `npm run db:migrate`.
4. Crear el primer administrador con `npm run admin:create -- nombre_usuario`. La contraseña se solicita por terminal y no se muestra.
5. Ejecutar `npm run dev`. Abrir `http://localhost:5173`. Vite envía `/api` al servidor en `127.0.0.1:3000`.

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

No ejecutar migraciones simultáneas desde varias réplicas. Guardar una copia de seguridad de la base antes de migraciones de producción. El proceso cierra el servidor y el pool MySQL al recibir SIGTERM o SIGINT.

## Acceso y datos

La contraseña administrativa se guarda con scrypt y sal aleatoria. Las sesiones usan una cookie HttpOnly, SameSite Strict y Secure en producción; el token se guarda como hash en MySQL y se revoca al cerrar sesión. Las operaciones autenticadas que cambien datos deben validar el token CSRF. La API limita el tamaño de las peticiones y los intentos de inicio de sesión por IP.

La configuración del pool MySQL limita conexiones y cola de espera; los errores de conexión no se convierten en reintentos automáticos de operaciones de dinero. Los eventos de acceso y cierre de sesión quedan registrados en `audit_events`.

## Documentación consultada

La fase 1 verificó con Context7 las guías actuales de Fastify, Drizzle ORM, Vue y Tailwind CSS. Las versiones instaladas quedan fijadas en `package-lock.json`.
