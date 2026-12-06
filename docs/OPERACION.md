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

Clave de cifrado de mensajes y datos del contacto (obligatoria en producción; sin ella se guarda en texto plano):

```bash
openssl rand -base64 32
```

Guardá el valor que imprime en tu gestor de contraseñas: si se pierde, los mensajes guardados no se pueden leer. Después cargalo:

```bash
npx wrangler secret put MESSAGES_KEY
```

Aplicá también la migración de la Fase 1:

```bash
npx wrangler d1 migrations apply DB --remote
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

## 6 bis. Conectar WhatsApp (Cloud API)

Requisitos previos, todos en Meta:

1. **Número dedicado.** Una línea que no esté en uso en la app de WhatsApp (o que des de baja de ella). Una vez registrada en la Cloud API, deja de funcionar en la app común.
2. **App en Meta for Developers** con el caso de uso de WhatsApp ("Connect with customers through WhatsApp"), vinculada al portfolio comercial del estudio.
3. **Número agregado y verificado** en la app, con nombre visible aprobado.
4. **Token permanente:** en la configuración del negocio, crear un usuario del sistema, asignarle la app y la cuenta de WhatsApp, y generar un token con los permisos `whatsapp_business_messaging` y `whatsapp_business_management`. [A VERIFICAR: nombres de menús vigentes al momento de hacerlo.]
5. **Verificación del negocio**, para salir de los límites iniciales de envío.

Configuración en SOFULLCHAT:

```bash
npx wrangler secret put WHATSAPP_TOKEN
```

```bash
npx wrangler secret put WHATSAPP_APP_SECRET
```

```bash
npx wrangler secret put WHATSAPP_VERIFY_TOKEN
```

`WHATSAPP_APP_SECRET` es la clave secreta de la app (configuración básica de la app). `WHATSAPP_VERIFY_TOKEN` es un texto aleatorio que elegís vos. Después cargá el id del número en `WHATSAPP_PHONE_NUMBER_ID` dentro de `apps/bot/wrangler.jsonc` y desplegá.

Webhook en el panel de la app (WhatsApp, Configuración):

- URL de devolución de llamada: `https://<worker>/webhooks/whatsapp`
- Token de verificación: el mismo valor de `WHATSAPP_VERIFY_TOKEN`
- Suscribir el campo `messages` (trae los mensajes y los estados de entrega).

Plantilla para retomar conversaciones fuera de las 24 horas: crear en el administrador de WhatsApp una plantilla de categoría utilidad en `es_AR`, por ejemplo `seguimiento_consulta` con el cuerpo "Hola {{1}}, te escribimos del Estudio Retamal por tu consulta. ¿Podemos seguir por acá?". Meta la revisa antes de habilitarla y puede reclasificarla como marketing, que tiene otro costo.

Comportamiento en WhatsApp:

- La identidad del contacto es su identificador por empresa (BSUID, por ejemplo `AR.1349...`), que Meta envía siempre desde abril de 2026. El teléfono llega solo si el usuario no adoptó nombre de usuario o si hubo contacto en los últimos 30 días; cuando llega se guarda cifrado y el flujo de bienvenida no lo vuelve a pedir.
- Hasta 3 opciones con títulos de hasta 20 caracteres se muestran como botones; más opciones, como lista (hasta 10, títulos de hasta 24 caracteres).
- Audios, imágenes y documentos se registran (tipo e id de Meta) pero no se descargan todavía; el bot le pide al contacto que escriba.
- Dentro de las 24 horas desde el último mensaje del contacto se puede responder libremente. Fuera de ellas el panel rechaza la respuesta libre (409) y hay que usar una plantilla.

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
| `GET /admin/contacts/:id/profile` | Campos, etiquetas e identidades (con el teléfono descifrado) |
| `POST /admin/contacts/:id/template` `{"name": "...", "language": "es_AR", "bodyParams": ["..."]}` | Enviar una plantilla de WhatsApp (única opción fuera de las 24 h) |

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
