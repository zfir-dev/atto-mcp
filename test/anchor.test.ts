import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { attachAnchor, checkAnchor, readAnchor, writeAnchor } from "../src/anchor.js";
import { parseConfig } from "../src/config.js";
import { AttoStore } from "../src/store.js";

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "atto-anchor-"));
  dirs.push(d);
  return d;
};
const add = (store: AttoStore, n: number) => {
  for (let i = 0; i < n; i++) store.append({ sessionId: "s", server: "tinybank", tool: `t${i}`, args: {}, status: "ok", durationMs: 1 });
};

describe("anchor", () => {
  it("is kept up to date on every append and verifies", () => {
    const file = join(tmp(), "a.json");
    const store = new AttoStore(":memory:");
    attachAnchor(store, { filePath: file });
    add(store, 3);
    expect(readAnchor(file)).toMatchObject({ seq: 3, headHash: store.head()!.hash });
    expect(checkAnchor(store, readAnchor(file)).status).toBe("ok");
  });

  it("detects deleted newest entries, which the chain alone cannot", () => {
    const file = join(tmp(), "a.json");
    const store = new AttoStore(":memory:");
    attachAnchor(store, { filePath: file });
    add(store, 5);
    store.db.prepare("DELETE FROM entries WHERE seq >= 4").run();
    expect(store.verify().ok).toBe(true);
    const c = checkAnchor(store, readAnchor(file));
    expect(c.status).toBe("truncated");
    expect(c.message).toContain("2 newest entries were removed");
  });

  it("detects a rebuilt log and reports a missing anchor", () => {
    const file = join(tmp(), "a.json");
    const store = new AttoStore(":memory:");
    attachAnchor(store, { filePath: file });
    add(store, 2);
    const other = new AttoStore(":memory:");
    add(other, 3);
    expect(checkAnchor(other, readAnchor(file)).status).toBe("mismatch");
    expect(checkAnchor(other, undefined).status).toBe("missing");
  });

  it("never moves the anchor backwards", () => {
    const file = join(tmp(), "a.json");
    expect(writeAnchor(file, { seq: 5, headHash: "b", count: 5, updatedAt: "" })).toBe(true);
    expect(writeAnchor(file, { seq: 4, headHash: "a", count: 4, updatedAt: "" })).toBe(false);
    expect(readAnchor(file)?.seq).toBe(5);
  });

  it("posts the head to a webhook with configured headers, throttled", async () => {
    const got: Array<{ body: { seq: number }; auth?: string }> = [];
    const srv = createServer((req, res) => {
      let b = "";
      req.on("data", (c) => (b += c));
      req.on("end", () => {
        got.push({ body: JSON.parse(b), auth: req.headers.authorization });
        res.end("ok");
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const port = (srv.address() as { port: number }).port;
    process.env.ATTO_TEST_WITNESS = "witness-secret";
    const store = new AttoStore(":memory:");
    const a = attachAnchor(store, {
      webhook: { url: `http://127.0.0.1:${port}/anchor`, headers: { Authorization: "Bearer ${ATTO_TEST_WITNESS}" }, minIntervalMs: 60_000 },
    });
    add(store, 4);
    await a.flush();
    a.stop();
    srv.close();
    expect(got.map((g) => g.body.seq)).toEqual([1, 4]);
    expect(got[0].auth).toBe("Bearer witness-secret");
  });

  it("defaults the anchor file next to the database", () => {
    const cfg = parseConfig({ db: "./x.db", upstreams: {} }, "/tmp/proj/atto.config.json");
    expect(cfg.anchorPath).toBe("/tmp/proj/x.db.anchor.json");
    expect(parseConfig({ db: "./x.db", anchor: { file: false }, upstreams: {} }, "/tmp/p/a.json").anchorPath).toBeUndefined();
  });
});
