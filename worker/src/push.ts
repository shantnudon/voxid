/**
 * Web Push (RFC 8291 aes128gcm + RFC 8292 VAPID) on Workers, no dependencies.
 *
 * The payload only ever contains notification metadata ("call from @id") —
 * never message plaintext, because push payloads are decrypted by the push
 * service's client, not by us.
 */

const te = new TextEncoder();

export type PushSub = { endpoint: string; keys: { p256dh: string; auth: string } };

export interface PushEnv {
  VAPID_PUBLIC?: string;
  VAPID_PRIVATE?: string;
  VAPID_SUBJECT?: string;
}

export function b64u(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function ub64u(s: string): Uint8Array {
  const norm = s.replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm.length % 4 === 0 ? "" : "=".repeat(4 - (norm.length % 4));
  const bin = atob(norm + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function ab(u: Uint8Array): ArrayBuffer {
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(len);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey("raw", ab(key), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, ab(data)));
}

/**
 * aes128gcm single-record body:
 * salt(16) || rs(4, big-endian) || idlen(1) || as_public(65) || ciphertext
 */
export async function encryptPayload(sub: PushSub, plaintext: string): Promise<Uint8Array> {
  const uaPublic = ub64u(sub.keys.p256dh);
  const authSecret = ub64u(sub.keys.auth);

  const as = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const asPublic = new Uint8Array((await crypto.subtle.exportKey("raw", as.publicKey)) as ArrayBuffer);

  const uaKey = await crypto.subtle.importKey(
    "raw",
    ab(uaPublic),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  // workers-types calls this `$public`; the runtime (and the spec) use `public`.
  const ecdh = { name: "ECDH", public: uaKey } as unknown as SubtleCryptoDeriveKeyAlgorithm;
  const shared = new Uint8Array(await crypto.subtle.deriveBits(ecdh, as.privateKey, 256));

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prkKey = await hmac(authSecret, shared);
  const keyInfo = concat(te.encode("WebPush: info\0"), uaPublic, asPublic);
  const ikm = await hmac(prkKey, concat(keyInfo, new Uint8Array([1])));
  const prk = await hmac(salt, ikm);
  const cek = (
    await hmac(prk, concat(te.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([1])))
  ).slice(0, 16);
  const nonce = (
    await hmac(prk, concat(te.encode("Content-Encoding: nonce\0"), new Uint8Array([1])))
  ).slice(0, 12);

  const body = te.encode(plaintext);
  const padded = new Uint8Array(body.length + 1);
  padded.set(body);
  padded[body.length] = 0x02; // last-record delimiter

  const aesKey = await crypto.subtle.importKey("raw", ab(cek), { name: "AES-GCM", length: 128 }, false, [
    "encrypt",
  ]);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: ab(nonce) }, aesKey, ab(padded)),
  );

  const header = new Uint8Array(16 + 4 + 1 + 65);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096, false);
  header[20] = 65;
  header.set(asPublic, 21);

  return concat(header, ct);
}

/** The private key may be raw JWK JSON or base64url(JSON); .dev.vars hates braces. */
export function normalizePrivateKey(raw: string): string {
  const t = raw.trim();
  if (t.startsWith("{")) return t;
  try {
    return new TextDecoder().decode(ub64u(t));
  } catch {
    return t;
  }
}

export async function vapidHeaders(
  endpoint: string,
  publicKeyB64: string,
  privateJwkJson: string,
  subject: string,
): Promise<Record<string, string>> {
  const jwk = JSON.parse(normalizePrivateKey(privateJwkJson)) as JsonWebKey;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, [
    "sign",
  ]);

  const header = b64u(te.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(
    te.encode(
      JSON.stringify({
        aud: new URL(endpoint).origin,
        exp: Math.floor(Date.now() / 1000) + 12 * 3600,
        sub: subject,
      }),
    ),
  );
  const input = `${header}.${claims}`;
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, ab(te.encode(input))),
  );

  return {
    authorization: `vapid t=${input}.${b64u(sig)}, k=${publicKeyB64}`,
    "content-encoding": "aes128gcm",
    "content-type": "application/octet-stream",
    ttl: "60",
    urgency: "high",
  };
}

/** Returns the push service status code, or 0 when push is not configured / failed early. */
export async function sendPush(env: PushEnv, sub: PushSub, payload: string): Promise<number> {
  if (!env.VAPID_PUBLIC || !env.VAPID_PRIVATE) return 0;
  try {
    const body = await encryptPayload(sub, payload);
    const headers = await vapidHeaders(
      sub.endpoint,
      env.VAPID_PUBLIC,
      env.VAPID_PRIVATE,
      env.VAPID_SUBJECT ?? "mailto:admin@example.com",
    );
    const res = await fetch(sub.endpoint, {
      method: "POST",
      headers,
      body: ab(body),
      signal: AbortSignal.timeout(6000),
    });
    return res.status;
  } catch {
    return 0;
  }
}
