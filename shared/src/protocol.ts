import { z } from "zod";

/**
 * Wire protocol v1. One source of truth for client and server.
 * Everything is JSON over a single WebSocket; media never touches the server.
 */

const id = z.string().min(1).max(24);
const callId = z.string().min(8).max(64);
const msgId = z.string().min(8).max(64);
const sdp = z.string().min(1).max(512 * 1024);
const ct = z.string().min(1).max(20_000);

export const C2S = z.discriminatedUnion("t", [
  z.object({ t: z.literal("call.offer"), callId, to: id, sdp, fpSig: z.string().max(200), restart: z.boolean().optional() }),
  z.object({ t: z.literal("call.answer"), callId, to: id, sdp }),
  z.object({ t: z.literal("call.decline"), callId, to: id, reason: z.enum(["declined", "busy", "timeout", "error"]) }),
  z.object({ t: z.literal("call.hangup"), callId, to: id }),
  z.object({ t: z.literal("msg.send"), msgId, to: id, ct, ts: z.number().int().positive() }),
  z.object({ t: z.literal("msg.ack"), msgId, from: id }),
  z.object({ t: z.literal("msg.read"), msgId, from: id }),
  z.object({ t: z.literal("ping") }),
]);

export const S2C = z.discriminatedUnion("t", [
  z.object({ t: z.literal("ready"), id }),
  z.object({ t: z.literal("call.incoming"), callId, from: id, sdp, fpSig: z.string(), ts: z.number(), restart: z.boolean().optional() }),
  z.object({ t: z.literal("call.accepted"), callId, from: id, sdp }),
  z.object({ t: z.literal("call.declined"), callId, from: id, reason: z.string() }),
  z.object({ t: z.literal("call.ended"), callId, from: id }),
  z.object({ t: z.literal("call.busy"), callId, from: id }),
  z.object({ t: z.literal("msg.recv"), msgId, from: id, ct, ts: z.number() }),
  z.object({ t: z.literal("msg.delivered"), msgId, to: id }),
  z.object({ t: z.literal("msg.read"), msgId, by: id }),
  z.object({ t: z.literal("pong") }),
  z.object({ t: z.literal("error"), code: z.string(), message: z.string() }),
]);

export type C2S = z.infer<typeof C2S>;
export type S2C = z.infer<typeof S2C>;

export function parseC2S(raw: unknown): C2S | null {
  const r = C2S.safeParse(raw);
  return r.success ? r.data : null;
}

export function parseS2C(raw: unknown): S2C | null {
  const r = S2C.safeParse(raw);
  return r.success ? r.data : null;
}

export type ApiError = { error: string; message?: string };
export type Config = {
  instance: string;
  wsPath: string;
  wsHeartbeatMs: number;
  turn: { mode: "cloudflare" | "coturn" | "stun"; endpoint: string };
  limits: { msgBytes: number; inboxDays: number; idChangeDays: number };
  features: { calls: boolean; text: boolean; push: boolean; turnstile: boolean };
  pushKey?: string | null;
};

export type LookupResult = { id: string; signPub: string; boxPub: string };
export type SignupBody = {
  id: string;
  signPub: string;
  boxPub: string;
  bindSig: string;
  turnstileToken?: string;
};
export type AuthChallenge = { nonce: string; exp: number };

/** Auth challenge string: client signs this with its ECDSA identity key. */
export function authMessage(nonce: string): string {
  return `auth:v1:${nonce}`;
}

/** What a caller signs to bind an SDP fingerprint to a call: defeats signaling MITM. */
export function callFingerprintMessage(callId: string, fingerprint: string): string {
  return `${callId}|${fingerprint}`;
}
