import { parseC2S, type S2C } from "@voxid/shared";
import type { Env } from "../env.js";
import { sendPush, type PushSub } from "../push.js";

/**
 * UserDO = one Durable Object per user (keyed by internal uid).
 *
 * Responsibilities: presence, inbox mailbox, call ringing, TTL cleanup.
 * It NEVER sees plaintext: messages arrive already encrypted by the client.
 *
 * Uses WebSocket Hibernation + SQLite so an idle user costs ~nothing.
 */

type Internal =
  | { k: "msg"; fromId: string; fromUid: string; msgId: string; ct: string; ts: number }
  | {
      k: "call.offer";
      fromId: string;
      fromUid: string;
      callId: string;
      sdp: string;
      fpSig: string;
      ts: number;
      restart?: boolean;
    }
  | { k: "call.answer"; fromId: string; fromUid: string; callId: string; sdp: string }
  | { k: "call.decline"; fromId: string; fromUid: string; callId: string; reason: string }
  | { k: "call.hangup"; fromId: string; fromUid: string; callId: string }
  | { k: "msg.ack"; fromId: string; fromUid: string; msgId: string }
  | { k: "msg.read"; fromId: string; fromUid: string; msgId: string };

const CALL_TTL = 45_000;
const PUSH_CALL_TTL = 60_000;
const INBOX_TTL = 30 * 24 * 60 * 60 * 1000;

type Attach = { uid: string; id: string };

export class UserDO {
  private sql: SqlStorage;
  private env: Env;
  private ctx: DurableObjectState;

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(`CREATE TABLE IF NOT EXISTS inbox (
        msg_id TEXT PRIMARY KEY,
        from_uid TEXT NOT NULL,
        from_id TEXT NOT NULL,
        ct TEXT NOT NULL,
        ts INTEGER NOT NULL,
        exp INTEGER NOT NULL
      )`);
      this.sql.exec(`CREATE TABLE IF NOT EXISTS calls (
        call_id TEXT PRIMARY KEY,
        from_uid TEXT NOT NULL,
        from_id TEXT NOT NULL,
        sdp TEXT NOT NULL,
        fp_sig TEXT NOT NULL,
        ts INTEGER NOT NULL,
        exp INTEGER NOT NULL
      )`);
      this.sql.exec(`CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)`);
      this.sql.exec(`CREATE TABLE IF NOT EXISTS push_subs (
        endpoint TEXT PRIMARY KEY,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        created_at INTEGER NOT NULL
      )`);
    });
  }

  /* ------------------------------- sql helpers ------------------------------ */

  private all<T>(q: string, ...b: (string | number)[]): T[] {
    return this.sql.exec(q, ...b).toArray() as unknown as T[];
  }

  private first<T>(q: string, ...b: (string | number)[]): T | null {
    return this.all<T>(q, ...b)[0] ?? null;
  }

  private getMeta(k: string): string | null {
    return this.first<{ v: string }>("SELECT v FROM meta WHERE k = ?", k)?.v ?? null;
  }

  private setMeta(k: string, v: string | null) {
    if (v === null) this.sql.exec("DELETE FROM meta WHERE k = ?", k);
    else this.sql.exec("INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v = excluded.v", k, v);
  }

  private get busy(): string | null {
    return this.getMeta("busy");
  }

  /* --------------------------------- routing -------------------------------- */

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const uid = request.headers.get("x-voxid-uid") ?? "";
    const id = request.headers.get("x-voxid-id") ?? "";

    if (url.pathname === "/ws") {
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return new Response("expected websocket", { status: 426 });
      }
      if (!uid) return new Response("missing identity", { status: 401 });

      const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
      server.serializeAttachment({ uid, id } satisfies Attach);
      this.ctx.acceptWebSocket(server);

      this.send(server, { t: "ready", id });
      this.flushPending(server);
      this.armAlarm();
      return new Response(null, { status: 101, webSocket: client });
    }

    if (url.pathname === "/push" && request.method === "POST") {
      const body = (await request.json()) as Internal;
      await this.handleInternal(body);
      return new Response("ok");
    }

    if (url.pathname === "/push-sub" && request.method === "POST") {
      const body = (await request.json()) as PushSub;
      if (!body?.endpoint || !body.keys?.p256dh || !body.keys?.auth) {
        return new Response("bad subscription", { status: 400 });
      }
      this.sql.exec(
        "INSERT OR REPLACE INTO push_subs(endpoint, p256dh, auth, created_at) VALUES(?,?,?,?)",
        body.endpoint,
        body.keys.p256dh,
        body.keys.auth,
        Date.now(),
      );
      return new Response("ok");
    }

    if (url.pathname === "/push-unsub" && request.method === "POST") {
      const body = (await request.json().catch(() => null)) as { endpoint?: string } | null;
      if (body?.endpoint) this.sql.exec("DELETE FROM push_subs WHERE endpoint = ?", body.endpoint);
      return new Response("ok");
    }

    if (url.pathname === "/notify" && request.method === "POST") {
      const body = (await request.json()) as S2C;
      this.broadcast(body);
      return new Response("ok");
    }

    return new Response("not found", { status: 404 });
  }

  /* ----------------------------- hibernated events --------------------------- */

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    const attach = ws.deserializeAttachment() as Attach | null;
    if (!attach) return;

    let data: unknown;
    try {
      data = JSON.parse(typeof raw === "string" ? raw : new TextDecoder().decode(raw));
    } catch {
      return;
    }
    const msg = parseC2S(data);
    if (!msg) {
      this.send(ws, { t: "error", code: "bad_message", message: "Unparseable message" });
      return;
    }

    if (msg.t === "ping") {
      this.send(ws, { t: "pong" });
      return;
    }

    const counterpart = "to" in msg ? msg.to : msg.from;
    const targetUid = await this.resolveUid(counterpart);
    if (!targetUid) {
      this.send(ws, { t: "error", code: "no_such_user", message: `@${counterpart} exist nahi karta` });
      return;
    }
    if (await this.isBlocked(attach.uid, targetUid)) {
      this.fail(ws, msg.t, "blocked");
      return;
    }

    const from = { fromId: attach.id, fromUid: attach.uid };
    let out: Internal;

    switch (msg.t) {
      case "msg.send":
        out = { k: "msg", ...from, msgId: msg.msgId, ct: msg.ct, ts: msg.ts };
        await this.dispatch(targetUid, attach.uid, out);
        this.send(ws, { t: "msg.delivered", msgId: msg.msgId, to: msg.to });
        return;
      case "call.offer":
        out = {
          k: "call.offer",
          ...from,
          callId: msg.callId,
          sdp: msg.sdp,
          fpSig: msg.fpSig,
          ts: Date.now(),
          restart: msg.restart,
        };
        break;
      case "call.answer":
        this.sql.exec("DELETE FROM calls WHERE call_id = ?", msg.callId);
        this.setMeta("busy", msg.callId);
        out = { k: "call.answer", ...from, callId: msg.callId, sdp: msg.sdp };
        break;
      case "call.decline":
        this.sql.exec("DELETE FROM calls WHERE call_id = ?", msg.callId);
        out = { k: "call.decline", ...from, callId: msg.callId, reason: msg.reason };
        break;
      case "call.hangup":
        this.sql.exec("DELETE FROM calls WHERE call_id = ?", msg.callId);
        if (this.busy === msg.callId) this.setMeta("busy", null);
        out = { k: "call.hangup", ...from, callId: msg.callId };
        break;
      case "msg.ack":
        out = { k: "msg.ack", ...from, msgId: msg.msgId };
        break;
      case "msg.read":
        out = { k: "msg.read", ...from, msgId: msg.msgId };
        break;
    }

    await this.dispatch(targetUid, attach.uid, out);
  }

  async webSocketClose(ws: WebSocket) {
    try {
      ws.close(1000, "bye");
    } catch {
      /* already closed */
    }
  }

  async webSocketError(_ws: WebSocket, _err: unknown) {
    /* keep the DO alive; client will reconnect */
  }

  /* ------------------------------ incoming work ----------------------------- */

  private async handleInternal(m: Internal) {
    switch (m.k) {
      case "msg": {
        this.sql.exec(
          "INSERT OR IGNORE INTO inbox(msg_id, from_uid, from_id, ct, ts, exp) VALUES(?,?,?,?,?,?)",
          m.msgId,
          m.fromUid,
          m.fromId,
          m.ct,
          m.ts,
          m.ts + INBOX_TTL,
        );
        if (this.sockets.length > 0) {
          this.broadcast({ t: "msg.recv", msgId: m.msgId, from: m.fromId, ct: m.ct, ts: m.ts });
        } else {
          void this.pushAll({ type: "msg", from: m.fromId });
        }
        break;
      }

      case "call.offer": {
        if (this.busy || this.first("SELECT call_id FROM calls LIMIT 1")) {
          await this.notify(m.fromUid, { t: "call.busy", callId: m.callId, from: m.fromId });
          return;
        }
        if (this.sockets.length === 0) {
          // Wake the callee with a push; keep ringing instead of failing fast so a
          // cold-start (or a phone that was asleep) still gets the call.
          const reachable = await this.pushAll({
            type: "call",
            from: m.fromId,
            callId: m.callId,
          });
          if (!reachable) {
            await this.notify(m.fromUid, {
              t: "call.declined",
              callId: m.callId,
              from: m.fromId,
              reason: "offline",
            });
            return;
          }
          this.sql.exec(
            "INSERT OR REPLACE INTO calls(call_id, from_uid, from_id, sdp, fp_sig, ts, exp) VALUES(?,?,?,?,?,?,?)",
            m.callId,
            m.fromUid,
            m.fromId,
            m.sdp,
            m.fpSig,
            m.ts,
            Date.now() + PUSH_CALL_TTL,
          );
          this.armAlarm();
          return;
        }
        this.sql.exec(
          "INSERT OR REPLACE INTO calls(call_id, from_uid, from_id, sdp, fp_sig, ts, exp) VALUES(?,?,?,?,?,?,?)",
          m.callId,
          m.fromUid,
          m.fromId,
          m.sdp,
          m.fpSig,
          m.ts,
          m.ts + CALL_TTL,
        );
        this.broadcast({
          t: "call.incoming",
          callId: m.callId,
          from: m.fromId,
          sdp: m.sdp,
          fpSig: m.fpSig,
          ts: m.ts,
          restart: m.restart,
        });
        this.armAlarm();
        break;
      }

      // Forwarded events: the target DO owns the socket, so it broadcasts locally.
      case "call.answer": {
        this.setMeta("busy", m.callId);
        this.broadcast({ t: "call.accepted", callId: m.callId, from: m.fromId, sdp: m.sdp });
        break;
      }

      case "call.decline": {
        this.broadcast({
          t: "call.declined",
          callId: m.callId,
          from: m.fromId,
          reason: m.reason,
        });
        break;
      }

      case "call.hangup": {
        if (this.busy === m.callId) this.setMeta("busy", null);
        this.broadcast({ t: "call.ended", callId: m.callId, from: m.fromId });
        break;
      }

      case "msg.ack": {
        this.sql.exec("DELETE FROM inbox WHERE msg_id = ?", m.msgId);
        break;
      }

      case "msg.read": {
        this.broadcast({ t: "msg.read", msgId: m.msgId, by: m.fromId });
        break;
      }
    }
  }

  /* --------------------------------- alarms -------------------------------- */

  async alarm() {
    const now = Date.now();

    for (const c of this.all<{ call_id: string; from_uid: string; from_id: string }>(
      "SELECT call_id, from_uid, from_id FROM calls WHERE exp < ?",
      now,
    )) {
      this.sql.exec("DELETE FROM calls WHERE call_id = ?", c.call_id);
      await this.notify(c.from_uid, {
        t: "call.declined",
        callId: c.call_id,
        from: c.from_id,
        reason: "timeout",
      });
    }

    this.sql.exec("DELETE FROM inbox WHERE exp < ?", now);
    this.armAlarm();
  }

  private armAlarm() {
    const next = this.first<{ n: number | null }>(
      "SELECT MIN(exp) AS n FROM (SELECT exp FROM calls UNION ALL SELECT exp FROM inbox)",
    )?.n;
    if (next) this.ctx.storage.setAlarm(next);
  }

  /* -------------------------------- plumbing -------------------------------- */

  private get sockets(): WebSocket[] {
    return this.ctx.getWebSockets();
  }

  private send(ws: WebSocket, msg: S2C) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      /* socket died mid-send */
    }
  }

  private broadcast(msg: S2C) {
    const data = JSON.stringify(msg);
    for (const ws of this.sockets) {
      try {
        ws.send(data);
      } catch {
        /* ignore */
      }
    }
  }

  private flushPending(ws: WebSocket) {
    for (const m of this.all<{ msg_id: string; from_id: string; ct: string; ts: number }>(
      "SELECT msg_id, from_id, ct, ts FROM inbox ORDER BY ts ASC",
    )) {
      this.send(ws, { t: "msg.recv", msgId: m.msg_id, from: m.from_id, ct: m.ct, ts: m.ts });
    }
    for (const c of this.all<{
      call_id: string;
      from_id: string;
      sdp: string;
      fp_sig: string;
      ts: number;
    }>("SELECT call_id, from_id, sdp, fp_sig, ts FROM calls ORDER BY ts ASC")) {
      this.send(ws, {
        t: "call.incoming",
        callId: c.call_id,
        from: c.from_id,
        sdp: c.sdp,
        fpSig: c.fp_sig,
        ts: c.ts,
      });
    }
  }

  /**
   * Wake the device when nothing is connected. Returns true if at least one
   * subscription existed (i.e. the user can be reached out-of-band).
   */
  private async pushAll(payload: { type: "call" | "msg"; from: string; callId?: string }): Promise<boolean> {
    if (!this.env.VAPID_PUBLIC || !this.env.VAPID_PRIVATE) return false;

    const subs = this.all<{ endpoint: string; p256dh: string; auth: string }>(
      "SELECT endpoint, p256dh, auth FROM push_subs ORDER BY created_at DESC LIMIT 5",
    );
    if (subs.length === 0) return false;

    const data = JSON.stringify(payload);
    const dead: string[] = [];

    await Promise.all(
      subs.map(async (s) => {
        const status = await sendPush(
          this.env,
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          data,
        );
        if (status === 404 || status === 410) dead.push(s.endpoint);
        if (status === 0 || status >= 400) console.log("push failed", payload.type, status);
        else console.log("push ok", payload.type, status);
      }),
    );

    for (const endpoint of dead) {
      this.sql.exec("DELETE FROM push_subs WHERE endpoint = ?", endpoint);
    }
    return subs.length > dead.length;
  }

  private async resolveUid(id: string): Promise<string | null> {
    const row = await this.env.DB.prepare("SELECT uid FROM users WHERE id = ? AND status = 'active'")
      .bind(id)
      .first<{ uid: string }>();
    return row?.uid ?? null;
  }

  private async isBlocked(ownerUid: string, targetUid: string): Promise<boolean> {
    const row = await this.env.DB.prepare(
      "SELECT 1 AS x FROM blocks WHERE owner_uid = ? AND blocked_uid = ?",
    )
      .bind(ownerUid, targetUid)
      .first<{ x: number }>();
    return !!row;
  }

  private async forward(uid: string, m: Internal) {
    const stub = this.env.USER.get(this.env.USER.idFromName(uid));
    await stub.fetch("https://do.local/push", {
      method: "POST",
      body: JSON.stringify(m),
    });
  }

  /** Self-messaging must not round-trip through another DO (deadlock risk). */
  private async dispatch(targetUid: string, ownUid: string, m: Internal) {
    if (targetUid === ownUid) await this.handleInternal(m);
    else await this.forward(targetUid, m);
  }

  private async notify(uid: string, msg: S2C) {
    const stub = this.env.USER.get(this.env.USER.idFromName(uid));
    await stub.fetch("https://do.local/notify", {
      method: "POST",
      body: JSON.stringify(msg),
    });
  }

  private fail(ws: WebSocket, ref: string, code: string) {
    this.send(ws, { t: "error", code, message: `${ref}: ${code}` });
  }
}
