import { describe, expect, it } from "vitest";
import { normalizeId, randomId, RESERVED, validateId } from "../shared/src/index.js";

describe("randomId", () => {
  it("is 8 chars with a dash and no ambiguous glyphs", () => {
    for (let i = 0; i < 200; i++) {
      const id = randomId();
      expect(id).toMatch(/^[a-hj-km-np-z][a-hj-km-np-z2-9]{3}-[a-hj-km-np-z2-9]{4}$/);
      expect(id).not.toMatch(/[01ilo]/);
      expect(validateId(id).ok).toBe(true);
    }
  });

  it("does not collide in 50k draws", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50_000; i++) seen.add(randomId());
    expect(seen.size).toBe(50_000);
  });
});

describe("validateId", () => {
  it("accepts normal custom IDs", () => {
    for (const id of ["alice", "bob-2", "team_x", "a1b2c3"]) {
      const r = validateId(id);
      expect(r.ok, id).toBe(true);
    }
  });

  it("normalizes @ and case", () => {
    expect(normalizeId("  @Alice ")).toBe("alice");
    const r = validateId("@Alice");
    expect(r.ok && r.id).toBe("alice");
  });

  it("rejects too short / too long", () => {
    expect(validateId("ab").ok).toBe(false);
    expect(validateId("a".repeat(21)).ok).toBe(false);
  });

  it("rejects bad charsets and digit-first IDs", () => {
    expect(validateId("9lives").ok).toBe(false);
    expect(validateId("has space").ok).toBe(false);
    expect(validateId("dot.dot").ok).toBe(false);
    expect(validateId("emoji🙂").ok).toBe(false);
  });

  it("rejects reserved words", () => {
    expect(RESERVED.has("admin")).toBe(true);
    expect(validateId("admin").ok).toBe(false);
    expect(validateId("support").ok).toBe(false);
    expect(validateId("voxid").ok).toBe(false);
  });

  it("rejects ambiguous endings", () => {
    expect(validateId("hello0").ok).toBe(false);
    expect(validateId("hello1").ok).toBe(false);
    expect(validateId("helloi").ok).toBe(false);
    expect(validateId("helloo").ok).toBe(false);
  });

  it("always explains why", () => {
    const r = validateId("admin");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message.length).toBeGreaterThan(5);
  });
});
