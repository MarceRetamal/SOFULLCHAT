# Cómo escribir flujos

Los flujos viven en `flows/*.yaml`. Al compilar (`npm run build:flows`, que también corre en `dev`, `test` y `deploy`) se validan todos: un nodo inexistente, un salto a otro flujo que no existe o una opción mal armada frenan el despliegue.

## Estructura

```yaml
id: mi-flujo           # minúsculas, números y guiones
version: 1             # subila cuando cambies el flujo
description: Para qué sirve
triggers: [...]        # cuándo empieza
start: primer_nodo
nodes:
  primer_nodo: { type: send, text: "Hola {{first_name}}", next: segundo }
```

## Disparadores

| kind | Cuándo se dispara |
|---|---|
| `keyword` | El mensaje coincide con una palabra clave. `match: exact` (mensaje completo) o `contains` (palabra dentro del mensaje). `priority` desempata. `channels` lo limita a ciertos canales |
| `comment` | Comentario público en Instagram o Facebook. `keywords` (opcional; sin ellas, cualquier comentario), `match` (`contains` por defecto), `media_ids` para limitarlo a publicaciones, `channels` (`instagram`, `messenger`), `reply_public` (textos de respuesta pública; se elige uno al azar) y `cooldown` (no repetir al mismo contacto antes de ese lapso; 24h por defecto) |
| `story_reply` | Respuesta a una historia de Instagram, con `keywords` opcionales. Tiene prioridad sobre las palabras clave comunes |
| `story_mention` | Mención de la cuenta en una historia de Instagram. Nunca responde una pregunta pendiente |
| `new_contact` | Primer mensaje de un contacto |
| `default` | Ningún otro disparador coincidió |

Orden para mensajes directos: respuesta a historia, palabra clave, contacto nuevo, por defecto. Los comentarios solo activan disparadores `comment`.

Flujos de comentario: Meta admite un único mensaje privado por comentario, así que todo lo que el flujo envía hasta la primera pregunta se une en ese mensaje. No pongas demoras antes de esa pregunta (lo que venga después de una demora no llega si la persona nunca contestó). Ver `flows/comentarios.yaml`.

 Una palabra clave interrumpe una pregunta cerrada (opciones, fecha, teléfono) si la respuesta no es válida; nunca interrumpe una pregunta de texto libre.

## Nodos

| type | Campos | Qué hace |
|---|---|---|
| `send` | `text`, `next` | Envía un mensaje |
| `ask` | `text`, `validate`, `options`, `save_to`, `retry_text`, `max_retries`, `on_invalid`, `timeout`, `next` | Pregunta y espera. `validate`: `text`, `email`, `phone_ar`, `number`, `date` (dd/mm/aaaa) u `options`. Sin `on_invalid`, al agotar reintentos deriva a una persona |
| `condition` | `when`, `then`, `else` | Bifurca |
| `action` | `add_tags`, `remove_tags`, `set_fields`, `next` | Modifica etiquetas y campos |
| `delay` | `for` (`45s`, `30m`, `2h`, `1d`), `next` | Pausa. En canales con ventana de 24 h, si la ventana se cerró no envía |
| `random` | `branches: [{weight, next}]` | Reparte por pesos (pruebas A/B) |
| `handoff` | `priority` (`normal`/`alta`), `text`, `note` | Deriva a una persona y te avisa |
| `goto` | `flow`, `node` | Salta a otro flujo |
| `end` | | Termina |

## Condiciones

```yaml
when:
  all:
    - { tag: despido }
    - { field: fecha_despido, op: days_since_gt, value: 300 }
    - not: { channel: web }
```

Operadores de campo: `eq`, `neq`, `contains`, `exists`, `gt`, `lt`, `days_since_gt`, `days_since_lt`. También `all`, `any`, `not`, `tag` y `channel`.

## Plantillas

`{{first_name}}`, `{{name}}`, `{{channel}}` y `{{fields.clave}}`.

## Probar un flujo

Agregá una conversación en `packages/flow-runtime/test/flows.test.ts` con el simulador:

```ts
const sim = new Simulator(repoFlows());
sim.say("hola");
sim.tap("laboral");
sim.advance("23h"); // dispara demoras y vencimientos
expect(sim.state.fields.area).toBe("laboral");
```
