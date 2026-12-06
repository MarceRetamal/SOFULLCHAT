# SOFULLCHAT

Automatizador de mensajería de uso personal, inspirado en el funcionamiento de ManyChat: flujos conversacionales, disparadores por palabra clave, bandeja humana y demoras, sobre canales propios. Uso personal, sin fines comerciales.

Corre en Cloudflare Workers con Queues, Durable Objects (uno por contacto) y D1.

## Estado

| Fase | Alcance | Estado |
|---|---|---|
| F0 | Motor de flujos, simulador, Telegram, chat web, API del panel, protocolo de urgencias | Implementada |
| F1 | WhatsApp Cloud API, cifrado de mensajes y datos, plantillas, estados de entrega | Implementada; falta configurar el número y la app en Meta |
| F2 | Instagram y Messenger: mensajes directos, comentario a mensaje privado, historias | Implementada; falta App Review y configuración en Meta |
| F3 | IA: clasificación, resúmenes, agenda | Pendiente |

## Uso rápido

```bash
npm install
```

```bash
npm run check
```

```bash
npm run dev
```

## Documentación

- [Diseño de arquitectura](docs/ARQUITECTURA.md)
- [Puesta en marcha y operación](docs/OPERACION.md)
- [Cómo escribir flujos](docs/FLUJOS.md)
