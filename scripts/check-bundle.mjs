#!/usr/bin/env node
// Unpacks atto-mcp.mcpb into a temp dir and runs it the way an MCPB client would with no user input
// (fresh HOME, user_config placeholders left unset), then prints tools/list.
import { mkdtempSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";

const bundle = resolve(process.argv[2] ?? "atto-mcp.mcpb");
const tmp = mkdtempSync(join(tmpdir(), "atto-mcpb-"));
try {
  const dir = join(tmp, "bundle");
  const r = spawnSync("npx", ["-y", "@anthropic-ai/mcpb@2.1.2", "unpack", bundle, dir], { stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) throw new Error("mcpb unpack failed");
  const home = join(tmp, "home");
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(dir, "server", "index.js")],
    cwd: dir,
    env: {
      ...getDefaultEnvironment(),
      HOME: home,
      USERPROFILE: home,
      ATTO_CONFIG: "${user_config.config_file}",
      ATTO_ALERT_SECRET: "${user_config.alert_secret}",
    },
    stderr: "inherit",
  });
  const client = new Client({ name: "atto-bundle-check", version: "0" });
  await client.connect(transport);
  const { tools } = await client.listTools();
  await client.close();
  console.log(`tools/list -> ${tools.length} tools: ${tools.map((t) => t.name).join(", ")}`);
  if (!tools.some((t) => t.name === "list_notes")) throw new Error("demo tools missing");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
