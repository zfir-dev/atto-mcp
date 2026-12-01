import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { demoDir, demoServerPath, writeDemoConfig } from "../src/demo/config.js";
import { createNotesServer } from "../src/demo/notes-server.js";
import { createProxyServer } from "../src/proxy.js";
import { makeRedactor } from "../src/redact.js";
import { AttoStore } from "../src/store.js";
import { connectAgent } from "./helpers.js";

const dirs: string[] = [];
const closers: Array<() => Promise<void>> = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "atto-demo-"));
  dirs.push(d);
  return d;
};
afterEach(async () => {
  while (closers.length) await closers.pop()!().catch(() => {});
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
const text = (r: unknown) => ((r as { content: Array<{ text: string }> }).content[0]?.text ?? "");

describe("proxy --demo config", () => {
  it("keeps demo state in $ATTO_DEMO_DIR or ~/.atto-mcp/demo", () => {
    expect(demoDir({ ATTO_DEMO_DIR: "/tmp/lumen-demo" })).toBe("/tmp/lumen-demo");
    expect(demoDir({ ATTO_DEMO_DIR: "  " })).toBe(join(homedir(), ".atto-mcp", "demo"));
    expect(demoDir({})).toBe(join(homedir(), ".atto-mcp", "demo"));
  });

  it("writes a config the real schema accepts, with the log and notes in the demo dir", () => {
    const dir = join(tmp(), "nested", "demo");
    const path = writeDemoConfig(dir, { node: "/opt/node/bin/node", server: "/opt/atto/dist/demo/notes-server.js" });
    expect(path).toBe(join(dir, "atto.config.json"));
    const config = loadConfig(path);
    expect(config.dbPath).toBe(join(dir, "atto.db"));
    expect(config.upstreams["acme-notes"]).toMatchObject({
      type: "stdio",
      command: "/opt/node/bin/node",
      args: ["/opt/atto/dist/demo/notes-server.js", "--kind", "notes", "--data", "./notes.json"],
    });
    expect(config.undo.inverses.create_note).toMatchObject({ tool: "delete_note" });
    // Rewriting is safe: it is the same file again.
    expect(writeDemoConfig(dir)).toBe(path);
  });

  it("defaults to the current node binary and the demo server shipped next to the module", () => {
    const config = loadConfig(writeDemoConfig(tmp()));
    const up = config.upstreams["acme-notes"] as { command: string; args: string[] };
    expect(up.command).toBe(process.execPath);
    expect(up.args[0]).toBe(demoServerPath());
    expect(demoServerPath().replace(/\\/g, "/")).toMatch(/\/demo\/notes-server\.js$/);
    expect(existsSync(demoServerPath().replace(/\.js$/, ".ts"))).toBe(true);
  });

  it("gives an agent the demo tools, with the deny rule and undo wired up", async () => {
    const config = loadConfig(writeDemoConfig(tmp()));
    const notes = createNotesServer();
    const [a, b] = InMemoryTransport.createLinkedPair();
    await notes.connect(a);
    const client = new Client({ name: "atto-mcp", version: "0" });
    await client.connect(b);
    const store = new AttoStore(":memory:");
    const proxy = createProxyServer({
      upstreams: [{ name: "acme-notes", client, close: () => client.close() }],
      store,
      redact: makeRedactor(config.redact),
      rules: config.rules,
      toolPrefix: config.toolPrefix,
    });
    const agent = await connectAgent(proxy.server, "lumen-agent");
    closers.push(() => agent.close(), () => client.close());

    const names = (await agent.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(["create_note", "delete_note", "list_notes", "search_notes", "share_note", "unshare_note"]);
    const denied = await agent.callTool({ name: "delete_note", arguments: { id: "n1" } });
    expect(denied.isError).toBe(true);
    expect(text(denied)).toContain("off-limits");
    await agent.callTool({ name: "create_note", arguments: { title: "Standup", body: "Lumen Labs sync" } });
    expect(store.list().map((e) => [e.tool, e.status])).toEqual([
      ["create_note", "ok"],
      ["delete_note", "blocked"],
    ]);
  });
});
