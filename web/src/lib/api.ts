import type { AuthChallenge, Config, LookupResult } from "@voxid/shared";

export class ApiError extends Error {
  constructor(
    public code: string,
    message?: string,
    public status = 0,
  ) {
    super(message ?? code);
  }
}

let token = "";
export function setToken(t: string) {
  token = t;
}
export function getToken() {
  return token;
}

async function req<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body) headers.set("content-type", "application/json");
  if (token) headers.set("authorization", `Bearer ${token}`);

  const res = await fetch(path, { ...init, headers });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as unknown) : null;

  if (!res.ok) {
    const err = data as { error?: string; message?: string } | null;
    throw new ApiError(err?.error ?? "http_error", err?.message, res.status);
  }
  return data as T;
}

export const api = {
  config: () => req<Config>("/api/config"),

  signup: (body: {
    id: string;
    signPub: string;
    boxPub: string;
    bindSig: string;
    turnstileToken?: string;
  }) => req<{ id: string }>("/api/signup", { method: "POST", body: JSON.stringify(body) }),

  lookup: (id: string) => req<LookupResult>(`/api/lookup/${encodeURIComponent(id)}`),

  challenge: (id: string) =>
    req<AuthChallenge>("/api/auth/challenge", { method: "POST", body: JSON.stringify({ id }) }),

  verify: (id: string, ch: AuthChallenge, sig: string) =>
    req<{ token: string; id: string }>("/api/auth/verify", {
      method: "POST",
      body: JSON.stringify({ id, nonce: ch.nonce, exp: ch.exp, sig }),
    }),

  me: () => req<{ id: string; signPub: string; boxPub: string }>("/api/me"),

  claimId: (id: string, bindSig: string) =>
    req<{ id: string }>("/api/id/claim", { method: "POST", body: JSON.stringify({ id, bindSig }) }),

  turn: () =>
    req<{ iceServers: RTCIceServer[] }>("/api/turn").catch(() => ({
      iceServers: [{ urls: ["stun:stun.cloudflare.com:3478"] }],
    })),

  pushKey: () => req<{ key: string | null }>("/api/push/key"),

  pushSubscribe: (sub: { endpoint: string; keys: { p256dh: string; auth: string } }) =>
    req<{ ok: boolean }>("/api/push/subscribe", { method: "POST", body: JSON.stringify(sub) }),

  pushUnsubscribe: (endpoint: string) =>
    req<{ ok: boolean }>("/api/push/unsubscribe", { method: "POST", body: JSON.stringify({ endpoint }) }),
};
