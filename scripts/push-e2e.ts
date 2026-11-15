/**
 * End-to-end Web Push test.
 *
 * Acts as a fake push service: the app server encrypts + signs a push, we
 * receive it, verify the VAPID JWT, decrypt the aes128gcm body and assert the
 * payload. Run against a local instance:  bun scripts/push-e2e.ts
 */
import http from "node:http";
import {
  authMessage,
  createIdentity,
  signBytes,
  type Identity,
} from "../shared/src/index.js";

const BASE = process.env.VOXID_BASE ?? "http://127.0.0.1:8787";
const PORT = 9999;
const te = new TextEncoder();

const b64u = (u: Uint8Array) =>
  Buffer.from(u).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const ab = (u: Uint8Array) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;

function ub64u(s: string): Uint8Array {
  const norm = s.replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm.length % 4 === 0 ? "" : "=".repeat(4 - (norm.length % 4));
  return new Uint8Array(Buffer.from(norm + pad, "base64"));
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

let failures = 0;
function check(name: string, ok: boolean, extra = "") {
  if (ok) console.log(`  ✅ ${name}`);
  else {
    failures++;
    console.log(`  ❌ ${name} ${extra}`);
  }
}

/* ---------------- fake push service ---------------- */

type Captured = { headers: http.IncomingHttpHeaders; body: Uint8Array };
const captured: Captured[] = [];
const waiters: ((c: Captured) => void)[] = [];

const server = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const item = { headers: req.headers, body: new Uint8Array(Buffer.concat(chunks)) };
    captured.push(item);
    res.writeHead(201).end();
    for (const w of [...waiters]) w(item);
  });
});

function nextPush(ms = 8000): Promise<Captured> {
  const existing = captured.shift();
  if (existing) return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("no push received")), ms);
    const w = (c: Captured) => {
      clearTimeout(t);
      waiters.splice(waiters.indexOf(w), 1);
      captured.shift();
      resolve(c);
    };
    waiters.push(w);
  });
}

/* ---------------- push decryption (as the browser would) ---------------- */

async function decrypt(body: Uint8Array, uaPrivate: CryptoKey, uaPublic: Uint8Array, auth: Uint8Array) {
  const salt = body.slice(0, 16);
  const idlen = body[20]!;
  const asPublic = body.slice(21, 21 + idlen);
  const ct = body.slice(21 + idlen);

  const asKey = await crypto.subtle.importKey("raw", ab(asPublic), { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: asKey } as never, uaPrivate, 256),
  );

  const prkKey = await hmac(auth, shared);
  const ikm = await hmac(prkKey, concat(te.encode("WebPush: info\0"), uaPublic, asPublic, new Uint8Array([1])));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(te.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(te.encode("Content-Encoding: nonce\0"), new Uint8Array([1])))).slice(0, 12);

  const key = await crypto.subtle.importKey("raw", ab(cek), { name: "AES-GCM", length: 128 }, false, ["decrypt"]);
  const pt = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: ab(nonce) }, key, ab(ct)));
  return new TextDecoder().decode(pt.slice(0, pt.length - 1));
}

/* ---------------- api helpers ---------------- */

async function call(path: string, init: RequestInit = {}) {
  const res = await fetch(BASE + path, init);
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

async function makeUser(id: string): Promise<{ identity: Identity; token: string }> {
  const identity = await createIdentity(id);
  const signup = await call("/api/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, signPub: identity.signPub, boxPub: identity.boxPub, bindSig: identity.bindSig }),
  });
  if (signup.status !== 200) throw new Error(`signup: ${JSON.stringify(signup.data)}`);

  const ch = await call("/api/auth/challenge", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id }),
  });
  const sig = await signBytes(identity.signPriv, te.encode(authMessage(ch.data.nonce)));
  const v = await call("/api/auth/verify", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id, nonce: ch.data.nonce, exp: ch.data.exp, sig }),
  });
  if (v.status !== 200) throw new Error(`verify: ${JSON.stringify(v.data)}`);
  return { identity, token: v.data.token };
}

const tag = String(Date.now()).slice(-5);

await new Promise<void>((r) => server.listen(PORT, "127.0.0.1", () => r()));

try {
  console.log("\n== setup ==");
  const cfg = await call("/api/config");
  check("push advertised in config", cfg.data.features.push === true);
  const vapidPublic = cfg.data.pushKey as string;
  check("vapid public key exposed", typeof vapidPublic === "string" && vapidPublic.length > 60);

  const callee = await makeUser("e2epush" + tag + "a");
  const caller = await makeUser("e2epush" + tag + "b");

  // synthetic subscription, as a browser would produce
  const ua = (await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
  const uaPublic = new Uint8Array((await crypto.subtle.exportKey("raw", ua.publicKey)) as ArrayBuffer);
  const authSecret = crypto.getRandomValues(new Uint8Array(16));
  const endpoint = `http://127.0.0.1:${PORT}/push/${tag}`;

  const subRes = await call("/api/push/subscribe", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${callee.token}` },
    body: JSON.stringify({ endpoint, keys: { p256dh: b64u(uaPublic), auth: b64u(authSecret) } }),
  });
  check("subscription stored", subRes.status === 200 && subRes.data.ok === true);

  console.log("\n== incoming call while the callee is offline ==");
  const ws = new WebSocket(`${BASE.replace(/^http/, "ws")}/api/ws?token=${encodeURIComponent(caller.token)}`);
  const frames: any[] = [];
  await new Promise<void>((res, rej) => {
    ws.onopen = () => res();
    ws.onerror = () => rej(new Error("ws error"));
    ws.onmessage = (e) => frames.push(JSON.parse(String(e.data)));
  });
  await new Promise((r) => setTimeout(r, 250));

  const callId = crypto.randomUUID();
  ws.send(
    JSON.stringify({
      t: "call.offer",
      callId,
      to: "e2epush" + tag + "a",
      sdp: "v=0\r\na=fingerprint:sha-256 AA:BB\r\n",
      fpSig: "sig",
    }),
  );

  const push = await nextPush(10000);
  check("push service received a request", push.body.length > 90);
  check("content-encoding is aes128gcm", push.headers["content-encoding"] === "aes128gcm");
  check("authorization is a vapid JWT", String(push.headers["authorization"] ?? "").startsWith("vapid t="));

  const plain = await decrypt(push.body, ua.privateKey, uaPublic, authSecret);
  const payload = JSON.parse(plain);
  check("payload decrypts to a call notice", payload.type === "call" && payload.callId === callId);
  check("payload carries only the sender id", payload.from === "e2epush" + tag + "b");

  // VAPID signature must verify against the advertised public key
  const auth = String(push.headers["authorization"]);
  const jwt = auth.slice("vapid t=".length, auth.indexOf(", k="));
  const [h, c, s] = jwt.split(".");
  const claims = JSON.parse(new TextDecoder().decode(ub64u(c!)));
  check("vapid audience is the push service origin", claims.aud === `http://127.0.0.1:${PORT}`);
  const vk = await crypto.subtle.importKey("raw", ab(ub64u(vapidPublic)), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const sigOk = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    vk,
    ab(ub64u(s!)),
    ab(te.encode(`${h}.${c}`)),
  );
  check("vapid JWT signature verifies", sigOk);

  await new Promise((r) => setTimeout(r, 400));
  const declined = frames.find((f) => f.t === "call.declined");
  check("caller keeps ringing instead of getting 'offline'", !declined, JSON.stringify(declined));
  ws.close();

  console.log(`\n${failures === 0 ? "ALL PASS" : "FAILURES"}\n`);
} finally {
  server.close();
}

process.exit(failures === 0 ? 0 : 1);
