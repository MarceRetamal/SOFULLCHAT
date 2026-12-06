/**
 * Cifrado a nivel campo (AES-256-GCM) para el contenido de los mensajes, los campos del contacto
 * y su teléfono. La clave vive en el secreto MESSAGES_KEY (32 bytes en base64).
 * Formato guardado: "v1:" + base64(iv de 12 bytes + texto cifrado).
 * Los valores sin prefijo se leen como texto plano (datos previos o entorno local sin clave).
 */
const PREFIX = "v1:";

function toB64(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function fromB64(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

export interface Sealer {
  seal(plain: string): Promise<string>;
  open(stored: string): Promise<string>;
  readonly encrypted: boolean;
}

const plain: Sealer = {
  encrypted: false,
  seal: async (s) => s,
  open: async (s) => s,
};

const cache = new Map<string, Promise<Sealer>>();

export function getSealer(b64Key: string | undefined): Promise<Sealer> {
  if (!b64Key) return Promise.resolve(plain);
  let p = cache.get(b64Key);
  if (!p) {
    p = createSealer(b64Key);
    cache.set(b64Key, p);
  }
  return p;
}

async function createSealer(b64Key: string): Promise<Sealer> {
  const raw = fromB64(b64Key);
  if (raw.length !== 32) throw new Error("MESSAGES_KEY debe tener 32 bytes en base64");
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  return {
    encrypted: true,
    async seal(s) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(s)));
      const out = new Uint8Array(iv.length + ct.length);
      out.set(iv);
      out.set(ct, iv.length);
      return PREFIX + toB64(out);
    },
    async open(stored) {
      if (!stored.startsWith(PREFIX)) return stored;
      const data = fromB64(stored.slice(PREFIX.length));
      const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: data.slice(0, 12) }, key, data.slice(12));
      return dec.decode(pt);
    },
  };
}
