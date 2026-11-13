export interface Env {
  DB: D1Database;
  USER: DurableObjectNamespace;
  ASSETS: Fetcher;

  ENVIRONMENT?: string;
  INSTANCE_NAME?: string;
  WS_HEARTBEAT_MS?: string;
  AUTH_HMAC?: string;

  TURN_MODE?: "stun" | "cloudflare" | "coturn";
  TURN_KEY_ID?: string;
  TURN_API_TOKEN?: string;
  TURN_URL?: string;
  TURN_SECRET?: string;

  TURNSTILE_SECRET?: string;

  VAPID_PUBLIC?: string;
  VAPID_PRIVATE?: string;
  VAPID_SUBJECT?: string;
}

export type AuthUser = { uid: string; id: string };
