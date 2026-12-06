# SOFULLCHAT: diseño de un automatizador de mensajería propio

Diseño de arquitectura de una plataforma de uso personal que replica el funcionamiento de ManyChat (respuestas automáticas, flujos conversacionales, disparadores por comentario, secuencias y bandeja humana) sobre las redes y mensajeros del Estudio Retamal. Documento de diseño, sin código todavía. Fecha: 06/12/2026.

---

## 0. Auditoría previa: lo que hay que saber antes de escribir una línea

Cuatro premisas del pedido tienen riesgo real y condicionan todo el diseño.

**1. "Uso personal" no exime de la revisión de Meta.** Para que la app conteste mensajes de terceros (cualquier persona que no tenga un rol en la app de desarrollador) en Instagram, Messenger o WhatsApp, Meta exige acceso avanzado a los permisos de mensajería, lo que implica App Review y verificación del negocio. En modo desarrollo la app solo funciona con cuentas que figuran como administradores, desarrolladores o testers. Es decir: o se pasa la revisión, o el bot solo te contesta a vos. ManyChat no tiene este problema porque ya es un "Tech Provider" aprobado; nosotros tenemos que serlo para nuestra propia app. Es un trámite, no un impedimento, pero lleva semanas y requiere política de privacidad publicada, video de demostración y datos del negocio. [A VERIFICAR al momento de la solicitud: requisitos vigentes de App Review.]

**2. WhatsApp personal: no.** Las librerías que automatizan WhatsApp Web (Baileys, whatsapp-web.js y similares) violan los términos de WhatsApp y el número termina bloqueado. Si es el número que usan los clientes del estudio, el costo es perder el canal. La única vía estable es la WhatsApp Business Platform (Cloud API) con un número dedicado, distinto del que hoy usás en el teléfono. Un número registrado en la Cloud API deja de poder usarse en la app común de WhatsApp.

**3. Las reglas de ventana mandan sobre el diseño.** Instagram y Messenger solo permiten escribirle a alguien dentro de las 24 horas desde su último mensaje (con una excepción de 7 días para respuesta humana, la etiqueta `HUMAN_AGENT`). WhatsApp fuera de las 24 horas solo admite plantillas preaprobadas y pagas. Esto significa que las "secuencias" estilo ManyChat (te escribo mañana, pasado y en una semana) están muy restringidas por la plataforma, no por nosotros. El motor tiene que conocer la ventana de cada contacto y negarse a programar envíos que la plataforma va a rechazar.

**4. Ingeniería inversa: de comportamiento, no de código.** El análisis se hace sobre lo que ManyChat muestra a cualquier usuario (su editor, sus disparadores, su documentación pública y la API de Meta que necesariamente usa). Descompilar su front, raspar su backend o copiar su interfaz viola sus términos y no aporta: la arquitectura de fondo se deduce de las API oficiales de las plataformas, que son las mismas para todos.

**Riesgo profesional adicional (abogado).** Un bot que contesta consultas jurídicas tiene tres frentes: (a) no puede dar asesoramiento: solo orienta, agenda y deriva; (b) los mensajes contienen datos sensibles (salud, violencia, causas penales: Art. 7 Ley 25.326) amparados además por el secreto profesional (Art. 156 CP y normas de la Ley 5177 [CITA A VERIFICAR: artículo del deber de secreto]); la base de contactos debe inscribirse ante la AAIP y no puede enviarse texto identificable a un modelo de IA que retenga datos para entrenamiento; (c) las respuestas automáticas y los envíos masivos son publicidad profesional y quedan sujetos a las reglas éticas del CALP [CITA A VERIFICAR: norma vigente sobre publicidad del abogado].

---

## 1. Ingeniería inversa de ManyChat

Visto desde afuera, ManyChat es un motor de máquinas de estado por contacto, alimentado por webhooks, con un editor visual encima. Todo lo que ofrece se reduce a siete primitivas.

| Lo que ve el usuario en ManyChat | Primitiva técnica de fondo | Cómo lo hacemos | Dónde lo superamos |
|---|---|---|---|
| Canales conectados (IG, FB, WA, Telegram, SMS, email) | Adaptadores de API + suscripción a webhooks | Un adaptador por canal que traduce a un evento canónico | Web chat propio en vindexlegal.com.ar y correo, integrados al intake existente |
| Contactos con campos personalizados y etiquetas | Tabla de contactos + atributos clave/valor + etiquetas | `contacts`, `contact_fields`, `contact_tags` en D1 | Unificación de identidad: la misma persona por IG y WA es un solo contacto |
| Disparadores (palabra clave, comentario en post, respuesta a historia, mención, link `ig.me`, QR, anuncio) | Reglas que matchean eventos entrantes contra condiciones | Tabla `triggers` evaluada por prioridad | Matching semántico con IA además de palabras exactas |
| Flujos (editor de nodos) | Grafo dirigido serializado en JSON, ejecutado paso a paso | Flujos versionados en JSON/YAML, guardados en git y en D1 | Flujos como código, con pruebas automáticas y simulador |
| Smart Delay, secuencias | Temporizadores persistentes por contacto | Alarmas de Durable Objects | El motor conoce la ventana de 24 h y no programa lo que se va a rechazar |
| Live Chat (bandeja) | Cola de conversaciones con estado "humano/bot" | Bandeja propia + aviso a tu Telegram | Resumen automático del caso al pasar a humano |
| Integraciones (Sheets, webhooks, "External Request") | Llamadas HTTP salientes desde un nodo | Nodo `http` y nodo `action` con integraciones propias | Agenda en Google Calendar, alta en el CRM del estudio, intake de vindexlegal.com.ar |

La pieza que hace "mágico" a ManyChat es el **comentario a DM**: alguien comenta "INFO" en un post y recibe un mensaje privado. Por debajo es la API de "private replies" de Instagram: un único mensaje privado en respuesta a un comentario, dentro de los 7 días del comentario. A partir de que la persona responde ese DM, se abre la ventana normal de 24 horas. Lo replicamos tal cual.

---

## 2. Principios de diseño

1. **El flujo es dato, no código.** Un flujo es un JSON versionado. Un contacto en curso queda anclado a la versión con la que empezó; editar un flujo no rompe conversaciones abiertas.
2. **Un contacto, un hilo de ejecución.** Todos los eventos de un mismo contacto se procesan en serie. Es la causa número uno de bugs en bots caseros (dos mensajes seguidos que disparan dos respuestas cruzadas).
3. **Entrega al menos una vez, efecto exactamente una vez.** Los webhooks de Meta se reintentan; cada evento lleva un id y se descarta si ya fue procesado.
4. **La plataforma manda.** Ventanas, límites de envío y plantillas se modelan explícitamente en el adaptador, no se descubren por error.
5. **Humano en el circuito.** Cualquier señal de urgencia o de consulta compleja corta el bot y te avisa.
6. **Sin encierro.** Todo exportable (SQL y JSON); nada depende de un proveedor que no se pueda reemplazar.

---

## 3. Arquitectura

El sitio ya corre en Cloudflare Workers (OpenNext, KV, cron, rate limiting). La plataforma se construye sobre el mismo proveedor, como un **Worker separado** del sitio, para no mezclar el despliegue público con el motor de mensajería.

```
                ┌──────────────┐ ┌──────────────┐ ┌──────────────┐ ┌──────────────┐ ┌──────────────┐
 Plataformas    │ WhatsApp     │ │ Instagram    │ │ Messenger    │ │ Telegram     │ │ Web chat     │
                │ Cloud API    │ │ Graph API    │ │ Graph API    │ │ Bot API      │ │ vindexlegal  │
                └──────┬───────┘ └──────┬───────┘ └──────┬───────┘ └──────┬───────┘ └──────┬───────┘
                       └────────────────┴───────┬────────┴────────────────┴────────────────┘
                                                ▼  webhooks (HTTPS)
                                   ┌─────────────────────────┐
                                   │ ingress (Worker)        │  verifica firma, responde 200 rápido,
                                   │                         │  normaliza a EventoCanónico
                                   └────────────┬────────────┘
                                                ▼
                                   ┌─────────────────────────┐
                                   │ Queue: eventos-entrantes│  desacopla, reintenta, absorbe picos
                                   └────────────┬────────────┘
                                                ▼
                                   ┌─────────────────────────┐        ┌─────────────────────┐
                                   │ engine (Worker consumer)│ ─────► │ Durable Object      │
                                   │ resuelve contacto       │        │ ContactoSesión      │
                                   └─────────────────────────┘        │ (uno por contacto)  │
                                                                      │ estado del flujo,   │
                                                                      │ alarmas (delays),   │
                                                                      │ ejecución en serie  │
                                                                      └──────────┬──────────┘
                     ┌───────────────────────┬────────────────────────┬──────────┴───────────┐
                     ▼                       ▼                        ▼                      ▼
          ┌──────────────────┐   ┌──────────────────────┐  ┌───────────────────┐  ┌────────────────────┐
          │ D1 (SQL)         │   │ Claude API vía       │  │ Queue: salientes  │  │ Avisos a Marcelo   │
          │ contactos, flujos│   │ AI Gateway           │  │ → sender (Worker) │  │ (Telegram privado) │
          │ mensajes, eventos│   │ clasificación, NLU   │  │ rate limit, 24 h, │  └────────────────────┘
          └──────────────────┘   └──────────────────────┘  │ plantillas, retry │
          ┌──────────────────┐                             └─────────┬─────────┘
          │ R2: adjuntos     │                                       ▼
          │ KV: config/caché │                              API de cada plataforma
          └──────────────────┘

          ┌─────────────────────────────────────────────┐
          │ admin (Next.js en Workers) detrás de        │  editor de flujos, bandeja, contactos,
          │ Cloudflare Access (solo tu cuenta)          │  métricas, simulador
          └─────────────────────────────────────────────┘
```

### Por qué cada pieza

| Pieza | Función | Por qué esta y no otra |
|---|---|---|
| Worker `ingress` | Recibir webhooks | Meta exige respuesta rápida o desactiva la suscripción; el ingreso solo valida, encola y contesta 200 |
| Cloudflare Queues | Desacople y reintentos | Si el motor falla, el evento no se pierde; reintentos con cola de mensajes muertos |
| Durable Object por contacto | Estado y serialización | Garantiza un solo hilo por contacto y sus alarmas implementan los "Smart Delay" sin cron ni polling |
| D1 | Base relacional | Consultas de bandeja, segmentos y métricas; Time Travel para restaurar |
| R2 | Adjuntos | Las URL de medios de Meta expiran; se copian al recibirlas |
| AI Gateway + Claude | Comprensión de mensajes | Registro, caché y límite de gasto centralizados; se puede cambiar de modelo sin tocar el motor |
| Cloudflare Access | Autenticación del panel | Un solo usuario; no hay que programar login |

---

## 4. Modelo de datos (núcleo)

```sql
-- Identidad
contacts            (id, display_name, created_at, last_seen_at, status /* activo|baja|bloqueado */,
                     bot_paused_until, assigned_to_human BOOLEAN)
contact_identities  (contact_id, channel /* wa|ig|fb|tg|web|email */, external_id, handle,
                     window_expires_at,  -- vencimiento de la ventana de 24 h
                     UNIQUE(channel, external_id))
contact_fields      (contact_id, key, value, updated_at)          -- campos personalizados
tags                (id, name)
contact_tags        (contact_id, tag_id, added_at, source)

-- Conversación
messages            (id, contact_id, channel, direction /* in|out */, type, body_json,
                     external_message_id, flow_run_id, sent_by /* bot|humano */, status, created_at)
events_inbox        (event_id PRIMARY KEY, channel, received_at, processed_at)   -- idempotencia

-- Automatización
flows               (id, name, status /* borrador|activo|archivado */)
flow_versions       (id, flow_id, version, definition_json, published_at, checksum)
triggers            (id, flow_id, channel, kind /* keyword|comment|story_reply|story_mention|ref|intent|new_contact */,
                     config_json, priority, active)
flow_runs           (id, contact_id, flow_version_id, current_node, state_json,
                     status /* corriendo|esperando_input|esperando_delay|terminado|error */, started_at, updated_at)

-- Envíos masivos (sujetos a reglas de plataforma)
broadcasts          (id, name, segment_json, channel, template_name, scheduled_at, status)
broadcast_targets   (broadcast_id, contact_id, status, error)

-- Consentimiento y auditoría
consents            (contact_id, channel, kind /* marketing|servicio */, granted_at, revoked_at, evidence)
audit_log           (id, actor, action, entity, entity_id, diff_json, at)
```

La pieza que ManyChat no expone y conviene tener desde el día uno es `contact_identities`: separa "persona" de "cuenta en un canal". Cuando alguien escribe por Instagram y después por WhatsApp, el panel permite fusionarlos y conservar el historial.

---

## 5. Motor de flujos

### 5.1 Tipos de nodo

| Nodo | Qué hace | Equivalente en ManyChat |
|---|---|---|
| `send` | Envía texto, imagen, botones o respuestas rápidas | Send Message |
| `ask` | Envía una pregunta y espera respuesta; valida (email, teléfono AR, número, opción) y guarda en un campo | User Input |
| `condition` | Bifurca según campos, etiquetas, canal, horario | Condition |
| `action` | Agrega o quita etiquetas, setea campos, asigna a humano, suscribe a secuencia | Action |
| `delay` | Pausa hasta una fecha o durante un lapso (respetando ventana) | Smart Delay |
| `random` | Reparte por porcentajes (pruebas A/B) | Randomizer |
| `ai_classify` | Clasifica el mensaje con IA en categorías cerradas con salida estructurada | AI Step (más limitado) |
| `ai_reply` | Respuesta generada con instrucciones y límites estrictos, con revisión opcional | No existe igual |
| `http` | Llama a un servicio externo y mapea la respuesta a campos | External Request |
| `handoff` | Pausa el bot, resume el caso y te avisa | Live Chat |
| `goto` | Salta a otro flujo | Start Another Flow |

### 5.2 Ejemplo de flujo (comentario a DM para una nota del blog)

```yaml
flow: nota-despido-sin-causa
version: 3
trigger:
  kind: comment
  channel: ig
  config: { post_id: "*", keywords: ["DESPIDO", "INDEMNIZACION"], reply_public: "Te escribí por privado." }
nodes:
  inicio:
    type: send
    text: "Hola {{first_name}}. Te dejo la nota sobre despido sin causa: {{link}}. ¿Querés que el estudio revise tu caso?"
    quick_replies: [{ title: "Sí", next: pedir_datos }, { title: "No, gracias", next: fin }]
  pedir_datos:
    type: ask
    text: "¿En qué fecha fue el despido?"
    validate: date
    save_to: fecha_despido
    timeout: { after: 23h, next: fin }
    next: urgencia
  urgencia:
    type: condition
    if: "days_since(fields.fecha_despido) > 300"
    then: handoff_urgente      # se acerca el plazo de prescripción
    else: agendar
  handoff_urgente:
    type: handoff
    priority: alta
    note: "Despido de hace más de 10 meses: revisar prescripción."
  agendar:
    type: http
    call: calendar.proponer_turnos
    next: fin
  fin:
    type: send
    text: "Gracias. Esta respuesta es automática y no constituye asesoramiento jurídico."
```

### 5.3 Semántica de ejecución

1. Llega un evento al Durable Object del contacto.
2. Si hay un `flow_run` en `esperando_input`, el mensaje se entrega a ese nodo `ask`. Si no, se evalúan los disparadores por prioridad (palabra clave exacta, luego intención por IA, luego flujo por defecto).
3. El motor avanza nodo por nodo hasta encontrar uno que espera (input, delay, humano) o el fin. Cada paso se persiste antes de enviar, para que un reintento no duplique mensajes.
4. Los envíos se encolan en `salientes`; el sender aplica el límite por canal y verifica la ventana. Si la ventana venció, convierte el mensaje en plantilla (WhatsApp) o lo descarta y registra el motivo (Instagram/Messenger).
5. Los `delay` programan una alarma del Durable Object. Al dispararse, el motor retoma el flujo.

---

## 6. Canales: viabilidad real

| Canal | API | Requisitos | Costo | Viabilidad |
|---|---|---|---|---|
| Telegram | Bot API | Crear bot con BotFather | Gratis | Inmediata; sin revisión ni ventana de 24 h. Ideal para probar el motor |
| Web chat (vindexlegal.com.ar) | Propia (WebSocket a Durable Object) | Ninguno | Incluido | Inmediata; reemplaza o complementa el formulario de intake |
| WhatsApp | Cloud API | Número dedicado, cuenta de WhatsApp Business, verificación del negocio, plantillas aprobadas | Mensajes de servicio dentro de la ventana sin cargo; plantillas pagas por mensaje [A VERIFICAR: tarifa vigente para Argentina] | Alta, con trámite |
| Instagram | Graph API (Instagram Login) | Cuenta profesional, app de Meta, App Review para acceso avanzado | Gratis | Alta, con revisión de semanas |
| Messenger | Graph API | Página de Facebook, App Review | Gratis | Alta, misma revisión que Instagram |
| Correo | Email Routing / SMTP ya usado en intake | Dominio propio | Gratis | Inmediata |
| LinkedIn, X, TikTok DM | Sin API de mensajería accesible para uso individual | | | No viable; descartar |

La firma de los webhooks se verifica siempre: Meta firma con `X-Hub-Signature-256` (HMAC SHA-256 con el secreto de la app) y Telegram con el encabezado `X-Telegram-Bot-Api-Secret-Token`. Un webhook sin firma válida se descarta sin procesar.

---

## 7. Dónde supera a ManyChat (para tu caso concreto)

1. **Triage jurídico con IA.** `ai_classify` etiqueta cada consulta por fuero (laboral, familia, civil, penal, previsional), urgencia y tipo de cliente, con salida estructurada y categorías cerradas. ManyChat entiende intenciones genéricas; el nuestro entiende "me echaron el viernes" como laboral y urgente.
2. **Protocolo de urgencias.** Palabras o intenciones de violencia, amenaza o detención cortan el flujo, muestran los teléfonos de emergencia (144, 911, 137) y te mandan un aviso inmediato. Ningún flujo de marketing puede pisar este protocolo.
3. **Bandeja omnicanal con contexto.** Al pasar a humano, el sistema arma un resumen de cinco líneas (qué pasó, cuándo, qué pide, documentos recibidos) para que contestes sin leer todo el hilo.
4. **Integración con el estudio.** Alta directa en el intake de vindexlegal.com.ar, turnos en Google Calendar, recordatorios de audiencia o de documentación pendiente (dentro de las reglas de ventana o por plantilla).
5. **Flujos como código.** Los flujos viven en git, se prueban con un simulador ("si el contacto escribe X, el bot responde Y") y se despliegan como el sitio. Un cambio que rompe un flujo no llega a producción.
6. **Datos propios.** Sin límites de contactos ni planes por volumen; exportación completa en SQL.
7. **Privacidad por diseño.** Antes de mandar texto a la IA se reemplazan DNI, CUIT, teléfonos y nombres por marcadores; se usa una cuenta de API sin retención para entrenamiento.

---

## 8. Seguridad y cumplimiento

| Tema | Medida |
|---|---|
| Autenticación del panel | Cloudflare Access con tu cuenta y segundo factor; ninguna ruta del panel es pública |
| Tokens de plataformas | Secretos de Workers (`wrangler secret`), nunca en el repositorio; rotación de tokens de larga duración de Meta antes de su vencimiento |
| Webhooks | Verificación de firma, tolerancia de tiempo, idempotencia por `event_id` |
| Datos sensibles | Cifrado a nivel campo de `messages.body_json` con clave en secretos; acceso solo desde el panel |
| Retención | Mensajes de contactos que no son clientes se borran a los 12 meses; clientes, según política del estudio |
| Consentimiento | Registro de opt-in para envíos de marketing; palabra "BAJA" desuscribe en cualquier canal y es irreversible por el bot |
| Base de datos personales | Inscripción ante la AAIP; política de privacidad publicada en vindexlegal.com.ar (también la exige Meta) |
| Logs | Sin cuerpos de mensaje en logs ni en trazas; solo ids |
| IA | Respuestas generadas limitadas a orientación y agenda; nunca opinión sobre el caso; leyenda de respuesta automática |

---

## 9. Estructura del repositorio y DevOps

Monorepo con npm workspaces. La Fase 0 está implementada así:

```
sofullchat/
  apps/
    bot/              Worker único: webhooks, consumidores de colas, Durable Object ContactSession,
                      envíos, chat web y API del panel
      migrations/     esquema D1
      wrangler.jsonc  colas, D1, Durable Objects, límites y variables
  packages/
    core/             tipos canónicos (InboundEvent, OutboundMessage), ventanas por canal, utilidades
    flow-runtime/     intérprete de flujos, protocolo de urgencias y simulador; puro y testeable sin Cloudflare
    channels/         adaptadores de Telegram, chat web y WhatsApp; firma de webhooks de Meta
  flows/              flujos en YAML, versionados en git
  scripts/            compilación y validación de flujos
  .github/workflows/  CI
```

Decisiones de la Fase 0 respecto del diseño original:

| Diseño | Implementado en F0 | Motivo |
|---|---|---|
| Cuatro Workers (ingress, engine, sender, admin) | Un Worker con los tres roles | A este volumen separar no aporta y complica el despliegue. Los módulos ya están separados en archivos y se pueden partir sin reescribir |
| Versiones de flujos en D1 | Flujos en git, compilados al Worker | Cada despliegue es una versión; el historial es el de git |
| Panel Next.js | API del panel con token, sin interfaz todavía | La interfaz se construye sobre esta API en la fase siguiente |
| Chat web por WebSocket | Chat web por consulta periódica cada 2,5 s | Más simple y suficiente para un estudio |
| Cifrado a nivel campo de los mensajes | Implementado en F1: AES-256-GCM sobre mensajes, campos del contacto y teléfono | Clave en el secreto `MESSAGES_KEY` |
| IA (clasificación y resúmenes) | Pendiente (F3) | El protocolo de urgencias funciona hoy con frases, sin IA |

| Área | Decisión |
|---|---|
| Entornos | Local con `wrangler dev` (D1, colas y Durable Objects simulados) y producción |
| CI | GitHub Actions: tipos, tests (motor, flujos reales y adaptadores) y empaquetado del Worker |
| CD | `npm run deploy` corre todas las verificaciones antes de desplegar |
| Observabilidad | Logs de Workers, sin contenido de mensajes; estados de envío en `messages` |
| Respaldo | D1 Time Travel; exportación periódica a R2 pendiente |
| Costo estimado | Plan Workers Paid (USD 5/mes) cubre el volumen de un estudio; Queues y Durable Objects están incluidos en ese plan dentro de sus cuotas [A VERIFICAR: cuotas vigentes] |

---

### Fase 1 (WhatsApp): decisiones

| Tema | Decisión | Motivo |
|---|---|---|
| Identidad | BSUID (`from_user_id`) como identificador; el teléfono como dato secundario cifrado | Desde abril de 2026 el teléfono puede no venir en los webhooks si el usuario adoptó nombre de usuario; el BSUID viene siempre |
| Destinatario | `recipient` con el BSUID, o `to` si el contacto se identificó por teléfono | La API acepta BSUID para enviar desde julio de 2026 |
| Opciones | Botones (hasta 3, títulos de hasta 20) o lista (hasta 10, títulos de hasta 24) | Límites de la API v27.0 |
| Ventana de 24 h | El panel rechaza respuestas libres fuera de la ventana; las plantillas se envían por una ruta propia | Error 131047 de la API |
| Adjuntos | Se registra tipo e id; descarga a R2 pendiente | Reduce alcance de F1 |
| Estados | Los webhooks de estado actualizan `delivery_status` (enviado, entregado, leído, fallido) | Trazabilidad de cada mensaje |

### Fase 2 (Instagram y Messenger): decisiones

| Tema | Decisión | Motivo |
|---|---|---|
| Integración | Plataforma de mensajería de Meta con Facebook Login: token de página permanente, host `graph.facebook.com`, un webhook para los dos canales | Un solo token y un solo secreto; los tokens de Instagram Login vencen a los 60 días |
| Comentario a DM | Un comentario no abre la ventana: el motor une lo enviado en una única respuesta privada (`recipient.comment_id`) y espera la respuesta del contacto | Meta admite un solo mensaje por comentario, dentro de los 7 días |
| Opciones en Instagram | Respuestas rápidas en mensajes directos; numeradas en el texto de la respuesta privada | Las respuestas rápidas no se ven en escritorio y la respuesta privada de Instagram se documenta solo con texto |
| Identidad en Facebook | El id del comentario y el de Messenger difieren: alias guardado con el `recipient_id` que devuelve la respuesta privada | Continuidad de la conversación sin consultar perfiles |
| Repeticiones | `cooldown` por flujo y contacto (24 h por defecto) | Evitar respuestas en serie a quien comenta varias veces |
| Bucles | Se ignoran comentarios y ecos de la propia cuenta | La respuesta pública genera otro webhook de comentario |
| Ventana extendida | Etiqueta `HUMAN_AGENT` solo para respuestas desde el panel, entre 24 h y 7 días, si `META_HUMAN_AGENT=true` | Política de etiquetas de Meta: nunca contenido promocional |
| Urgencias y baja | No se aplican a comentarios públicos | Un comentario no es una consulta; evita respuestas privadas a palabras sueltas |

## 10. Plan por fases

| Fase | Alcance | Bloqueos externos | Resultado |
|---|---|---|---|
| F0 | Motor, D1, Durable Objects, panel mínimo, **Telegram y web chat** | Ninguno | Motor probado en producción con canales sin revisión |
| F1 | **WhatsApp Cloud API** con número dedicado, plantillas de servicio | Verificación del negocio en Meta | Canal principal de clientes |
| F2 | **Instagram y Messenger**: DM, comentario a DM, respuestas a historias | App Review (acceso avanzado) | Captación desde redes |
| F3 | IA: triage, resúmenes, protocolo de urgencias, agenda | Ninguno | Diferencial real frente a ManyChat |
| F4 | Envíos segmentados, métricas, fusión de identidades | Plantillas aprobadas | Seguimiento de clientes |

La solicitud de verificación del negocio y de App Review se inicia en paralelo con F0, porque es lo que más tarda.

---

## 11. Recomendación

Haría F0 sobre Cloudflare, en un repositorio separado, con Telegram y el web chat del sitio como primeros canales, y en paralelo iniciaría la verificación del negocio en Meta y la compra de un número exclusivo para la Cloud API. Así el motor se prueba con usuarios reales sin depender de ninguna aprobación, y cuando Meta habilita los permisos solo se agregan adaptadores.

Peor escenario razonable: Meta rechaza o demora la App Review (suele pedir correcciones del video o de la política de privacidad) y Instagram queda fuera durante uno o dos meses. Nuestro punto más débil es justamente ese: el canal que más se parece a ManyChat (comentario a DM) es el que más depende de un tercero. Se mitiga empezando el trámite el primer día y no prometiendo nada en redes hasta tenerlo aprobado.

## 12. Próximos pasos

1. Comprar un número (línea nueva) exclusivo para WhatsApp Business Platform.
2. Crear la app en Meta for Developers, vincularla al Business Portfolio del estudio e iniciar la verificación del negocio.
3. Publicar en vindexlegal.com.ar una política de privacidad específica de mensajería (requisito de Meta y de la Ley 25.326).
4. Iniciar la inscripción de la base de datos ante la AAIP.
5. Construir `packages/core` y `packages/flow-runtime` con su simulador.
6. Conectar el bot de Telegram y el web chat; migrar el formulario de intake a un flujo.
