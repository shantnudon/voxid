import { authMessage, b64u, ub64u, ab, verifyB64 } from "@voxid/shared";
import type { Context } from "hono";
import type { Env, AuthUser } from "./env.js";

const te = new TextEncoder();
const DEV_SECRET = "dev-only-insecure-hmac-key-change-me";

export function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

function hmacKey(env: Env): Promise<CryptoKey> {
  const raw = env.AUTH_HMAC || (env.ENVIRONMENT === "production" ? "" : DEV_SECRET);
  if (!raw) throw new Error("AUTH_HMAC secret is not configured");
  return crypto.subtle.importKey(
    "raw",
    ab(te.encode(raw)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function hmac(env: Env, data: string): Promise<string> {
  const key = await hmacKey(env);
  const sig = await crypto.subtle.sign("HMAC", key, ab(te.encode(data)));
  return b64u(new Uint8Array(sig));
}

function ctEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const TOKEN_TTL = 24 * 60 * 60;

export async function issueToken(env: Env, uid: string): Promise<string> {
  const payload = b64u(te.encode(JSON.stringify({ sub: uid, exp: nowSec() + TOKEN_TTL })));
  const sig = await hmac(env, payload);
  return `${payload}.${sig}`;
}

export async function readToken(env: Env, token: string): Promise<string | null> {
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = await hmac(env, payload);
  if (!ctEqual(sig, expected)) return null;
  try {
    const data = JSON.parse(new TextDecoder().decode(ub64u(payload))) as { sub?: string; exp?: number };
    if (!data.sub || !data.exp || data.exp < nowSec()) return null;
    return data.sub;
  } catch {
    return null;
  }
}

export async function requireUser(
  c: Context<{ Bindings: Env }>,
  allowQueryToken = false,
): Promise<AuthUser | null> {
  let token = "";
  const auth = c.req.header("authorization");
  if (auth?.startsWith("Bearer ")) token = auth.slice(7);
  if (!token && allowQueryToken) {
    token = new URL(c.req.url).searchParams.get("token") ?? "";
  }
  if (!token) return null;
  const uid = await readToken(c.env, token);
  if (!uid) return null;
  const row = await c.env.DB.prepare("SELECT id FROM users WHERE uid = ? AND status = 'active'")
    .bind(uid)
    .first<{ id: string }>();
  if (!row) return null;
  return { uid, id: row.id };
}

/* ---------------- signup / auth flows ---------------- */

export type Challenge = { nonce: string; exp: number };

/** Stateless challenge: nonce carries its own expiry, signed end-to-end by the client. */
export function makeChallenge(): Challenge {
  const nonce = b64u(crypto.getRandomValues(new Uint8Array(16)));
  return { nonce, exp: nowSec() + 60 };
}

export function challengeMessage(nonce: string): string {
  return authMessage(nonce);
}

export async function verifyChallenge(
  signPub: string,
  nonce: string,
  sig: string,
): Promise<boolean> {
  return verifyB64(signPub, te.encode(challengeMessage(nonce)), sig);
}

/** Nonce must encode a fresh timestamp window to block replay. */
export function challengeIsFresh(c: Challenge): boolean {
  const now = nowSec();
  return c.exp > now - 5 && c.exp < now + 120;
}

/* ---------------- turnstile ---------------- */

export async function verifyTurnstile(
  env: Env,
  token: string | undefined,
  ip: string | null,
): Promise<boolean> {
  if (!env.TURNSTILE_SECRET) return true;
  if (!token) return false;
  const form = new FormData();
  form.set("secret", env.TURNSTILE_SECRET);
  form.set("response", token);
  if (ip) form.set("remoteip", ip);
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST",
    body: form,
  });
  const data = (await res.json()) as { success?: boolean };
  return data.success === true;
}
