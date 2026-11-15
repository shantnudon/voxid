import {
  authMessage,
  callFingerprintMessage,
  createIdentity,
  exportIdentity,
  importIdentity,
  msgAad,
  open,
  randomId,
  rebind,
  safetyCode,
  seal,
  signBytes,
  unwrapRecovery,
  validateId,
  verifyB64,
  wrapRecovery,
  type Config,
  type Identity,
  type IdentityExport,
  type RecoveryBlob,
  type SafetyCode,
  type S2C,
} from "@voxid/shared";
import { api, ApiError, getToken, setToken } from "./api";
import {
  idb,
  loadContacts,
  loadMessages,
  type StoredContact,
  type StoredMsg,
} from "./idb";
import { Peer, fingerprintOf, startRing } from "./rtc";
import {
  acquireWake,
  clearCall,
  closeCallNote,
  notifyIncoming,
  publishCall,
  releaseWake,
  setCallAudioSession,
} from "./effects";
import {
  disablePush as disablePushLib,
  enablePush as enablePushLib,
  getPushStatus,
  syncPush,
  type PushStatus,
} from "./push";

const te = new TextEncoder();

export type CallState =
  | { phase: "idle" }
  | { phase: "outgoing"; callId: string; peer: string }
  | { phase: "incoming"; callId: string; peer: string; sdp: string; fpSig: string }
  | { phase: "connecting"; callId: string; peer: string; role: "caller" | "callee" }
  | { phase: "active"; callId: string; peer: string; since: number }
  | { phase: "ended"; callId: string; peer: string; reason: string };

export type AppState = {
  phase: "boot" | "onboard" | "ready" | "fatal";
  identity: Identity | null;
  config: Config | null;
  contacts: Record<string, StoredContact>;
  msgs: Record<string, StoredMsg[]>;
  unread: Record<string, number>;
  selected: string | null;
  call: CallState;
  remoteStream: MediaStream | null;
  muted: boolean;
  safety: SafetyCode | null;
  wsStatus: "off" | "connecting" | "on";
  pushStatus: PushStatus;
  error: string | null;
  busy: boolean;
};

const initial: AppState = {
  phase: "boot",
  identity: null,
  config: null,
  contacts: {},
  msgs: {},
  unread: {},
  selected: null,
  call: { phase: "idle" },
  remoteStream: null,
  muted: false,
  safety: null,
  wsStatus: "off",
  pushStatus: "off",
  error: null,
  busy: false,
};

class Store {
  private state: AppState = initial;
  private listeners = new Set<() => void>();

  private identity: Identity | null = null;
  private ws: WebSocket | null = null;
  private peer: Peer | null = null;
  private ringStop: (() => void) | null = null;
  private heartbeat: number | null = null;
  private retry = 0;
  private retryTimer: number | null = null;
  private callTimer: number | null = null;
  private hiddenPing: number | null = null;

  constructor() {
    // Background survival: browsers freeze pages, throttle timers and kill sockets.
    document.addEventListener("visibilitychange", () => this.onVisibility());
    window.addEventListener("online", () => this.reconnectSoon(0));
    window.addEventListener("pageshow", () => this.reconnectSoon(0));
  }

  private onVisibility() {
    const hidden = document.visibilityState === "hidden";
    document.body.classList.toggle("app-hidden", hidden);
    if (hidden) {
      if (this.state.call.phase !== "idle") this.startHiddenPing();
      return;
    }
    this.stopHiddenPing();
    if (this.state.phase === "ready" && this.state.wsStatus !== "on") this.reconnectSoon(0);
  }

  /**
   * While hidden the socket may be reaped (mobile), and timers get throttled anyway.
   * Pinging only during a call keeps quota low and the ring/answer path warm.
   */
  private startHiddenPing() {
    if (this.hiddenPing) return;
    this.hiddenPing = window.setInterval(() => {
      if (this.ws?.readyState !== WebSocket.OPEN) this.reconnectSoon(0);
      else this.send({ t: "ping" });
    }, 20_000);
  }

  private stopHiddenPing() {
    if (!this.hiddenPing) return;
    clearInterval(this.hiddenPing);
    this.hiddenPing = null;
  }

  private reconnectSoon(delay: number) {
    if (this.state.phase !== "ready") return;
    if (this.state.wsStatus === "on") return;
    this.stopHeartbeat();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      this.openSocket();
    }, delay);
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getSnapshot = () => this.state;

  private set(patch: Partial<AppState>) {
    this.state = { ...this.state, ...patch };
    for (const fn of this.listeners) fn();
  }

  private fail(msg: string) {
    this.set({ error: msg, busy: false });
  }

  clearError() {
    this.set({ error: null });
  }

  /* ------------------------------- lifecycle ------------------------------- */

  async boot() {
    try {
      const config = await api.config();
      this.set({ config });

      const rows = await idb.all<IdentityExport>("identity");
      const saved = rows[0];
      if (!saved) {
        this.set({ phase: "onboard" });
        return;
      }

      this.identity = await importIdentity(saved);
      await this.authenticate();
      await this.hydrateLocal();
      this.set({ phase: "ready", identity: this.identity });
      this.connect();
      void this.refreshPush();
    } catch (e) {
      this.set({ phase: "fatal", error: (e as Error).message });
    }
  }

  private async hydrateLocal() {
    const [contacts, msgs] = await Promise.all([loadContacts(), loadMessages()]);
    this.set({ contacts, msgs });
  }

  async createAccount(customId?: string): Promise<void> {
    this.set({ busy: true, error: null });
    try {
      let id = "";
      let identity: Identity | null = null;

      for (let attempt = 0; attempt < 5; attempt++) {
        const candidate = customId ?? randomId();
        const check = validateId(candidate);
        if (!check.ok) throw new Error(check.message);

        identity = await createIdentity(check.id);
        try {
          await api.signup({
            id: check.id,
            signPub: identity.signPub,
            boxPub: identity.boxPub,
            bindSig: identity.bindSig,
          });
          id = check.id;
          break;
        } catch (e) {
          if (e instanceof ApiError && e.code === "id_taken" && !customId) continue;
          throw e;
        }
      }
      if (!identity || !id) throw new Error("ID generate nahi ho paya, dobara try karo");

      this.identity = identity;
      await idb.put("identity", await exportIdentity(identity));
      await this.authenticate();
      await this.hydrateLocal();
      this.set({ phase: "ready", identity, busy: false });
      this.connect();
      void this.refreshPush();
    } catch (e) {
      this.fail((e as Error).message);
    }
  }

  async importAccount(blob: RecoveryBlob, passphrase: string): Promise<void> {
    this.set({ busy: true, error: null });
    try {
      const identity = await unwrapRecovery(blob, passphrase);
      this.identity = identity;

      // Account might be gone (server reset) — re-register the same keys.
      try {
        await this.authenticate();
      } catch {
        await api.signup({
          id: identity.id,
          signPub: identity.signPub,
          boxPub: identity.boxPub,
          bindSig: await rebind(identity, identity.id),
        });
        await this.authenticate();
      }

      await idb.put("identity", await exportIdentity(identity));
      await this.hydrateLocal();
      this.set({ phase: "ready", identity, busy: false });
      this.connect();
      void this.refreshPush();
    } catch (e) {
      const err = e as Error;
      this.fail(
        err.name === "OperationError"
          ? "Passphrase galat hai ya recovery file corrupt hai"
          : err.message,
      );
    }
  }

  async exportRecovery(passphrase: string): Promise<RecoveryBlob> {
    if (!this.identity) throw new Error("No identity");
    return wrapRecovery(this.identity, passphrase);
  }

  async logout(): Promise<void> {
    this.closeSocket();
    await idb.clear("identity");
    await idb.clear("contacts");
    await idb.clear("messages");
    this.identity = null;
    this.set({ ...initial, phase: "onboard", config: this.state.config });
  }

  private async authenticate() {
    const identity = this.identity;
    if (!identity) throw new Error("No identity");

    const ch = await api.challenge(identity.id);
    const sig = await signBytes(identity.signPriv, te.encode(authMessage(ch.nonce)));
    const res = await api.verify(identity.id, ch, sig);
    setToken(res.token);
    if (res.id !== identity.id) {
      // server renamed us? keep local in sync
      identity.id = res.id;
    }
  }

  /* --------------------------------- socket -------------------------------- */

  private connect() {
    this.closeSocket();
    if (!this.identity) return;
    this.openSocket();
  }

  private openSocket() {
    if (!this.identity) return;
    this.set({ wsStatus: "connecting" });

    // Re-auth each (re)connect: tokens stay short-lived and never sit in storage.
    void (async () => {
      try {
        await this.authenticate();
        const proto = location.protocol === "https:" ? "wss" : "ws";
        const ws = new WebSocket(`${proto}://${location.host}/api/ws?token=${encodeURIComponent(getToken())}`);
        this.ws = ws;

        ws.onopen = () => {
          this.retry = 0;
          this.set({ wsStatus: "on" });
          this.startHeartbeat();
        };
        ws.onmessage = (ev) => void this.onWire(ev.data);
        ws.onclose = () => {
          this.set({ wsStatus: "off" });
          this.stopHeartbeat();
          this.scheduleReconnect();
        };
        ws.onerror = () => {
          /* onclose handles it */
        };
      } catch (e) {
        this.set({ wsStatus: "off" });
        this.fail(`Signaling connect fail: ${(e as Error).message}`);
        this.scheduleReconnect();
      }
    })();
  }

  private closeSocket() {
    this.stopHeartbeat();
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      ws.onmessage = null;
      try {
        ws.close(1000, "bye");
      } catch {
        /* ignore */
      }
    }
  }

  private scheduleReconnect() {
    if (this.retryTimer) return;
    const delay = Math.min(500 * 2 ** this.retry, 15_000) + Math.random() * 300;
    this.retry++;
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      this.openSocket();
    }, delay);
  }

  private startHeartbeat() {
    const ms = this.state.config?.wsHeartbeatMs ?? 0;
    if (!ms) return; // Workers path: hibernation handles keepalive
    this.stopHeartbeat();
    this.heartbeat = window.setInterval(() => this.send({ t: "ping" }), ms);
  }

  private stopHeartbeat() {
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
  }

  private send(msg: unknown): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.ws.send(JSON.stringify(msg));
    return true;
  }

  /* -------------------------------- messaging ------------------------------- */

  async ensureContact(id: string): Promise<StoredContact> {
    const cached = this.state.contacts[id];
    if (cached) return cached;

    const res = await api.lookup(id);
    const contact: StoredContact = {
      id: res.id,
      signPub: res.signPub,
      boxPub: res.boxPub,
      verified: false,
      addedAt: Date.now(),
    };
    await idb.put("contacts", contact);
    this.set({ contacts: { ...this.state.contacts, [res.id]: contact } });
    if (res.id !== id) {
      // store the SAME canonical record under the old id so AAD never uses an alias
      await idb.put("contacts", contact, id);
      this.set({ contacts: { ...this.state.contacts, [id]: contact } });
    }
    return contact;
  }

  async sendText(toId: string, text: string) {
    const identity = this.identity;
    if (!identity) return;
    if (!text.trim()) return;

    const to = toId.trim().toLowerCase();
    let contact: StoredContact;
    try {
      contact = await this.ensureContact(to);
    } catch {
      this.fail(`@${to} exist nahi karta`);
      return;
    }

    const ts = Date.now();
    const msgId = crypto.randomUUID();
    const ct = await seal(contact.boxPub, text, msgAad(identity.id, contact.id, ts));

    const local: StoredMsg = {
      id: msgId,
      peer: contact.id,
      dir: "out",
      text,
      ts,
      status: this.send({ t: "msg.send", msgId, to: contact.id, ct, ts }) ? "sending" : "failed",
    };
    await this.putMsg(local);
    this.set({ selected: contact.id });
    if (this.state.safety === null) void this.refreshSafety(contact.id);
  }

  private async onMessage(p: { msgId: string; from: string; ct: string; ts: number }) {
    const identity = this.identity;
    if (!identity) return;

    let text = "";
    try {
      text = await open(identity.boxPriv, identity.boxPub, p.ct, msgAad(p.from, identity.id, p.ts));
    } catch {
      text = "⚠️ Decrypt fail (message corrupt ya galat key)";
    }

    const existing = (this.state.msgs[p.from] ?? []).find((m) => m.id === p.msgId);
    if (existing) {
      this.send({ t: "msg.ack", msgId: p.msgId, from: p.from });
      return;
    }

    const msg: StoredMsg = { id: p.msgId, peer: p.from, dir: "in", text, ts: p.ts, status: "delivered" };
    await this.putMsg(msg);
    this.send({ t: "msg.ack", msgId: p.msgId, from: p.from });

    if (this.state.selected !== p.from) {
      this.set({ unread: { ...this.state.unread, [p.from]: (this.state.unread[p.from] ?? 0) + 1 } });
    }
  }

  private async putMsg(msg: StoredMsg) {
    await idb.put("messages", msg);
    const list = { ...this.state.msgs };
    const arr = [...(list[msg.peer] ?? [])];
    const i = arr.findIndex((m) => m.id === msg.id);
    if (i >= 0) arr[i] = msg;
    else arr.push(msg);
    arr.sort((a, b) => a.ts - b.ts);
    list[msg.peer] = arr;
    this.set({ msgs: list });
  }

  /* ---------------------------------- calls --------------------------------- */

  async startCall(toId: string) {
    const identity = this.identity;
    if (!identity) return;
    if (this.state.call.phase !== "idle") return;

    const to = toId.trim().toLowerCase();
    let contact: StoredContact;
    try {
      contact = await this.ensureContact(to);
    } catch {
      this.fail(`@${to} exist nahi karta`);
      return;
    }

    const callId = crypto.randomUUID();
    this.set({ call: { phase: "outgoing", callId, peer: contact.id }, muted: false });

    try {
      const { iceServers } = await api.turn();
      const peer = new Peer(iceServers, (s) => this.set({ remoteStream: s }), (st) => this.onPcState(st));
      this.peer = peer;
      await peer.addMic();

      const sdp = await peer.createOffer();
      const fp = fingerprintOf(sdp);
      const sig = await signBytes(identity.signPriv, te.encode(callFingerprintMessage(callId, fp)));

      const ok = this.send({ t: "call.offer", callId, to: contact.id, sdp, fpSig: sig });
      if (!ok) throw new Error("Signaling offline hai");

      this.onCallLive(contact.id);
      void this.refreshSafety(contact.id);
      this.startCallTimeout(callId);
    } catch (e) {
      this.endCall(`Call start fail: ${(e as Error).message}`);
    }
  }

  private async onIncomingCall(p: { callId: string; from: string; sdp: string; fpSig: string }) {
    if (this.state.call.phase !== "idle") {
      this.send({ t: "call.decline", callId: p.callId, to: p.from, reason: "busy" });
      return;
    }
    this.set({
      call: { phase: "incoming", callId: p.callId, peer: p.from, sdp: p.sdp, fpSig: p.fpSig },
      muted: false,
    });
    this.ringStop?.();
    this.ringStop = startRing();
    notifyIncoming(p.from);
  }

  async acceptCall() {
    const identity = this.identity;
    const call = this.state.call;
    if (!identity || call.phase !== "incoming") return;

    this.ringStop?.();
    this.ringStop = null;
    this.clearCallTimeout();
    this.set({ call: { phase: "connecting", callId: call.callId, peer: call.peer, role: "callee" } });

    try {
      const contact = await this.ensureContact(call.peer);
      const fp = fingerprintOf(call.sdp);
      const okSig = await verifyB64(
        contact.signPub,
        te.encode(callFingerprintMessage(call.callId, fp)),
        call.fpSig,
      );
      if (!okSig) throw new Error("Fingerprint signature galat hai — call reject");

      const { iceServers } = await api.turn();
      const peer = new Peer(iceServers, (s) => this.set({ remoteStream: s }), (st) => this.onPcState(st));
      this.peer = peer;
      await peer.addMic();

      const answer = await peer.accept(call.sdp);
      this.send({ t: "call.answer", callId: call.callId, to: call.peer, sdp: answer });
      this.onCallLive(call.peer);
      void this.refreshSafety(call.peer);
    } catch (e) {
      this.send({ t: "call.decline", callId: call.callId, to: call.peer, reason: "error" });
      this.endCall((e as Error).message);
    }
  }

  declineCall() {
    const call = this.state.call;
    if (call.phase !== "incoming") return;
    this.send({ t: "call.decline", callId: call.callId, to: call.peer, reason: "declined" });
    this.endCall("declined");
  }

  hangup() {
    const call = this.state.call;
    if (call.phase === "idle" || call.phase === "ended") return;
    const peerId = "peer" in call ? call.peer : "";
    if (peerId) this.send({ t: "call.hangup", callId: call.callId, to: peerId });
    this.endCall("hangup");
  }

  toggleMute() {
    const next = !this.state.muted;
    this.peer?.setMuted(next);
    this.set({ muted: next });
  }

  private onCallLive(peer: string) {
    void acquireWake();
    setCallAudioSession(true);
    publishCall(peer, { hangup: () => this.hangup(), toggleMute: () => this.toggleMute() });
    if (document.visibilityState === "hidden") this.startHiddenPing();
  }

  private onPcState(st: RTCPeerConnectionState) {
    if (st === "connected") {
      const call = this.state.call;
      if (call.phase === "connecting" || call.phase === "outgoing") {
        this.clearCallTimeout();
        this.set({ call: { phase: "active", callId: call.callId, peer: call.peer, since: Date.now() } });
      }
    }
    if (st === "failed") this.endCall("connection failed");
    if (st === "disconnected") {
      // Mobile browsers report "disconnected" when the app goes to the background.
      // Never hang up because of that — wait, and only give up while actually visible.
      window.setTimeout(() => {
        if (this.peer?.pc.connectionState !== "disconnected") return;
        if (document.visibilityState === "hidden") return;
        this.endCall("network lost");
      }, 20_000);
    }
  }

  private startCallTimeout(callId: string) {
    this.clearCallTimeout();
    this.callTimer = window.setTimeout(() => {
      const call = this.state.call;
      if (call.phase === "outgoing" && call.callId === callId) this.endCall("no answer");
    }, 50_000);
  }

  private clearCallTimeout() {
    if (this.callTimer) {
      clearTimeout(this.callTimer);
      this.callTimer = null;
    }
  }

  private endCall(reason: string) {
    const call = this.state.call;
    this.ringStop?.();
    this.ringStop = null;
    releaseWake();
    setCallAudioSession(false);
    clearCall();
    closeCallNote();
    if (document.visibilityState === "hidden") this.stopHiddenPing();
    this.clearCallTimeout();
    this.peer?.close();
    this.peer = null;
    this.set({ remoteStream: null, muted: false });
    if (call.phase === "idle" || call.phase === "ended") return;
    this.set({ call: { phase: "ended", callId: call.callId, peer: call.peer, reason } });
    window.setTimeout(() => {
      if (this.state.call.phase === "ended") this.set({ call: { phase: "idle" } });
    }, 2200);
  }

  /* ------------------------------- safety code ------------------------------ */

  async refreshPush() {
    const cfg = this.state.config;
    this.set({ pushStatus: await getPushStatus() });
    if (!cfg?.features.push || !cfg.pushKey) return;
    this.set({ pushStatus: await syncPush(cfg.pushKey) });
  }

  async enablePush(): Promise<void> {
    const cfg = this.state.config;
    if (!cfg?.pushKey) return;
    this.set({ pushStatus: await enablePushLib(cfg.pushKey) });
  }

  async disablePush(): Promise<void> {
    this.set({ pushStatus: await disablePushLib() });
  }

  async refreshSafety(peerId: string) {
    if (!this.identity) return;
    try {
      const contact = await this.ensureContact(peerId);
      const code = await safetyCode(
        this.identity.signPub,
        contact.signPub,
        this.identity.boxPub,
        contact.boxPub,
      );
      this.set({ safety: code });
    } catch {
      /* peer unknown */
    }
  }

  async markVerified(peerId: string) {
    const contact = this.state.contacts[peerId];
    if (!contact) return;
    const next = { ...contact, verified: true };
    await idb.put("contacts", next);
    this.set({ contacts: { ...this.state.contacts, [peerId]: next } });
  }

  /* ---------------------------------- misc --------------------------------- */

  select(id: string | null) {
    this.set({ selected: id });
    if (id) {
      const unread = { ...this.state.unread };
      delete unread[id];
      this.set({ unread });
      void this.refreshSafety(id);
    }
  }

  async claimId(newId: string) {
    const identity = this.identity;
    if (!identity) return { ok: false as const, message: "No identity" };
    const check = validateId(newId);
    if (!check.ok) return { ok: false as const, message: check.message };
    try {
      const sig = await rebind(identity, check.id);
      const res = await api.claimId(check.id, sig);
      identity.id = res.id;
      identity.bindSig = sig;
      await idb.put("identity", await exportIdentity(identity));
      this.set({ identity });
      this.closeSocket();
      this.openSocket();
      return { ok: true as const, id: res.id };
    } catch (e) {
      return { ok: false as const, message: (e as Error).message };
    }
  }

  /* --------------------------------- wire ---------------------------------- */

  private async onWire(raw: string) {
    let data: S2C;
    try {
      data = JSON.parse(raw) as S2C;
    } catch {
      return;
    }

    switch (data.t) {
      case "ready":
        break;
      case "msg.recv":
        await this.onMessage(data);
        break;
      case "msg.delivered": {
        for (const list of Object.values(this.state.msgs)) {
          const m = list.find((x) => x.id === data.msgId);
          if (m) {
            await this.putMsg({ ...m, status: "delivered" });
            break;
          }
        }
        break;
      }
      case "call.incoming":
        await this.onIncomingCall(data);
        break;
      case "call.accepted": {
        const call = this.state.call;
        if (call.phase === "outgoing" && call.callId === data.callId && this.peer) {
          try {
            await this.peer.setAnswer(data.sdp);
            this.set({ call: { phase: "connecting", callId: call.callId, peer: call.peer, role: "caller" } });
          } catch (e) {
            this.endCall((e as Error).message);
          }
        }
        break;
      }
      case "call.declined":
        if (this.state.call.phase === "outgoing") this.endCall(data.reason);
        break;
      case "call.busy":
        if (this.state.call.phase === "outgoing") this.endCall("busy");
        break;
      case "call.ended": {
        this.endCall("peer ne kaat diya");
        break;
      }
      case "error":
        if (data.code !== "bad_message") this.fail(data.message);
        break;
      case "pong":
      case "msg.read":
        break;
    }
  }
}

export const store = new Store();
