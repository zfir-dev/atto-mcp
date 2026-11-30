import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { createProxyServer } from "../src/proxy.js";
import { makeRedactor } from "../src/redact.js";
import { AttoStore } from "../src/store.js";
import { planUndo, undoEntry } from "../src/undo.js";
import { connectAgent, connectNotesUpstream } from "./helpers.js";

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!().catch(() => {});
});

const config = parseConfig({
  db: ":memory:",
  rules: [{ match: "*delete*", action: "deny" }],
  undo: {
    inverses: {
      create_note: { tool: "delete_note", args: { id: "{{result.structuredContent.id}}" } },
      "lumen-notes:rename_note": { tool: "rename_note", args: { id: "{{args.id}}", title: "old", token: "{{args.token}}" } },
    },
  },
  upstreams: {},
});

async function setup(cfg = config) {
  const store = new AttoStore(":memory:");
  const up = await connectNotesUpstream();
  const proxy = createProxyServer({ upstreams: [up.handle], store, redact: makeRedactor(cfg.redact), rules: cfg.rules });
  const agent = await connectAgent(proxy.server, "lumen-agent");
  closers.push(() => agent.close(), () => up.handle.close());
  const connect = async () => ({ client: up.handle.client, close: async () => {} });
  return { store, agent, up, connect };
}

describe("undo with inverse tools", () => {
  it("runs the configured inverse, links it, and refuses a second undo", async () => {
    const { store, agent, up, connect } = await setup();
    await agent.callTool({ name: "create_note", arguments: { title: "Standup" } });
    const original = store.list()[0];
    expect(up.notes.has("n1")).toBe(true);

    const plan = planUndo(store, config, original);
    expect(plan).toMatchObject({ ok: true, plan: { type: "inverse", source: "config", tool: "delete_note", args: { id: "n1" } } });
    await expect(undoEntry({ store, config, entryId: original.id, confirm: false, connect })).rejects.toThrow(/Confirm/);

    const undo = await undoEntry({ store, config, entryId: original.id, confirm: true, connect });
    expect(undo).toMatchObject({ undoOf: original.id, status: "ok", tool: "delete_note", sessionId: "atto-undo" });
    expect(up.notes.has("n1")).toBe(false); // deny rules are for agents; a confirmed human undo is allowed
    expect(store.undoneBy(original.id)?.id).toBe(undo.id);
    expect(planUndo(store, config, original)).toMatchObject({ ok: false, reason: "Already undone.", undoneBy: undo.id });
    await expect(undoEntry({ store, config, entryId: original.id, confirm: true, connect })).rejects.toThrow(/Already undone/);
    expect(planUndo(store, config, undo)).toMatchObject({ ok: false, reason: "This entry is itself an undo." });
    expect(store.verify().ok).toBe(true);
  });

  it("uses an upstream-provided hint when no inverse is configured", async () => {
    const { store, agent, up, connect } = await setup();
    await agent.callTool({ name: "share_note", arguments: { id: "n9", email: "devon@example.com" } });
    expect(up.shares.size).toBe(1);
    const original = store.list()[0];
    expect(planUndo(store, config, original)).toMatchObject({ ok: true, plan: { source: "upstream-hint", tool: "unshare_note" } });
    await undoEntry({ store, config, entryId: original.id, confirm: true, connect });
    expect(up.shares.size).toBe(0);
    const noHints = parseConfig({ db: ":memory:", undo: { trustUpstreamHints: false }, upstreams: {} });
    expect(planUndo(store, noHints, original)).toMatchObject({ ok: false });
  });

  it("refuses when the undo needs redacted values, when no inverse exists, and for blocked calls", async () => {
    const { store, agent } = await setup();
    await agent.callTool({ name: "rename_note", arguments: { id: "n1", title: "x", token: "secret-value" } });
    await agent.callTool({ name: "unshare_note", arguments: { id: "n1", email: "a@example.com" } });
    await agent.callTool({ name: "delete_note", arguments: { id: "n1" } });
    const [blocked, noInverse, redacted] = store.list();
    expect(planUndo(store, config, redacted)).toMatchObject({ ok: false, reason: expect.stringMatching(/redacted/) });
    expect(planUndo(store, config, noInverse)).toMatchObject({ ok: false, reason: expect.stringMatching(/No inverse defined/) });
    expect(planUndo(store, config, blocked)).toMatchObject({ ok: false, reason: expect.stringMatching(/blocked/) });
  });

  it("lets a failed undo be retried", async () => {
    const { store, agent, up, connect } = await setup();
    await agent.callTool({ name: "create_note", arguments: { title: "Temp" } });
    const original = store.list()[0];
    up.notes.clear(); // someone already removed it
    const failed = await undoEntry({ store, config, entryId: original.id, confirm: true, connect });
    expect(failed.status).toBe("error");
    expect(planUndo(store, config, original).ok).toBe(true);
  });
});

describe("undo and deny rules", () => {
  it("still undoes when a deny rule matches the opposite tool (rules are for the agent, not for you)", async () => {
    const { store, agent, up, connect } = await setup();
    // the agent itself is not allowed to delete
    const denied = await agent.callTool({ name: "delete_note", arguments: { id: "n1" } });
    expect(denied.isError).toBe(true);
    expect(store.list()[0].status).toBe("blocked");
    // but a human undo of create_note runs delete_note anyway
    await agent.callTool({ name: "create_note", arguments: { title: "Retro" } });
    const created = store.list()[0];
    const id = (created.result as { structuredContent: { id: string } }).structuredContent.id;
    expect(up.notes.has(id)).toBe(true);
    const undo = await undoEntry({ store, config, entryId: created.id, confirm: true, connect });
    expect(undo).toMatchObject({ tool: "delete_note", status: "ok", undoOf: created.id });
    expect(up.notes.has(id)).toBe(false);
  });
});
