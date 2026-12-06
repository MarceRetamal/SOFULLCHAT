/** Página mínima del chat web. Todo el contenido del bot se inserta como texto, nunca como HTML. */
export const WIDGET_HTML = `<!doctype html>
<html lang="es-AR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Chat</title>
<style>
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
  body { margin: 0; display: flex; flex-direction: column; height: 100dvh; }
  #log { flex: 1; overflow-y: auto; padding: 1rem; display: flex; flex-direction: column; gap: .5rem; }
  .m { max-width: 80%; padding: .6rem .8rem; border-radius: .8rem; white-space: pre-wrap; line-height: 1.35; }
  .bot { align-self: flex-start; background: #8881; }
  .yo { align-self: flex-end; background: #2563eb; color: #fff; }
  .qr { display: flex; flex-wrap: wrap; gap: .4rem; }
  .qr button { border: 1px solid #2563eb; background: none; color: inherit; border-radius: 1rem; padding: .35rem .8rem; cursor: pointer; }
  form { display: flex; gap: .5rem; padding: .75rem; border-top: 1px solid #8884; }
  input { flex: 1; padding: .6rem; border-radius: .5rem; border: 1px solid #8886; font: inherit; }
  button[type=submit] { padding: .6rem 1rem; border-radius: .5rem; border: 0; background: #2563eb; color: #fff; font: inherit; }
  small { padding: 0 .75rem .5rem; opacity: .7; }
</style>
</head>
<body>
<div id="log" aria-live="polite"></div>
<form id="f"><input id="t" autocomplete="off" maxlength="2000" placeholder="Escribí tu mensaje" aria-label="Mensaje"><button type="submit">Enviar</button></form>
<small>Respuestas automáticas. No constituyen asesoramiento jurídico.</small>
<script>
(() => {
  const base = location.pathname.replace(/\\/web\\/chat$/, "");
  const key = "sofullchat-session";
  let session = localStorage.getItem(key);
  if (!session) { session = crypto.randomUUID(); localStorage.setItem(key, session); }
  let cursor = Number(sessionStorage.getItem(key + "-cursor") || 0);
  const log = document.getElementById("log");
  const add = (text, who) => {
    const d = document.createElement("div");
    d.className = "m " + who;
    d.textContent = text;
    log.appendChild(d);
    log.scrollTop = log.scrollHeight;
  };
  const buttons = (qrs) => {
    const wrap = document.createElement("div");
    wrap.className = "qr";
    for (const q of qrs) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = q.title;
      b.onclick = () => { wrap.remove(); send({ payload: q.payload }, q.title); };
      wrap.appendChild(b);
    }
    log.appendChild(wrap);
  };
  async function send(body, shown) {
    add(shown, "yo");
    await fetch(base + "/web/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: session, clientMessageId: crypto.randomUUID(), ...body }),
    });
    poll();
  }
  async function poll() {
    const r = await fetch(base + "/web/messages?session=" + session + "&after=" + cursor);
    if (!r.ok) return;
    const { messages } = await r.json();
    for (const m of messages) {
      add(m.text, "bot");
      if (m.quickReplies && m.quickReplies.length) buttons(m.quickReplies);
      cursor = m.seq;
    }
    sessionStorage.setItem(key + "-cursor", String(cursor));
  }
  document.getElementById("f").onsubmit = (e) => {
    e.preventDefault();
    const t = document.getElementById("t");
    const text = t.value.trim();
    if (!text) return;
    t.value = "";
    send({ text }, text);
  };
  setInterval(poll, 2500);
  poll();
})();
</script>
</body>
</html>`;
