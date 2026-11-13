import {
  authMessage,
  createIdentity,
  signBytes,
  type Identity,
} from "../shared/src/index.js";

const BASE = process.env.VOXID_BASE ?? "http://127.0.0.1:8787";
const WS = BASE.replace(/^http/, "ws");
const te = new TextEncoder();

let pass = 0;
let fail = 0;
function ok(name: string, cond: boolean, extra = "") {
  if (cond) {
    pass++;
    console.log(`  ✅ ${name}`);
  } else {
    fail++;
    console.log(`  ❌ ${name} ${extra}`);
  }
}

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
    body: JSON.stringify({
      id,
      signPub: identity.signPub,
      boxPub: identity.boxPub,
      bindSig: identity.bindSig,
    }),
  });
  if (signup.status !== 200) throw new Error(`signup ${id}: ${JSON.stringify(signup.data)}`);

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
  if (v.status !== 200) throw new Error(`verify ${id}: ${JSON.stringify(v.data)}`);
  return { identity, token: v.data.token };
}

type Box = { ws: WebSocket; inbox: any[]; waiters: ((m: any) => void)[] };

function openWs(token: string): Promise<Box> {
  return new Promise((resolve, reject) => {
    const box: Box = { ws: null as any, inbox: [], waiters: [] };
    const ws = new WebSocket(`${WS}/api/ws?token=${encodeURIComponent(token)}`);
    box.ws = ws;
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data));
      box.inbox.push(msg);
      for (const w of [...box.waiters]) w(msg);
    };
    ws.onopen = () => resolve(box);
    ws.onerror = (e) => reject(new Error("ws error " + String(e)));
  });
}

function waitFor(box: Box, type: string, ms = 4000): Promise<any> {
  const found = box.inbox.find((m) => m.t === type);
  if (found) return Promise.resolve(found);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout waiting for ${type}; got ${box.inbox.map((m) => m.t).join(",")}`)), ms);
    const w = (m: any) => {
      if (m.t !== type) return;
      clearTimeout(timer);
      box.waiters = box.waiters.filter((x) => x !== w);
      resolve(m);
    };
    box.waiters.push(w);
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rid = () => Math.random().toString(36).replace(/[^a-z]/g, "").slice(0, 6) + "q";

console.log("\n== HTTP ==");
{
  const h = await call("/api/health");
  ok("health", h.status === 200 && h.data.ok === true);

  const cfg = await call("/api/config");
  ok("config has wsPath + heartbeat", cfg.status === 200 && cfg.data.wsPath === "/api/ws", JSON.stringify(cfg.data));
  ok("heartbeat = 0 on workers target", cfg.data.wsHeartbeatMs === 0);

  const a = `sm${rid()}`;
  const b = `sm${rid()}`;
  const ua = await makeUser(a);
  const ub = await makeUser(b);
  ok("signup + auth (2 users)", !!ua.token && !!ub.token);

  const dup = await call("/api/signup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: a, signPub: ua.identity.signPub, boxPub: ua.identity.boxPub, bindSig: ua.identity.bindSig }),
  });
  ok("duplicate ID → 409", dup.status === 409);

  const look = await call(`/api/lookup/${encodeURIComponent(b)}`);
  ok("lookup returns peer keys", look.status === 200 && look.data.boxPub === ub.identity.boxPub);

  const nope = await call("/api/lookup/does-not-exist-zzz");
  ok("unknown ID → 404", nope.status === 404);

  ok("unauth /api/me → 401", (await call("/api/me")).status === 401);
  const me = await call("/api/me", { headers: { authorization: `Bearer ${ua.token}` } });
  ok("auth /api/me", me.status === 200 && me.data.id === a);

  const turn = await call("/api/turn", { headers: { authorization: `Bearer ${ua.token}` } });
  ok("turn creds (stun mode)", turn.status === 200 && Array.isArray(turn.data.iceServers));

  console.log("\n== WebSocket / DO ==");
  const boxA = await openWs(ua.token);
  const boxB = await openWs(ub.token);
  ok("A gets ready", (await waitFor(boxA, "ready")).id === a);
  ok("B gets ready", (await waitFor(boxB, "ready")).id === b);

  const msgId = crypto.randomUUID();
  boxA.ws.send(JSON.stringify({ t: "msg.send", msgId, to: b, ct: "ZmFrZS1jaXBoZXJ0ZXh0", ts: Date.now() }));
  const recv = await waitFor(boxB, "msg.recv");
  ok("message delivered to B", recv.msgId === msgId && recv.from === a);
  const delivered = await waitFor(boxA, "msg.delivered");
  ok("sender gets delivered ack", delivered.msgId === msgId);

  boxB.ws.send(JSON.stringify({ t: "msg.ack", msgId, from: a }));
  await sleep(200);

  console.log("\n== Call flow ==");
  const callId = crypto.randomUUID();
  boxA.ws.send(JSON.stringify({ t: "call.offer", callId, to: b, sdp: "v=0\r\na=fingerprint:sha-256 AA:BB\r\n", fpSig: "sig" }));
  const incoming = await waitFor(boxB, "call.incoming");
  ok("B rings", incoming.callId === callId && incoming.from === a);

  boxB.ws.send(JSON.stringify({ t: "call.answer", callId, to: a, sdp: "v=0\r\nanswer\r\n" }));
  const accepted = await waitFor(boxA, "call.accepted");
  ok("A gets answer", accepted.callId === callId);

  // busy semantics: A starts a second call while B is already in a call
  boxA.ws.send(JSON.stringify({ t: "call.hangup", callId, to: b }));
  const ended = await waitFor(boxB, "call.ended");
  ok("hangup propagates", ended.callId === callId);

  console.log("\n== Unknown peer ==");
  boxA.ws.send(JSON.stringify({ t: "msg.send", msgId: crypto.randomUUID(), to: "nobody-here-zzz", ct: "x", ts: Date.now() }));
  const err = await waitFor(boxA, "error");
  ok("unknown recipient → error frame", err.code === "no_such_user");

  boxA.ws.close();
  boxB.ws.close();

  console.log("\n== Offline queue ==");
  const c = `sm${rid()}`;
  const uc = await makeUser(c);
  const boxA2 = await openWs(ua.token);
  await waitFor(boxA2, "ready");
  const offlineId = crypto.randomUUID();
  boxA2.ws.send(JSON.stringify({ t: "msg.send", msgId: offlineId, to: c, ct: "cXVldWVk", ts: Date.now() }));
  await sleep(300);
  boxA2.ws.close();

  const boxC = await openWs(uc.token);
  const flushed = await waitFor(boxC, "msg.recv");
  ok("offline message flushed on connect", flushed.msgId === offlineId);
  boxC.ws.close();
}

console.log(`\n${fail === 0 ? "ALL PASS" : "FAILURES"}: ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
