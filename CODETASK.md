# CodeTask — Plataforma Automatizada de Resolución de Ejercicios

**CodeTask** es una aplicación web mobile-first (PWA) + backend asíncrono diseñada para reducir la resolución y publicación de ejercicios de programación a:

**Abrir cámara → Fotografiar → Enviar → Cerrar la app → Recibir notificación en Telegram cuando el commit esté en GitHub.**

> Todos los archivos originales de **Cosmos Explorer** (`index.html`, `style.css`, `app.js`, `images/`, `img/`, `readme.md`) se conservan intactos en la raíz del repositorio.

---

## Arquitectura

```text
├── apps/
│   ├── web/        # Frontend móvil React + TypeScript + Vite + Tailwind + Lucide + PWA
│   ├── api/        # API REST Express + Auth JWT + Rate Limit + Multer + S3 + BullMQ Producer
│   └── worker/     # Worker independiente BullMQ (Gemini + Motor aislado + Validación + GitHub App + Telegram)
├── packages/
│   ├── shared/     # Tipos compartidos, esquemas Zod y validación estricta de rutas/imágenes
│   └── core/       # Prisma ORM, configuración, crypto AES-256-GCM, S3, Gemini, GitHub App, Telegram, Motores
├── docker/         # Dockerfiles multi-etapa (api, worker, web) y configuración Nginx
├── tests/          # Suite Vitest (seguridad, motores, GitHub mock, Telegram mock, worker E2E, API)
├── docker-compose.yml
└── .env.example
```

### Flujo de estados de un trabajo

`RECEIVED` → `QUEUED` → `ANALYZING` → `PLANNING` → `IMPLEMENTING` → `VALIDATING` (hasta 3 ciclos de autocorrección con Gemini) → `COMMITTING` → `COMPLETED` (o `FAILED` / `NEEDS_REVIEW`).

---

## Credenciales necesarias antes de producción

Copia `.env.example` a `.env` y rellena estas credenciales reales:

1. **Google Gemini API**
   - `GEMINI_API_KEY`: API key generada en Google AI Studio (exclusiva de backend/worker; nunca expuesta al frontend).
   - `GEMINI_MODEL`: modelo configurable (por defecto `gemini-3.5-flash-lite`, con fallback automático ante modelos retirados).
2. **GitHub App (repositorio fijo `luismontelongocalderin-cpu/cosmo`)**
   - Crea una GitHub App con permisos mínimos:
     - **Contents**: Read and write
     - **Metadata**: Read
   - Instálala únicamente en el repositorio `luismontelongocalderin-cpu/cosmo`.
   - Rellena:
     - `GITHUB_APP_ID`
     - `GITHUB_INSTALLATION_ID`
     - `GITHUB_PRIVATE_KEY` (clave PEM; en `.env` en una línea sustituyendo saltos de línea por `\n`)
     - `GITHUB_OWNER=luismontelongocalderin-cpu`
     - `GITHUB_REPO=cosmo`
     - `GITHUB_BASE_BRANCH=main`
3. **Telegram Bot API**
   - Crea tu bot con `@BotFather` y obtén `TELEGRAM_BOT_TOKEN`.
   - Genera un secreto aleatorio para `TELEGRAM_WEBHOOK_SECRET`.
   - Registra el webhook apuntando a tu dominio HTTPS:
     ```bash
     curl -X POST "https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/setWebhook" \
       -H "Content-Type: application/json" \
       -d '{"url":"https://TU-DOMINIO/api/telegram/webhook","secret_token":"TU_TELEGRAM_WEBHOOK_SECRET"}'
     ```
4. **Seguridad y cifrado**
   - `JWT_SECRET`: mínimo 32 caracteres aleatorios (`openssl rand -hex 32`).
   - `ENCRYPTION_KEY`: exactamente 64 caracteres hexadecimales / 32 bytes (`openssl rand -hex 32`) para cifrar los `chat_id` de Telegram con AES-256-GCM.
5. **Almacenamiento S3 privado**
   - En Docker Compose ya se incluye **MinIO** (bucket privado con retención automática configurable por `IMAGE_RETENTION_HOURS`).
   - En producción puedes sustituirlo por AWS S3 o Cloudflare R2 configurando `STORAGE_ENDPOINT`, `STORAGE_BUCKET`, `STORAGE_ACCESS_KEY` y `STORAGE_SECRET_KEY`.

---

## Despliegue reproducible con Docker Compose

```bash
cp .env.example .env
# Rellena tus credenciales en .env
docker compose up -d --build
```

Servicios incluidos con `healthcheck`, volúmenes persistentes y reinicio automático:
- `web` (PWA en puerto `8080`, proxy `/api/` hacia `api`)
- `api` (Express REST API en puerto `3000`, ejecuta `prisma migrate deploy` al iniciar)
- `worker` (Worker BullMQ independiente + limpieza periódica de fotos expiradas)
- `postgres` (PostgreSQL 16)
- `redis` (Redis 7 con AOF)
- `minio` (almacenamiento privado compatible con S3)

### Requisitos de HTTPS en producción (obligatorio para cámara móvil, PWA y Telegram)

Los navegadores móviles (iOS Safari / Android Chrome) exigen **HTTPS** para:
- Acceso a la cámara (`getUserMedia`)
- Instalación como PWA y Service Worker
- Recepción de webhooks oficiales de Telegram

Opciones recomendadas frente al contenedor `web` (puerto `8080`):
1. **Caddy** (TLS automático con Let's Encrypt en 3 líneas):
   ```caddy
   codetask.tudominio.com {
       reverse_proxy 127.0.0.1:8080
   }
   ```
2. **Cloudflare Tunnel (`cloudflared`)**: expone `http://localhost:8080` con HTTPS automático sin abrir puertos en el firewall.
3. **Nginx + Certbot** en VPS (Hetzner / DigitalOcean / AWS EC2) con `proxy_pass http://127.0.0.1:8080` y `client_max_body_size 110M`.

---

## Comandos de desarrollo y verificación

```bash
npm install
npm run prisma:generate
npm run build
npm run typecheck
npm test
```
