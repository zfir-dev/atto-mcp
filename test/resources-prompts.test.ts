import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { createProxyServer } from "../src/proxy.js";
import { makeRedactor, REDACTED } from "../src/redact.js";
import { replayEntry } from "../src/replay.js";
import { parseConfig } from "../src/config.js";
import { AttoStore, hashEntry } from "../src/store.js";
import type { UpstreamHandle } from "../src/upstreams.js";
import { connectAgent, connectFakeUpstream } from "./helpers.js";

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!().catch(() => {});
});

/** A made-up "pinecrest-docs" upstream with resources and prompts. */
async function docsUpstream(name = "pinecrest-docs") {
  const reads: string[] = [];
  const server = new McpServer({ name, version: "0" });
  server.registerResource("handbook", "docs://handbook", { mimeType: "text/plain" }, async (uri) => {
    reads.push(uri.href);
    return { contents: [{ uri: uri.href, text: "Welcome to Pinecrest. Bearer abcdefghijklmnopqrstuv" }] };
  });
  server.registerResource("secret-plan", "docs://secret-plan", {}, async (uri) => {
    reads.push(uri.href);
    return { contents: [{ uri: uri.href, text: "top secret" }] };
  });
  server.registerResource(
    "page",
    new ResourceTemplate("docs://pages/{slug}", { list: undefined }),
    {},
    async (uri, { slug }) => {
      reads.push(uri.href);
      return { contents: [{ uri: uri.href, text: `page ${slug}` }] };
    },
  );
  server.registerPrompt("onboard", { argsSchema: { teammate: z.string(), password: z.string().optional() } }, ({ teammate }) => ({
    messages: [{ role: "user", content: { type: "text", text: `Onboard ${teammate}` } }],
  }));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "atto-test", version: "0" });
  await client.connect(b);
  const handle: UpstreamHandle = { name, client, close: () => client.close() };
  closers.push(() => client.close());
  return { handle, reads };
}

async function setup(rules: Parameters<typeof createProxyServer>[0]["rules"] = [], extra: Partial<Parameters<typeof createProxyServer>[0]> = {}) {
  const store = new AttoStore(":memory:");
  const docs = await docsUpstream();
  const proxy = createProxyServer({ upstreams: [docs.handle], store, redact: makeRedactor(), rules, ...extra });
  const agent = await connectAgent(proxy.server, "lumen-agent");
  closers.push(() => agent.close());
  return { store, agent, docs };
}

describe("resources and prompts", () => {
  it("lists and reads resources through the proxy and logs them with kind=resource", async () => {
    const { agent, store, docs } = await setup();
    const { resources } = await agent.listResources();
    expect(resources.map((r) => r.uri).sort()).toEqual(["docs://handbook", "docs://secret-plan"]);
    const res = await agent.readResource({ uri: "docs://handbook" });
    expect((res.contents[0] as { text: string }).text).toContain("Bearer abcdefghijklmnopqrstuv"); // agent gets the real content
    expect(docs.reads).toEqual(["docs://handbook"]);
    const [read, list] = store.list();
    expect(list).toMatchObject({ kind: "resource", tool: "resources/list", status: "ok" });
    expect(read).toMatchObject({ kind: "resource", tool: "docs://handbook", args: { uri: "docs://handbook" }, status: "ok" });
    expect(JSON.stringify(read.result)).toContain(REDACTED); // the log does not
    expect(store.verify().ok).toBe(true);
  });

  it("reads template resources that were not listed", async () => {
    const { agent, store } = await setup();
    const res = await agent.readResource({ uri: "docs://pages/pricing" });
    expect((res.contents[0] as { text: string }).text).toBe("page pricing");
    expect(store.list({ kind: "resource" })[0].tool).toBe("docs://pages/pricing");
  });

  it("applies resource rules by URI and keeps tool rules away from resources", async () => {
    const { agent, store, docs } = await setup([
      { match: "docs://secret-*", action: "deny", kind: "resource" },
      { match: "*", action: "deny" }, // tool-only by default
    ]);
    await expect(agent.readResource({ uri: "docs://secret-plan" })).rejects.toThrow(/blocked/);
    await agent.readResource({ uri: "docs://handbook" });
    expect(docs.reads).toEqual(["docs://handbook"]);
    expect(store.list({ status: "blocked" })[0]).toMatchObject({ kind: "resource", tool: "docs://secret-plan" });
  });

  it("lists and gets prompts, redacting prompt arguments", async () => {
    const { agent, store } = await setup();
    expect((await agent.listPrompts()).prompts.map((p) => p.name)).toEqual(["onboard"]);
    const got = await agent.getPrompt({ name: "onboard", arguments: { teammate: "maya", password: "hunter2" } });
    expect(JSON.stringify(got.messages)).toContain("Onboard maya");
    const [get] = store.list({ kind: "prompt" });
    expect(get).toMatchObject({ kind: "prompt", tool: "onboard", args: { teammate: "maya", password: REDACTED }, status: "ok" });
  });

  it("can skip list calls and bound large results", async () => {
    const { agent, store } = await setup([], { logLists: false, maxStoredResultBytes: 50 });
    await agent.listResources();
    await agent.readResource({ uri: "docs://handbook" });
    const all = store.list();
    expect(all).toHaveLength(1);
    expect(all[0].result).toMatchObject({ truncated: true });
  });

  it("does not advertise resources or prompts when no upstream has them", async () => {
    const store = new AttoStore(":memory:");
    const up = await connectFakeUpstream();
    const proxy = createProxyServer({ upstreams: [up.handle], store, redact: makeRedactor() });
    const agent = await connectAgent(proxy.server);
    closers.push(() => agent.close(), () => up.handle.close());
    expect(agent.getServerCapabilities()?.resources).toBeUndefined();
    expect(agent.getServerCapabilities()?.prompts).toBeUndefined();
  });

  it("replays a resource read", async () => {
    const { agent, store, docs } = await setup();
    await agent.readResource({ uri: "docs://pages/faq" });
    const original = store.list()[0];
    const config = parseConfig({ db: ":memory:", upstreams: {} });
    const replayed = await replayEntry({
      store,
      config,
      entryId: original.id,
      confirm: true,
      connect: async () => ({ client: docs.handle.client, close: async () => {} }),
    });
    expect(replayed).toMatchObject({ kind: "resource", replayOf: original.id, status: "ok" });
    expect(docs.reads).toEqual(["docs://pages/faq", "docs://pages/faq"]);
  });

  it("keeps hashes of old tool entries stable (kind is only hashed when not 'tool')", () => {
    const base = { id: "x", ts: "t", sessionId: "s", agent: null, server: "a", tool: "b", args: {}, result: null, error: null, status: "ok" as const, durationMs: 1, replayOf: null, undoOf: null };
    expect(hashEntry("0", { ...base, kind: "tool" })).toBe(hashEntry("0", { ...base, kind: undefined as never }));
    expect(hashEntry("0", { ...base, kind: "prompt" })).not.toBe(hashEntry("0", { ...base, kind: "tool" }));
  });
});
