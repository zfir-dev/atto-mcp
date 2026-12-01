import { request } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startHttpProxy } from "../src/http.js";
import { makeRedactor } from "../src/redact.js";
import { AttoStore } from "../src/store.js";
import { connectFakeUpstream } from "./helpers.js";

const TOKEN = "test-token-0123456789abcdef";
const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!().catch(() => {});
});

async function start() {
  const store = new AttoStore(":memory:");
  const up = await connectFakeUpstream();
  const http = await startHttpProxy({ upstreams: [up.handle], store, redact: makeRedactor(), token: TOKEN, port: 0 });
  closers.push(() => up.handle.close(), http.close);
  return { store, http, calls: up.calls };
}

async function agent(url: string, token?: string, name = "remote-agent") {
  const client = new Client({ name, version: "1" });
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers: token ? { Authorization: `Bearer ${token}` } : {} },
  });
  await client.connect(transport);
  closers.push(() => client.close());
  return { client, transport };
}

describe("HTTP downstream", () => {
  it("records calls from a remote agent under its MCP session id", async () => {
    const { store, http, calls } = await start();
    const { client, transport } = await agent(http.url, TOKEN);
    expect((await client.listTools()).tools.length).toBe(4);
    await client.callTool({ name: "get_balance", arguments: { account: "acc-9" } });
    expect(calls).toHaveLength(1);
    const [entry] = store.list();
    expect(entry).toMatchObject({ agent: "remote-agent", tool: "get_balance", status: "ok", sessionId: transport.sessionId });
  });

  it("keeps separate sessions apart", async () => {
    const { store, http } = await start();
    const a = await agent(http.url, TOKEN, "agent-a");
    const b = await agent(http.url, TOKEN, "agent-b");
    await a.client.callTool({ name: "get_balance", arguments: { account: "a" } });
    await b.client.callTool({ name: "get_balance", arguments: { account: "b" } });
    expect(http.sessions()).toBe(2);
    expect(store.sessions().map((s) => s.agent).sort()).toEqual(["agent-a", "agent-b"]);
  });

  it("rejects missing or wrong tokens", async () => {
    const { http, store } = await start();
    await expect(agent(http.url)).rejects.toThrow();
    await expect(agent(http.url, "wrong-token-0123456789")).rejects.toThrow();
    const res = await fetch(http.url, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    expect(res.status).toBe(401);
    expect(store.list()).toHaveLength(0);
  });

  it("refuses unexpected Host headers and unknown sessions", async () => {
    const { http } = await start();
    const auth = { Authorization: `Bearer ${TOKEN}`, "content-type": "application/json", accept: "application/json, text/event-stream" };
    const port = new URL(http.url).port;
    const rebindStatus = await new Promise<number>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port, path: "/mcp", method: "POST", headers: { ...auth, host: `evil.example:${port}` } }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end("{}");
    });
    expect(rebindStatus).toBe(421);
    const stale = await fetch(http.url, { method: "POST", headers: { ...auth, "mcp-session-id": "nope" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect(stale.status).toBe(404);
  });

  it("requires a long enough token", async () => {
    const store = new AttoStore(":memory:");
    await expect(startHttpProxy({ upstreams: [], store, redact: makeRedactor(), token: "short", port: 0 })).rejects.toThrow(/16 characters/);
  });
});
