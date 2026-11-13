import { x25519 } from "@noble/curves/ed25519.js";
import { bindingMessage } from "../ids.js";

/**
 * Identity = two keypairs.
 *  - sign: ECDSA P-256 (WebCrypto, universal) — auth + SDP fingerprints + binding
 *  - box:  X25519 (noble) — message encryption
 *
 * Private keys never leave this device, except inside an encrypted recovery file.
 */

const te = new TextEncoder();

export type Identity = {
  id: string;
  signPriv: CryptoKey; // ECDSA P-256, extractable only for recovery export
  signPub: string; // b64url raw (65 bytes)
  boxPriv: string; // b64url (32 bytes)
  boxPub: string; // b64url (32 bytes)
  bindSig: string; // b64url ECDSA signature over bindingMessage(id, boxPub)
};

export type IdentityExport = {
  v: 1;
  id: string;
  signPriv: string; // b64url pkcs8
  signPub: string;
  boxPriv: string;
  boxPub: string;
  bindSig: string;
};

export function b64u(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function ub64u(s: string): Uint8Array {
  const norm = s.replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm.length % 4 === 0 ? "" : "=".repeat(4 - (norm.length % 4));
  const bin = atob(norm + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** ArrayBuffer view that satisfies both DOM and workers-types signatures. */
export function ab(u: Uint8Array): ArrayBuffer {
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
}

export async function signBytes(priv: CryptoKey, data: Uint8Array): Promise<string> {
  const sig = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    priv,
    ab(data),
  );
  return b64u(new Uint8Array(sig));
}

export async function verifyB64(pubB64: string, data: Uint8Array, sigB64: string): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      ab(ub64u(pubB64)),
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      ab(ub64u(sigB64)),
      ab(data),
    );
  } catch {
    return false;
  }
}

export async function createIdentity(id: string): Promise<Identity> {
  const pair = (await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const signPub = b64u(new Uint8Array((await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer));

  const boxPrivBytes = x25519.utils.randomSecretKey();
  const boxPub = b64u(x25519.getPublicKey(boxPrivBytes));

  const sig = await signBytes(pair.privateKey, te.encode(bindingMessage(id, boxPub)));

  return {
    id,
    signPriv: pair.privateKey,
    signPub,
    boxPriv: b64u(boxPrivBytes),
    boxPub,
    bindSig: sig,
  };
}

/** Re-sign the binding after an ID change (same keys, new label). */
export async function rebind(identity: Identity, newId: string): Promise<string> {
  return signBytes(identity.signPriv, te.encode(bindingMessage(newId, identity.boxPub)));
}

export async function exportIdentity(identity: Identity): Promise<IdentityExport> {
  const pkcs8 = (await crypto.subtle.exportKey("pkcs8", identity.signPriv)) as ArrayBuffer;
  return {
    v: 1,
    id: identity.id,
    signPriv: b64u(new Uint8Array(pkcs8)),
    signPub: identity.signPub,
    boxPriv: identity.boxPriv,
    boxPub: identity.boxPub,
    bindSig: identity.bindSig,
  };
}

export async function importIdentity(ex: IdentityExport): Promise<Identity> {
  const signPriv = await crypto.subtle.importKey(
    "pkcs8",
    ab(ub64u(ex.signPriv)),
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign"],
  );
  return {
    id: ex.id,
    signPriv,
    signPub: ex.signPub,
    boxPriv: ex.boxPriv,
    boxPub: ex.boxPub,
    bindSig: ex.bindSig,
  };
}

/* ---------- encrypted recovery file ---------- */

export type RecoveryBlob = {
  v: 1;
  id: string;
  kdf: { name: "PBKDF2-SHA256"; iters: number; salt: string };
  nonce: string;
  ct: string;
};

const KDF_ITERS = 600_000;

type Usage = "encrypt" | "decrypt";

async function passphraseKey(pass: string, salt: Uint8Array, iters: number, usage: Usage[]) {
  const base = await crypto.subtle.importKey("raw", ab(te.encode(pass)), "PBKDF2", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: ab(salt), iterations: iters, hash: "SHA-256" },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    usage,
  );
}

export async function wrapRecovery(identity: Identity, passphrase: string): Promise<RecoveryBlob> {
  const ex = await exportIdentity(identity);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const key = await passphraseKey(passphrase, salt, KDF_ITERS, ["encrypt"]);
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: ab(nonce) },
    key,
    ab(te.encode(JSON.stringify(ex))),
  );
  return {
    v: 1,
    id: identity.id,
    kdf: { name: "PBKDF2-SHA256", iters: KDF_ITERS, salt: b64u(salt) },
    nonce: b64u(nonce),
    ct: b64u(new Uint8Array(ct)),
  };
}

export async function unwrapRecovery(blob: RecoveryBlob, passphrase: string): Promise<Identity> {
  if (blob?.v !== 1 || blob.kdf?.name !== "PBKDF2-SHA256") throw new Error("Unsupported recovery file");
  const salt = ub64u(blob.kdf.salt);
  const key = await passphraseKey(passphrase, salt, blob.kdf.iters, ["decrypt"]);
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: ab(ub64u(blob.nonce)) },
    key,
    ab(ub64u(blob.ct)),
  );
  const ex = JSON.parse(new TextDecoder().decode(pt)) as IdentityExport;
  return importIdentity(ex);
}
