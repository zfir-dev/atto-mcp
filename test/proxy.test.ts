import { afterEach, describe, expect, it } from "vitest";
import { createProxyServer } from "../src/proxy.js";
import { makeRedactor, REDACTED } from "../src/redact.js";
import { replayEntry } from "../src/replay.js";
import { parseConfig } from "../src/config.js";
import { AttoStore } from "../src/store.js";
import { connectAgent, connectFakeUpstream } from "./helpers.js";

const text = (r: unknown) => ((r as { content: Array<{ text: string }> }).content[0]?.text ?? "");
const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!().catch(() => {});
});

async function setup(rules: Parameters<typeof createProxyServer>[0]["rules"] = [], extra: Partial<Parameters<typeof createProxyServer>[0]> = {}) {
  const store = new AttoStore(":memory:");
  const up = await connectFakeUpstream();
  const proxy = createProxyServer({ upstreams: [up.handle], store, redact: makeRedactor(), rules, approvalPollMs: 10, ...extra });
  const agent = await connectAgent(proxy.server, "lumen-agent");
  closers.push(() => agent.close(), () => up.handle.close());
  return { store, agent, calls: up.calls, proxy, upstream: up.handle };
}

describe("proxy", () => {
  it("exposes upstream tools transparently", async () => {
    const { agent } = await setup();
    const { tools } = await agent.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["delete_account", "flaky", "get_balance", "transfer"]);
    expect(tools.find((t) => t.name === "transfer")?.inputSchema.properties).toHaveProperty("amount");
  });

  it("records a successful call with session, agent, args, result and duration", async () => {
    const { agent, store, calls, proxy } = await setup();
    const res = await agent.callTool({ name: "get_balance", arguments: { account: "acc-7" } });
    expect(text(res)).toBe("balance for acc-7: 42");
    expect(calls).toHaveLength(1);
    const [entry] = store.list();
    expect(entry).toMatchObject({
      sessionId: proxy.sessionId,
      agent: "lumen-agent",
      server: "tinybank",
      tool: "get_balance",
      args: { account: "acc-7" },
      status: "ok",
      error: null,
    });
    expect(text(entry.result)).toBe("balance for acc-7: 42");
    expect(entry.durationMs).toBeGreaterThanOrEqual(0);
    expect(store.verify().ok).toBe(true);
  });

  it("redacts secrets in the log but forwards the real value upstream", async () => {
    const { agent, store, calls } = await setup();
    await agent.callTool({ name: "transfer", arguments: { to: "ravi", amount: 5, apiKey: "real-key" } });
    expect(calls[0].args).toMatchObject({ apiKey: "real-key" });
    expect(store.list()[0].args).toEqual({ to: "ravi", amount: 5, apiKey: REDACTED });
  });

  it("blocks calls matching a deny rule and logs them as blocked", async () => {
    const { agent, store, calls } = await setup([{ match: "*delete*", action: "deny" }]);
    const res = await agent.callTool({ name: "delete_account", arguments: { account: "acc-7" } });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("blocked");
    expect(calls).toHaveLength(0);
    expect(store.list()[0]).toMatchObject({ status: "blocked", tool: "delete_account" });
  });

  it("waits for approval and runs the call once approved", async () => {
    const { agent, store, calls } = await setup([{ match: "transfer", action: "require-approval" }]);
    const pending = agent.callTool({ name: "transfer", arguments: { to: "ravi", amount: 1 } });
    await expect.poll(() => store.pendingApprovals().length).toBe(1);
    expect(calls).toHaveLength(0);
    store.decideApproval(store.pendingApprovals()[0].id, "approved");
    expect(text(await pending)).toBe("sent 1 to ravi");
    expect(store.list()[0].status).toBe("ok");
  });

  it("logs rejected and timed-out approvals without calling upstream", async () => {
    const { agent, store, calls } = await setup([{ match: "transfer", action: "require-approval" }], { approvalTimeoutMs: 150 });
    const rejected = agent.callTool({ name: "transfer", arguments: { to: "a", amount: 1 } });
    await expect.poll(() => store.pendingApprovals().length).toBe(1);
    store.decideApproval(store.pendingApprovals()[0].id, "rejected");
    expect((await rejected).isError).toBe(true);
    const timedOut = await agent.callTool({ name: "transfer", arguments: { to: "b", amount: 2 } });
    expect(timedOut.isError).toBe(true);
    expect(calls).toHaveLength(0);
    expect(store.list().map((e) => e.status)).toEqual(["timeout", "rejected"]);
    expect(store.pendingApprovals()).toHaveLength(0);
  });

  it("records upstream tool errors", async () => {
    const { agent, store } = await setup();
    const res = await agent.callTool({ name: "flaky", arguments: {} });
    expect(res.isError).toBe(true);
    expect(store.list()[0].status).toBe("error");
  });

  it("rejects unknown tools", async () => {
    const { agent } = await setup();
    await expect(agent.callTool({ name: "nope", arguments: {} })).rejects.toThrow(/Unknown tool/);
  });

  it("prefixes tool names when proxying several upstreams", async () => {
    const store = new AttoStore(":memory:");
    const a = await connectFakeUpstream("bank-a");
    const b = await connectFakeUpstream("bank-b");
    const proxy = createProxyServer({ upstreams: [a.handle, b.handle], store, redact: makeRedactor() });
    const agent = await connectAgent(proxy.server);
    closers.push(() => agent.close(), () => a.handle.close(), () => b.handle.close());
    const names = (await agent.listTools()).tools.map((t) => t.name);
    expect(names).toContain("bank-a__get_balance");
    expect(names).toContain("bank-b__get_balance");
    await agent.callTool({ name: "bank-b__get_balance", arguments: { account: "x" } });
    expect(b.calls).toHaveLength(1);
    expect(a.calls).toHaveLength(0);
    expect(store.list()[0]).toMatchObject({ server: "bank-b", tool: "get_balance" });
  });
});

describe("replay", () => {
  const config = parseConfig({ db: ":memory:", rules: [{ match: "*delete*", action: "deny" }], upstreams: {} });

  it("needs confirmation, then re-runs the call and links the new entry", async () => {
    const { agent, store, calls, upstream } = await setup();
    await agent.callTool({ name: "get_balance", arguments: { account: "acc-1" } });
    const original = store.list()[0];
    const connect = async () => ({ client: upstream.client, close: async () => {} });
    await expect(replayEntry({ store, config, entryId: original.id, confirm: false, connect })).rejects.toThrow(/Confirm/);
    const replayed = await replayEntry({ store, config, entryId: original.id, confirm: true, connect });
    expect(calls).toHaveLength(2);
    expect(replayed).toMatchObject({ replayOf: original.id, status: "ok", tool: "get_balance", sessionId: "atto-replay" });
    expect(store.replaysOf(original.id)).toHaveLength(1);
    expect(store.verify().ok).toBe(true);
  });

  it("refuses entries with redacted arguments or denied tools", async () => {
    const { agent, store, upstream } = await setup();
    await agent.callTool({ name: "transfer", arguments: { to: "x", amount: 1, apiKey: "k" } });
    await agent.callTool({ name: "delete_account", arguments: { account: "x" } });
    const [del, transfer] = store.list();
    const connect = async () => ({ client: upstream.client, close: async () => {} });
    await expect(replayEntry({ store, config, entryId: transfer.id, confirm: true, connect })).rejects.toThrow(/redacted/);
    await expect(replayEntry({ store, config, entryId: del.id, confirm: true, connect })).rejects.toThrow(/deny rule/);
  });
});
