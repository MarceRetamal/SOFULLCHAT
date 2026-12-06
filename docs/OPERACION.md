# Puesta en marcha y operación

Pasos para desplegar la Fase 0 (Telegram y chat web) en tu cuenta de Cloudflare.

## 1. Requisitos

- Node.js 22.18 o posterior.
- Cuenta de Cloudflare con plan Workers Paid (Queues y Durable Objects lo requieren).
- Un bot de Telegram creado con @BotFather (te da el token).

## 2. Instalar y verificar

```bash
npm install
```

```bash
npm run check
```

## 3. Crear los recursos en Cloudflare

```bash
cd apps/bot
```

```bash
npx wrangler d1 create sofullchat
```

Copiá el `database_id` que devuelve y pegalo en `apps/bot/wrangler.jsonc`, en lugar de `REEMPLAZAR_CON_ID_DE_D1`.

```bash
npx wrangler queues create sofullchat-inbound
```

```bash
npx wrangler queues create sofullchat-outbound
```

```bash
npx wrangler queues create sofullchat-dlq
```

```bash
npx wrangler d1 migrations apply DB --remote
```

## 4. Secretos

Generá valores largos y aleatorios para el secreto del webhook y el token del panel (por ejemplo con `openssl rand -hex 32`). El token del panel debe tener al menos 24 caracteres.

```bash
npx wrangler secret put TELEGRAM_BOT_TOKEN
```

```bash
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
```

```bash
npx wrangler secret put ADMIN_TOKEN
```

## 5. Desplegar

Desde la raíz del repositorio:

```bash
npm run deploy
```

## 6. Conectar Telegram

Reemplazá TOKEN, la URL del Worker y el secreto (el mismo que cargaste en `TELEGRAM_WEBHOOK_SECRET`):

```bash
curl -s "https://api.telegram.org/botTOKEN/setWebhook" -H 'content-type: application/json' -d '{"url":"https://sofullchat.TU-SUBDOMINIO.workers.dev/webhooks/telegram","secret_token":"SECRETO","allowed_updates":["message","callback_query"]}'
```

Para recibir los avisos de derivación en tu Telegram: escribile al bot, buscá tu `chat.id` (por ejemplo con `getUpdates` antes de configurar el webhook, o en los logs) y cargalo en `OWNER_TELEGRAM_CHAT_ID` dentro de `wrangler.jsonc`. Volvé a desplegar.

## 7. Chat web

Queda disponible en `https://<worker>/web/chat`. Para usarlo desde vindexlegal.com.ar se puede insertar en un `iframe`; el origen tiene que figurar en `ALLOWED_ORIGINS`.

## 8. Panel (API)

Todas las rutas exigen `Authorization: Bearer <ADMIN_TOKEN>`. Se recomienda además proteger `/admin/*` con Cloudflare Access.

| Método y ruta | Uso |
|---|---|
| `GET /admin/handoffs` | Conversaciones derivadas a una persona, primero las prioritarias |
| `GET /admin/contacts/:id/messages` | Historial del contacto |
| `GET /admin/contacts/:id/state` | Estado del flujo, campos y etiquetas |
| `POST /admin/contacts/:id/reply` `{"text": "..."}` | Responder como persona |
| `POST /admin/contacts/:id/resume` | Devolverle la conversación al bot |

## 9. Desarrollo local

```bash
cp apps/bot/.dev.vars.example apps/bot/.dev.vars
```

```bash
npm run db:migrate:local -w @sofullchat/bot
```

```bash
npm run dev
```

El chat web local queda en `http://localhost:8787/web/chat`. D1, colas y Durable Objects se simulan en la máquina.

## 10. Comportamientos que conviene conocer

- **BAJA** (o STOP) desactiva las respuestas automáticas para ese contacto; **ALTA** las reactiva. Sus mensajes siguen llegando a la base.
- **Protocolo de urgencias**: frases de violencia, amenazas o detención cortan cualquier flujo, envían los teléfonos de emergencia y derivan con prioridad alta. Las frases están en `packages/flow-runtime/src/safety.ts`. [A VERIFICAR: vigencia de las líneas 144 y 137 antes de producción.]
- **Derivación**: mientras una conversación está derivada, el bot no contesta. Se reanuda desde el panel.
- **Avisos**: por defecto no incluyen el texto del contacto (secreto profesional). `NOTIFY_INCLUDE_TEXT=true` lo agrega.
- **Reintentos**: los envíos fallidos por red o límite de Telegram se reintentan; los que agotan reintentos quedan en la cola `sofullchat-dlq`.
