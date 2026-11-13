import { describe, expect, it } from "vitest";
import {
  bindingMessage,
  createIdentity,
  exportIdentity,
  importIdentity,
  msgAad,
  open,
  rebind,
  safetyCode,
  seal,
  signBytes,
  unwrapRecovery,
  verifyB64,
  wrapRecovery,
} from "../shared/src/index.js";

const te = new TextEncoder();

describe("identity", () => {
  it("binds id + box key with a verifiable self-signature", async () => {
    const id = "alice";
    const identity = await createIdentity(id);
    const msg = te.encode(bindingMessage(id, identity.boxPub));

    expect(await verifyB64(identity.signPub, msg, identity.bindSig)).toBe(true);
    expect(await verifyB64(identity.signPub, te.encode(bindingMessage("mallory", identity.boxPub)), identity.bindSig)).toBe(false);
  });

  it("rejects a tampered signature", async () => {
    const identity = await createIdentity("bob");
    const msg = te.encode("hello");
    const sig = await signBytes(identity.signPriv, msg);
    const tampered = sig.slice(0, -4) + "AAAA";
    expect(await verifyB64(identity.signPub, msg, tampered)).toBe(false);
  });

  it("rebinds after an ID rename and keeps working", async () => {
    const identity = await createIdentity("carol");
    const sig = await rebind(identity, "carol-new");
    expect(await verifyB64(identity.signPub, te.encode(bindingMessage("carol-new", identity.boxPub)), sig)).toBe(true);
  });

  it("survives export → import round trip", async () => {
    const identity = await createIdentity("dave");
    const restored = await importIdentity(await exportIdentity(identity));
    const sig = await signBytes(restored.signPriv, te.encode("x"));
    expect(await verifyB64(identity.signPub, te.encode("x"), sig)).toBe(true);
    expect(restored.boxPub).toBe(identity.boxPub);
  });
});

describe("message seal/open", () => {
  it("round-trips and hides plaintext", async () => {
    const alice = await createIdentity("alice");
    const bob = await createIdentity("bob");
    const aad = msgAad("alice", "bob", 1_700_000_000_000);

    const wire = await seal(bob.boxPub, "namaste bob 🌱", aad);
    expect(wire).not.toContain("namaste");
    expect(await open(bob.boxPriv, bob.boxPub, wire, aad)).toBe("namaste bob 🌱");
  });

  it("rejects a different AAD (replay into another thread)", async () => {
    const alice = await createIdentity("alice");
    const bob = await createIdentity("bob");
    const wire = await seal(bob.boxPub, "secret", msgAad("alice", "bob", 1));
    await expect(open(bob.boxPriv, bob.boxPub, wire, msgAad("alice", "bob", 2))).rejects.toThrow();
  });

  it("rejects tampered ciphertext", async () => {
    const alice = await createIdentity("alice");
    const bob = await createIdentity("bob");
    const aad = msgAad("alice", "bob", 5);
    const wire = await seal(bob.boxPub, "hello", aad);

    const bytes = Buffer.from(wire.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    bytes[bytes.length - 1] ^= 0xff;
    const broken = bytes.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

    await expect(open(bob.boxPriv, bob.boxPub, broken, aad)).rejects.toThrow();
  });

  it("cannot be opened by a third party", async () => {
    const bob = await createIdentity("bob");
    const eve = await createIdentity("eve");
    const aad = msgAad("alice", "bob", 9);
    const wire = await seal(bob.boxPub, "for bob only", aad);
    await expect(open(eve.boxPriv, eve.boxPub, wire, aad)).rejects.toThrow();
  });

  it("pads short messages into a coarse size bucket", async () => {
    const bob = await createIdentity("bob");
    const aad = msgAad("a", "b", 1);
    const a = await seal(bob.boxPub, "hi", aad);
    const b = await seal(bob.boxPub, "hi there, this is a bit longer", aad);
    const len = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64").length;
    expect(len(a)).toBe(len(b)); // both inside the 256-byte bucket
  });
});

describe("recovery file", () => {
  it("round-trips with the right passphrase", async () => {
    const identity = await createIdentity("erin");
    const blob = await wrapRecovery(identity, "correct horse battery staple");
    expect(blob.ct).not.toContain(identity.boxPriv);

    const restored = await unwrapRecovery(blob, "correct horse battery staple");
    expect(restored.id).toBe("erin");
    expect(restored.boxPub).toBe(identity.boxPub);
  });

  it("fails with a wrong passphrase", async () => {
    const identity = await createIdentity("frank");
    const blob = await wrapRecovery(identity, "right-passphrase");
    await expect(unwrapRecovery(blob, "wrong-passphrase")).rejects.toThrow();
  });
});

describe("safety code", () => {
  it("is symmetric and stable", async () => {
    const a = await createIdentity("a");
    const b = await createIdentity("b");
    const ab = await safetyCode(a.signPub, b.signPub, a.boxPub, b.boxPub);
    const ba = await safetyCode(b.signPub, a.signPub, b.boxPub, a.boxPub);
    expect(ab).toEqual(ba);
    expect(ab.emoji).toHaveLength(4);
    expect(ab.digits).toMatch(/^\d{5}$/);
  });

  it("changes when a key changes", async () => {
    const a = await createIdentity("a");
    const b = await createIdentity("b");
    const c = await createIdentity("c");
    const ab = await safetyCode(a.signPub, b.signPub, a.boxPub, b.boxPub);
    const ac = await safetyCode(a.signPub, c.signPub, a.boxPub, c.boxPub);
    expect(ab.digits).not.toBe(ac.digits);
  });
});
