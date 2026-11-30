import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { UpstreamHandle } from "../src/upstreams.js";

/** A fake upstream MCP server ("tinybank") running in-process, with a call counter. */
export function fakeUpstreamServer() {
  const calls: Array<{ tool: string; args: unknown }> = [];
  const server = new McpServer({ name: "tinybank", version: "0.0.1" });
  server.registerTool("get_balance", { inputSchema: { account: z.string() } }, async (args) => {
    calls.push({ tool: "get_balance", args });
    return { content: [{ type: "text", text: `balance for ${args.account}: 42` }] };
  });
  server.registerTool("transfer", { inputSchema: { to: z.string(), amount: z.number(), apiKey: z.string().optional() } }, async (args) => {
    calls.push({ tool: "transfer", args });
    return { content: [{ type: "text", text: `sent ${args.amount} to ${args.to}` }] };
  });
  server.registerTool("delete_account", { inputSchema: { account: z.string() } }, async (args) => {
    calls.push({ tool: "delete_account", args });
    return { content: [{ type: "text", text: "deleted" }] };
  });
  server.registerTool("flaky", {}, async () => {
    calls.push({ tool: "flaky", args: {} });
    return { isError: true, content: [{ type: "text", text: "upstream exploded" }] };
  });
  return { server, calls };
}

export async function connectFakeUpstream(name = "tinybank") {
  const fake = fakeUpstreamServer();
  const [a, b] = InMemoryTransport.createLinkedPair();
  await fake.server.connect(a);
  const client = new Client({ name: "atto-test", version: "0" });
  await client.connect(b);
  const handle: UpstreamHandle = { name, client, close: () => client.close() };
  return { handle, calls: fake.calls };
}

export async function connectAgent(server: { connect(t: InMemoryTransport): Promise<void> }, name = "test-agent") {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name, version: "1.0.0" });
  await client.connect(b);
  return client;
}
