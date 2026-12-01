import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { fileGuardHook, FileGuard } from "../src/guard.js";
import { createProxyServer } from "../src/proxy.js";
import { makeRedactor } from "../src/redact.js";
import { AttoStore } from "../src/store.js";
import { planUndo, undoEntry } from "../src/undo.js";
import { connectAgent, connectFilesUpstream } from "./helpers.js";

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  while (cleanup.length) await cleanup.pop()!();
});

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "atto-guard-"));
  const root = join(dir, "workspace");
  const outside = join(dir, "outside");
  mkdirSync(root);
  mkdirSync(outside);
  const config = parseConfig({ db: ":memory:", undo: { fileGuard: { roots: ["./workspace"] } }, upstreams: {} }, join(dir, "atto.config.json"));
  const store = new AttoStore(":memory:");
  const up = await connectFilesUpstream();
  const proxy = createProxyServer({
    upstreams: [up.handle],
    store,
    redact: makeRedactor(),
    beforeTool: fileGuardHook(config.undo.fileGuard, config.baseDir, store),
  });
  const agent = await connectAgent(proxy.server, "lumen-agent");
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }), () => agent.close(), () => up.handle.close());
  const write = (path: string, content: string) => agent.callTool({ name: "write_file", arguments: { path, content } });
  return { dir, root, outside, config, store, write };
}

describe("file guard undo", () => {
  it("restores the previous content of an edited file", async () => {
    const { root, config, store, write } = await setup();
    const file = join(root, "notes.md");
    writeFileSync(file, "v1");
    await write(file, "v2 by the agent");
    const entry = store.list()[0];
    expect(planUndo(store, config, entry)).toMatchObject({ ok: true, plan: { type: "snapshot", action: "restore" } });
    const undo = await undoEntry({ store, config, entryId: entry.id, confirm: true });
    expect(undo).toMatchObject({ server: "atto", tool: "restore_file", undoOf: entry.id, status: "ok" });
    expect(readFileSync(file, "utf8")).toBe("v1");
  });

  it("deletes a file the call created", async () => {
    const { root, config, store, write } = await setup();
    const file = join(root, "new.txt");
    await write(file, "hello");
    const entry = store.list()[0];
    await undoEntry({ store, config, entryId: entry.id, confirm: true });
    expect(existsSync(file)).toBe(false);
  });

  it("refuses to overwrite later changes unless forced", async () => {
    const { root, config, store, write } = await setup();
    const file = join(root, "plan.md");
    writeFileSync(file, "original");
    await write(file, "agent edit");
    const entry = store.list()[0];
    writeFileSync(file, "human edit after");
    await expect(undoEntry({ store, config, entryId: entry.id, confirm: true })).rejects.toThrow(/changed after this call/);
    expect(readFileSync(file, "utf8")).toBe("human edit after");
    await undoEntry({ store, config, entryId: entry.id, confirm: true, force: true });
    expect(readFileSync(file, "utf8")).toBe("original");
  });

  it("does not snapshot paths outside the roots, including via symlinks and ..", async () => {
    const { root, outside, store, write } = await setup();
    symlinkSync(outside, join(root, "escape"));
    await write(join(outside, "a.txt"), "x");
    await write(join(root, "escape", "b.txt"), "x");
    await write(join(root, "..", "outside", "c.txt"), "x");
    for (const e of store.list()) expect(store.getSnapshot(e.id)).toBeUndefined();
  });

  it("resolves relative paths against the first root and rejects escapes", async () => {
    const { root, config } = await setup();
    const guard = new FileGuard(config.undo.fileGuard!, config.baseDir);
    expect(guard.resolveInside("docs/x.md")).toBe(join(guard.roots[0], "docs", "x.md"));
    expect(guard.resolveInside("../outside/x")).toBeUndefined();
    expect(guard.resolveInside("/etc/passwd")).toBeUndefined();
    expect(guard.roots[0].endsWith("workspace")).toBe(true);
    expect(root.endsWith("workspace")).toBe(true);
  });

  it("refuses to restore once the file guard is removed from the config", async () => {
    const { root, store, write } = await setup();
    await write(join(root, "x.txt"), "y");
    const entry = store.list()[0];
    const noGuard = parseConfig({ db: ":memory:", upstreams: {} });
    await expect(undoEntry({ store, config: noGuard, entryId: entry.id, confirm: true })).rejects.toThrow(/no longer configured/);
    expect(existsSync(join(root, "x.txt"))).toBe(true);
  });
});
