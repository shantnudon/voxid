import { describe, expect, it } from "vitest";
import { b64u, encryptPayload, ub64u, vapidHeaders } from "../worker/src/push.js";

const te = new TextEncoder();

function ab(u: Uint8Array): ArrayBuffer {
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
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

/** Decrypt an aes128gcm body the way a browser's push service client would. */
async function decryptAsUserAgent(
  body: Uint8Array,
  uaPrivate: CryptoKey,
  uaPublic: Uint8Array,
  authSecret: Uint8Array,
): Promise<string> {
  const salt = body.slice(0, 16);
  const rs = new DataView(body.buffer, body.byteOffset).getUint32(16, false);
  expect(rs).toBe(4096);
  const idlen = body[20]!;
  expect(idlen).toBe(65);
  const asPublic = body.slice(21, 21 + idlen);
  const ct = body.slice(21 + idlen);

  const asKey = await crypto.subtle.importKey(
    "raw",
    ab(asPublic),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: asKey } as unknown as SubtleCryptoDeriveKeyAlgorithm,
      uaPrivate,
      256,
    ),
  );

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

  const aesKey = await crypto.subtle.importKey("raw", ab(cek), { name: "AES-GCM", length: 128 }, false, [
    "decrypt",
  ]);
  const pt = new Uint8Array(
    await crypto.subtle.decrypt({ name: "AES-GCM", iv: ab(nonce) }, aesKey, ab(ct)),
  );

  expect(pt[pt.length - 1]).toBe(0x02); // delimiter
  return new TextDecoder().decode(pt.slice(0, pt.length - 1));
}

async function makeSubscription() {
  const ua = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ])) as CryptoKeyPair;
  const uaPublic = new Uint8Array((await crypto.subtle.exportKey("raw", ua.publicKey)) as ArrayBuffer);
  const auth = crypto.getRandomValues(new Uint8Array(16));
  return {
    uaPrivate: ua.privateKey,
    uaPublic,
    auth,
    sub: {
      endpoint: "https://fcm.googleapis.com/fcm/send/abc123",
      keys: { p256dh: b64u(uaPublic), auth: b64u(auth) },
    },
  };
}

describe("web push encryption (RFC 8291)", () => {
  it("produces a body the subscriber can decrypt", async () => {
    const { uaPrivate, uaPublic, auth, sub } = await makeSubscription();
    const payload = JSON.stringify({ type: "call", from: "aisha", callId: "x" });

    const body = await encryptPayload(sub, payload);
    expect(body.length).toBeGreaterThan(86);

    const plain = await decryptAsUserAgent(body, uaPrivate, uaPublic, auth);
    expect(JSON.parse(plain)).toEqual({ type: "call", from: "aisha", callId: "x" });
  });

  it("uses a fresh salt + ephemeral key per message", async () => {
    const { sub } = await makeSubscription();
    const a = await encryptPayload(sub, "same");
    const b = await encryptPayload(sub, "same");
    expect(Buffer.from(a.slice(0, 16)).equals(Buffer.from(b.slice(0, 16)))).toBe(false);
    expect(Buffer.from(a.slice(21, 86)).equals(Buffer.from(b.slice(21, 86)))).toBe(false);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
  });

  it("cannot be decrypted with the wrong auth secret", async () => {
    const { uaPrivate, uaPublic, sub } = await makeSubscription();
    const body = await encryptPayload(sub, "secret");
    const wrongAuth = crypto.getRandomValues(new Uint8Array(16));
    await expect(decryptAsUserAgent(body, uaPrivate, uaPublic, wrongAuth)).rejects.toThrow();
  });
});

describe("vapid headers (RFC 8292)", () => {
  it("signs a JWT the push service can verify", async () => {
    const keys = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair;
    const jwk = (await crypto.subtle.exportKey("jwk", keys.privateKey)) as JsonWebKey;
    const pub = new Uint8Array((await crypto.subtle.exportKey("raw", keys.publicKey)) as ArrayBuffer);

    const headers = await vapidHeaders(
      "https://fcm.googleapis.com/fcm/send/abc",
      b64u(pub),
      JSON.stringify(jwk),
      "mailto:test@example.com",
    );

    expect(headers["content-encoding"]).toBe("aes128gcm");

    const auth = headers.authorization!;
    expect(auth.startsWith("vapid t=")).toBe(true);
    const jwt = auth.slice("vapid t=".length, auth.indexOf(", k="));
    const [h, c, s] = jwt.split(".");
    const claims = JSON.parse(new TextDecoder().decode(ub64u(c!)));
    expect(claims.aud).toBe("https://fcm.googleapis.com");
    expect(claims.sub).toBe("mailto:test@example.com");
    expect(claims.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));

    const verifyKey = await crypto.subtle.importKey(
      "raw",
      ab(pub),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    const ok = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      verifyKey,
      ab(ub64u(s!)),
      ab(te.encode(`${h}.${c}`)),
    );
    expect(ok).toBe(true);
  });
});
