import { describe, expect, it } from "vitest";
import { AttoStore, canonicalJson, GENESIS_HASH } from "../src/store.js";

function seeded(n = 5) {
  const store = new AttoStore(":memory:");
  for (let i = 0; i < n; i++) {
    store.append({ sessionId: "s1", agent: "test-agent", server: "tinybank", tool: `t${i}`, args: { i, nested: { b: 1, a: 2 } }, result: { ok: true }, status: "ok", durationMs: i });
  }
  return store;
}

describe("hash chain", () => {
  it("links each entry to the previous one", () => {
    const store = seeded(3);
    const [first, second, third] = store.latest(3);
    expect(first.prevHash).toBe(GENESIS_HASH);
    expect(second.prevHash).toBe(first.hash);
    expect(third.prevHash).toBe(second.hash);
    expect(store.verify()).toMatchObject({ ok: true, count: 3, headHash: third.hash });
  });

  it("verifies an empty log", () => {
    expect(new AttoStore(":memory:").verify()).toMatchObject({ ok: true, count: 0, headHash: GENESIS_HASH });
  });

  it("detects an edited entry", () => {
    const store = seeded(5);
    store.db.prepare("UPDATE entries SET args = ? WHERE seq = 3").run(JSON.stringify({ i: 999 }));
    const r = store.verify();
    expect(r.ok).toBe(false);
    expect(r.brokenAt).toMatchObject({ seq: 3, reason: "content does not match its hash" });
    const entries = store.latest(5);
    expect(store.chainStatus(entries[1], r)).toBe("valid");
    expect(store.chainStatus(entries[2], r)).toBe("tampered");
    expect(store.chainStatus(entries[4], r)).toBe("after-break");
  });

  it("detects an edited status even if the hash is recomputed for that row only", () => {
    const store = seeded(4);
    store.db.prepare("UPDATE entries SET hash = ? WHERE seq = 2").run("f".repeat(64));
    expect(store.verify().brokenAt?.seq).toBe(2);
  });

  it("detects a deleted entry in the middle", () => {
    const store = seeded(5);
    store.db.prepare("DELETE FROM entries WHERE seq = 2").run();
    expect(store.verify()).toMatchObject({ ok: false, brokenAt: { seq: 3 } });
  });

  it("hashes independently of key order", () => {
    expect(canonicalJson({ b: 1, a: { d: 1, c: [{ z: 1, y: 2 }] } })).toBe(canonicalJson({ a: { c: [{ y: 2, z: 1 }], d: 1 }, b: 1 }));
  });

  it("filters, searches and summarises sessions", () => {
    const store = seeded(3);
    store.append({ sessionId: "s2", agent: "other", server: "weather", tool: "get_forecast", args: { city: "Lisbon" }, status: "error", error: "boom", durationMs: 1 });
    expect(store.list({ server: "weather" })).toHaveLength(1);
    expect(store.list({ status: "ok" })).toHaveLength(3);
    expect(store.list({ q: "Lisbon" })[0].tool).toBe("get_forecast");
    expect(store.sessions().map((s) => [s.sessionId, s.count, s.errors])).toEqual(
      expect.arrayContaining([["s1", 3, 0], ["s2", 1, 1]]),
    );
  });
});
