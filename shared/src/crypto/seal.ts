import { x25519 } from "@noble/curves/ed25519.js";
import { ab, b64u, ub64u } from "./keys.js";

/**
 * Message encryption (ECIES-style, one fresh ephemeral key per message):
 *   eph = random X25519, shared = DH(eph, recipientBoxPub)
 *   key = HKDF-SHA256(shared, salt = ephPub || recipientBoxPub, info = "voxid-seal-v1")
 *   ct  = AES-256-GCM(key, nonce, plaintext, aad)
 *   wire = ephPub(32) || nonce(12) || ct
 *
 * Known limitation (documented, v2 fix = double ratchet):
 * no forward secrecy against long-term key compromise.
 * Everything else is honest: the server only ever sees ciphertext.
 */

const te = new TextEncoder();
const INFO = te.encode("voxid-seal-v1");
const BUCKETS = [256, 1024, 4096];

async function deriveKey(shared: Uint8Array, salt: Uint8Array): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", ab(shared), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: ab(salt), info: ab(INFO) },
    base,
    256,
  );
  return crypto.subtle.importKey("raw", new Uint8Array(bits), { name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
}

/** Hide exact message length inside coarse buckets (traffic analysis is metadata, not content). */
function pad(plain: Uint8Array): Uint8Array {
  const need = plain.length + 2;
  const size = BUCKETS.find((b) => need <= b) ?? Math.ceil(need / 4096) * 4096;
  const out = new Uint8Array(size);
  out[0] = (plain.length >> 8) & 0xff;
  out[1] = plain.length & 0xff;
  out.set(plain, 2);
  return out;
}

function unpad(padded: Uint8Array): Uint8Array {
  const len = (padded[0]! << 8) | padded[1]!;
  if (len > padded.length - 2) throw new Error("Corrupt payload");
  return padded.subarray(2, 2 + len);
}

export async function seal(
  recipientBoxPub: string,
  plaintext: string,
  aad: string,
): Promise<string> {
  const ephPriv = x25519.utils.randomSecretKey();
  const ephPub = x25519.getPublicKey(ephPriv);
  const recipientPub = ub64u(recipientBoxPub);
  const shared = x25519.getSharedSecret(ephPriv, recipientPub);

  const salt = new Uint8Array(64);
  salt.set(ephPub, 0);
  salt.set(recipientPub, 32);

  const key = await deriveKey(shared, salt);
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: ab(nonce), additionalData: ab(te.encode(aad)) },
    key,
    ab(pad(te.encode(plaintext))),
  );

  const out = new Uint8Array(32 + 12 + ct.byteLength);
  out.set(ephPub, 0);
  out.set(nonce, 32);
  out.set(new Uint8Array(ct), 44);
  return b64u(out);
}

export async function open(
  myBoxPriv: string,
  myBoxPub: string,
  wire: string,
  aad: string,
): Promise<string> {
  const bytes = ub64u(wire);
  if (bytes.length < 44 + 16) throw new Error("Malformed ciphertext");
  const ephPub = bytes.subarray(0, 32);
  const nonce = bytes.subarray(32, 44);
  const ct = bytes.subarray(44);

  const myPub = ub64u(myBoxPub);
  const shared = x25519.getSharedSecret(ub64u(myBoxPriv), ephPub);

  const salt = new Uint8Array(64);
  salt.set(ephPub, 0);
  salt.set(myPub, 32);

  const key = await deriveKey(shared, salt);
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: ab(nonce), additionalData: ab(te.encode(aad)) },
    key,
    ab(ct),
  );
  return new TextDecoder().decode(unpad(new Uint8Array(pt)));
}

/** AAD binds ciphertext to both parties and time: prevents replay into another thread. */
export function msgAad(fromId: string, toId: string, ts: number): string {
  return `msg:v1:${fromId}|${toId}|${ts}`;
}
