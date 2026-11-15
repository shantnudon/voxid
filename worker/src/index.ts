import { Hono } from "hono";
import {
  bindingMessage,
  normalizeId,
  validateId,
  verifyB64,
  type AuthChallenge,
  type Config,
  type SignupBody,
} from "@voxid/shared";
import type { Env } from "./env.js";
import {
  challengeIsFresh,
  issueToken,
  makeChallenge,
  nowSec,
  requireUser,
  verifyChallenge,
  verifyTurnstile,
} from "./auth.js";
import { UserDO } from "./durable/user.js";
import type { PushSub } from "./push.js";

export { UserDO };

const app = new Hono<{ Bindings: Env }>();
const te = new TextEncoder();
const DAY = 86_400_000;

app.get("/api/health", (c) => c.json({ ok: true, t: Date.now() }));

app.get("/api/config", (c) => {
  const cfg: Config = {
    instance: c.env.INSTANCE_NAME ?? "voxid",
    wsPath: "/api/ws",
    // Workers path: hibernation means no heartbeat. Tunnel/self-host path must send one.
    wsHeartbeatMs: Number(c.env.WS_HEARTBEAT_MS ?? 0),
    turn: { mode: (c.env.TURN_MODE ?? "stun") as Config["turn"]["mode"], endpoint: "/api/turn" },
    limits: { msgBytes: 20_000, inboxDays: 30, idChangeDays: 30 },
    features: {
      calls: true,
      text: true,
      push: !!(c.env.VAPID_PUBLIC && c.env.VAPID_PRIVATE),
      turnstile: !!c.env.TURNSTILE_SECRET,
    },
    pushKey: c.env.VAPID_PUBLIC ?? null,
  };
  return c.json(cfg);
});

/* --------------------------------- signup --------------------------------- */

app.post("/api/signup", async (c) => {
  let body: SignupBody;
  try {
    body = await c.req.json<SignupBody>();
  } catch {
    return c.json({ error: "bad_json" }, 400);
  }

  const check = validateId(body.id ?? "");
  if (!check.ok) return c.json({ error: check.reason, message: check.message }, 400);
  const id = check.id;

  if (!body.signPub || !body.boxPub || !body.bindSig) {
    return c.json({ error: "missing_keys" }, 400);
  }

  const ok = await verifyB64(body.signPub, te.encode(bindingMessage(id, body.boxPub)), body.bindSig);
  if (!ok) return c.json({ error: "bad_binding", message: "Keys aur ID ka signature match nahi karta" }, 400);

  const ip = c.req.header("cf-connecting-ip") ?? null;
  if (!(await verifyTurnstile(c.env, body.turnstileToken, ip))) {
    return c.json({ error: "turnstile_failed" }, 400);
  }

  const uid = crypto.randomUUID();
  const res = await c.env.DB.prepare(
    `INSERT INTO users(uid, id, sign_pub, box_pub, bind_sig, host, created_at)
     VALUES(?,?,?,?,?,?,?)
     ON CONFLICT(id) DO NOTHING`,
  )
    .bind(uid, id, body.signPub, body.boxPub, body.bindSig, new URL(c.req.url).host, Date.now())
    .run();

  if (!res.meta.changes) return c.json({ error: "id_taken", message: "Ye ID pehle se liya hua hai" }, 409);

  return c.json({ id });
});

/* -------------------------------- directory ------------------------------- */

app.get("/api/lookup/:id", async (c) => {
  const raw = c.req.param("id");
  const check = validateId(raw);
  if (!check.ok) return c.json({ error: check.reason }, 400);

  const row = await c.env.DB.prepare(
    `SELECT u.id, u.sign_pub, u.box_pub FROM users u
     WHERE u.id = ? AND u.status = 'active'`,
  )
    .bind(check.id)
    .first<{ id: string; sign_pub: string; box_pub: string }>();

  if (row) return c.json({ id: row.id, signPub: row.sign_pub, boxPub: row.box_pub });

  // fall back to a 90-day rename alias
  const alias = await c.env.DB.prepare(
    `SELECT u.id, u.sign_pub, u.box_pub FROM aliases a
     JOIN users u ON u.uid = a.uid
     WHERE a.id = ? AND a.expires_at > ? AND u.status = 'active'`,
  )
    .bind(check.id, Date.now())
    .first<{ id: string; sign_pub: string; box_pub: string }>();

  if (alias) return c.json({ id: alias.id, signPub: alias.sign_pub, boxPub: alias.box_pub });
  return c.json({ error: "not_found" }, 404);
});

/* ---------------------------------- auth ---------------------------------- */

app.post("/api/auth/challenge", async (c) => {
  // Always answer: existence must not be enumerable.
  const ch: AuthChallenge = makeChallenge();
  return c.json(ch);
});

app.post("/api/auth/verify", async (c) => {
  const body = await c.req.json<{ id?: string; nonce?: string; exp?: number; sig?: string }>().catch(() => null);
  if (!body?.id || !body.nonce || !body.exp || !body.sig) return c.json({ error: "bad_request" }, 400);
  if (!challengeIsFresh({ nonce: body.nonce, exp: body.exp })) {
    return c.json({ error: "stale_challenge" }, 400);
  }

  const row = await c.env.DB.prepare(
    "SELECT uid, id, sign_pub FROM users WHERE id = ? AND status = 'active'",
  )
    .bind(normalizeId(body.id))
    .first<{ uid: string; id: string; sign_pub: string }>();

  if (!row) return c.json({ error: "unauthorized" }, 401);
  if (!(await verifyChallenge(row.sign_pub, body.nonce, body.sig))) {
    return c.json({ error: "unauthorized" }, 401);
  }

  return c.json({ token: await issueToken(c.env, row.uid), id: row.id });
});

app.get("/api/me", async (c) => {
  const me = await requireUser(c);
  if (!me) return c.json({ error: "unauthorized" }, 401);
  const row = await c.env.DB.prepare("SELECT sign_pub, box_pub FROM users WHERE uid = ?")
    .bind(me.uid)
    .first<{ sign_pub: string; box_pub: string }>();
  return c.json({ id: me.id, signPub: row?.sign_pub, boxPub: row?.box_pub });
});

/* ------------------------------- id claiming ------------------------------ */

app.post("/api/id/claim", async (c) => {
  const me = await requireUser(c);
  if (!me) return c.json({ error: "unauthorized" }, 401);

  const body = await c.req.json<{ id?: string; bindSig?: string }>().catch(() => null);
  if (!body?.id || !body.bindSig) return c.json({ error: "bad_request" }, 400);

  const check = validateId(body.id);
  if (!check.ok) return c.json({ error: check.reason, message: check.message }, 400);
  const newId = check.id;
  if (newId === me.id) return c.json({ id: newId });

  const row = await c.env.DB.prepare(
    "SELECT id, box_pub, id_changed_at FROM users WHERE uid = ?",
  )
    .bind(me.uid)
    .first<{ id: string; box_pub: string; id_changed_at: number | null }>();
  if (!row) return c.json({ error: "unauthorized" }, 401);

  if (row.id_changed_at && Date.now() - row.id_changed_at < 30 * DAY) {
    const days = Math.ceil((30 * DAY - (Date.now() - row.id_changed_at)) / DAY);
    return c.json({ error: "cooldown", message: `${days} din baad try karo` }, 429);
  }

  if (!(await verifyB64((await signPubOf(c.env, me.uid)) ?? "", te.encode(bindingMessage(newId, row.box_pub)), body.bindSig))) {
    return c.json({ error: "bad_binding" }, 400);
  }

  await c.env.DB.batch([
    c.env.DB.prepare("INSERT OR IGNORE INTO aliases(id, uid, expires_at) VALUES(?,?,?)").bind(
      row.id,
      me.uid,
      Date.now() + 90 * DAY,
    ),
    c.env.DB.prepare("UPDATE users SET id = ?, bind_sig = ?, id_changed_at = ? WHERE uid = ?").bind(
      newId,
      body.bindSig,
      Date.now(),
      me.uid,
    ),
  ]);

  return c.json({ id: newId });
});

async function signPubOf(env: Env, uid: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT sign_pub FROM users WHERE uid = ?")
    .bind(uid)
    .first<{ sign_pub: string }>();
  return row?.sign_pub ?? null;
}

/* --------------------------------- socket --------------------------------- */

app.get("/api/ws", async (c) => {
  const me = await requireUser(c, true);
  if (!me) return c.json({ error: "unauthorized" }, 401);
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") {
    return c.text("expected websocket", 426);
  }

  const stub = c.env.USER.get(c.env.USER.idFromName(me.uid));
  // Rewrite to the DO-internal path: the DO must not depend on public routing.
  const req = new Request("https://do.local/ws", c.req.raw);
  req.headers.set("x-voxid-uid", me.uid);
  req.headers.set("x-voxid-id", me.id);
  return stub.fetch(req);
});

/* ---------------------------------- turn ---------------------------------- */

app.get("/api/turn", async (c) => {
  const me = await requireUser(c);
  if (!me) return c.json({ error: "unauthorized" }, 401);
  const mode = c.env.TURN_MODE ?? "stun";

  if (mode === "cloudflare" && c.env.TURN_KEY_ID && c.env.TURN_API_TOKEN) {
    const res = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${c.env.TURN_KEY_ID}/credentials/generate`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${c.env.TURN_API_TOKEN}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ ttl: 7200 }),
      },
    );
    if (!res.ok) return c.json({ iceServers: stunOnly() });
    const data = (await res.json()) as { iceServers?: unknown };
    return c.json({ iceServers: data.iceServers ? [data.iceServers] : stunOnly() });
  }

  if (mode === "coturn" && c.env.TURN_URL && c.env.TURN_SECRET) {
    const ttl = 7200;
    const username = `${nowSec() + ttl}:${me.uid}`;
    const key = await crypto.subtle.importKey(
      "raw",
      te.encode(c.env.TURN_SECRET),
      { name: "HMAC", hash: "SHA-1" },
      false,
      ["sign"],
    );
    const mac = await crypto.subtle.sign("HMAC", key, te.encode(username));
    const credential = btoa(String.fromCharCode(...new Uint8Array(mac)));
    return c.json({
      iceServers: [{ urls: c.env.TURN_URL.split(","), username, credential }],
    });
  }

  return c.json({ iceServers: stunOnly() });
});

function stunOnly() {
  return [{ urls: ["stun:stun.cloudflare.com:3478"] }];
}

/* -------------------------------- push key -------------------------------- */

app.get("/api/push/key", (c) => c.json({ key: c.env.VAPID_PUBLIC ?? null }));

/** Store the browser's push subscription in the user's Durable Object. */
app.post("/api/push/subscribe", async (c) => {
  const me = await requireUser(c);
  if (!me) return c.json({ error: "unauthorized" }, 401);
  const body = await c.req.json<PushSub>().catch(() => null);
  if (!body?.endpoint || !body.keys?.p256dh || !body.keys?.auth) {
    return c.json({ error: "bad_subscription" }, 400);
  }
  const stub = c.env.USER.get(c.env.USER.idFromName(me.uid));
  await stub.fetch("https://do.local/push-sub", { method: "POST", body: JSON.stringify(body) });
  return c.json({ ok: true });
});

app.post("/api/push/unsubscribe", async (c) => {
  const me = await requireUser(c);
  if (!me) return c.json({ error: "unauthorized" }, 401);
  const body = await c.req.json<{ endpoint?: string }>().catch(() => null);
  const stub = c.env.USER.get(c.env.USER.idFromName(me.uid));
  await stub.fetch("https://do.local/push-unsub", {
    method: "POST",
    body: JSON.stringify({ endpoint: body?.endpoint ?? "" }),
  });
  return c.json({ ok: true });
});

/* --------------------------------- assets --------------------------------- */

app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
