import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { LoadedConfig } from "../config.js";
import { createProxyServer } from "../proxy.js";
import { makeRedactor } from "../redact.js";
import type { AttoStore } from "../store.js";
import { connectUpstreams } from "../upstreams.js";
import { fileGuardHook } from "../guard.js";

/**
 * Drives real calls through the proxy against the configured (demo) upstreams,
 * as two made-up agent sessions, so the dashboard has something to show.
 */
export async function seedDemo(config: LoadedConfig, store: AttoStore): Promise<number> {
  const upstreams = await connectUpstreams(config);
  if (!upstreams.length) throw new Error("No upstreams could be started; build first (npm run build).");
  const before = store.verify().count;

  async function session(agentName: string, calls: Array<[string, Record<string, unknown>]>, approve?: "approved" | "rejected") {
    const { server } = createProxyServer({
      upstreams,
      store,
      redact: makeRedactor(config.redact),
      rules: config.rules,
      toolPrefix: config.toolPrefix,
      logLists: config.logLists,
      maxStoredResultBytes: config.maxStoredResultBytes,
      approvalTimeoutMs: 5000,
      beforeTool: fileGuardHook(config.undo.fileGuard, config.baseDir, store),
      approvalPollMs: 50,
    });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const client = new Client({ name: agentName, version: "1.0.0" });
    await client.connect(b);
    await client.listTools();
    // Answer approvals the way a person in the dashboard would.
    const timer = setInterval(() => {
      for (const p of store.pendingApprovals()) store.decideApproval(p.id, approve ?? "approved");
    }, 100);
    for (const [name, args] of calls) {
      try {
        if (name === "@resources") {
          const { resources } = await client.listResources();
          if (resources[0]) await client.readResource({ uri: resources[0].uri });
        } else if (name === "@prompt") {
          await client.listPrompts();
          await client.getPrompt({ name: "summarize_notes", arguments: args as Record<string, string> });
        } else {
          await client.callTool({ name, arguments: args });
        }
      } catch {
        // errors are recorded by the proxy
      }
    }
    clearInterval(timer);
    await client.close();
  }

  const p = (server: string, tool: string) => (upstreams.length > 1 || config.toolPrefix === "always" ? `${server}__${tool}` : tool);

  await session(
    "claude-desktop-demo",
    [
      [p("acme-notes", "list_notes"), {}],
      ["@resources", {}],
      ["@prompt", { topic: "kickoff" }],
      [p("acme-notes", "create_note"), { title: "Release checklist", body: "Tag v0.3, update the changelog for Pinecrest" }],
      [p("weather-demo", "get_forecast"), { city: "Port Louis" }],
      [p("acme-notes", "search_notes"), { query: "kickoff" }],
      [p("acme-notes", "share_note"), { id: "n1", email: "maya@example.com", apiKey: "sk-demo-1234567890abcdefXYZ" }],
      [p("acme-notes", "delete_note"), { id: "n2" }],
      [p("sandbox-files", "write_file"), { path: "todo.md", content: "- ship atto\n- write the changelog\n" }],
      [p("sandbox-files", "write_file"), { path: "todo.md", content: "(agent replaced the whole list)\n" }],
    ],
    "approved",
  );
  await session(
    "cursor-demo",
    [
      [p("weather-demo", "get_forecast"), { city: "Atlantis" }],
      [p("acme-notes", "create_note"), { title: "Bug triage", body: "Look at the Orbit signup crash" }],
      [p("acme-notes", "share_note"), { id: "n3", email: "devon@example.com" }],
      [p("acme-notes", "delete_note"), { id: "n3" }],
      [p("weather-demo", "get_forecast"), { city: "Lisbon" }],
    ],
    "rejected",
  );

  await Promise.all(upstreams.map((u) => u.close().catch(() => {})));
  return store.verify().count - before;
}
