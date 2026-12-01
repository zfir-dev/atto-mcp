/**
 * Built-in demo config for `atto-mcp proxy --demo`: one made-up upstream (acme-notes) with a deny rule,
 * an approval rule and an undo inverse, so a fresh install has tools to show without any setup.
 * The config, log and notes live in a writable directory (default ~/.atto-mcp/demo), never next to the code.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const DEMO_CONFIG_FILE = "atto.config.json";

/** Where demo state goes: $ATTO_DEMO_DIR, else ~/.atto-mcp/demo. */
export function demoDir(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.ATTO_DEMO_DIR?.trim();
  return resolve(fromEnv || join(homedir(), ".atto-mcp", "demo"));
}

/** Path of the compiled demo upstream that ships next to this file. */
export function demoServerPath(): string {
  return fileURLToPath(new URL("./notes-server.js", import.meta.url));
}

export function demoConfig(opts: { node?: string; server?: string } = {}) {
  return {
    "//": "Written by `atto-mcp proxy --demo`. Rewritten on every demo start; copy it elsewhere to customise.",
    db: "./atto.db",
    toolPrefix: "auto",
    rules: [
      { match: "*delete*", action: "deny", reason: "deleting is off-limits for agents in the demo" },
      { match: "share_*", action: "require-approval" },
    ],
    undo: { inverses: { create_note: { tool: "delete_note", args: { id: "{{result.structuredContent.id}}" } } } },
    upstreams: {
      "acme-notes": {
        type: "stdio",
        command: opts.node ?? process.execPath,
        args: [opts.server ?? demoServerPath(), "--kind", "notes", "--data", "./notes.json"],
      },
    },
  };
}

/** Write the demo config into `dir` (created if needed) and return its path. Existing notes and log are kept. */
export function writeDemoConfig(dir = demoDir(), opts: { node?: string; server?: string } = {}): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, DEMO_CONFIG_FILE);
  writeFileSync(path, JSON.stringify(demoConfig(opts), null, 2) + "\n");
  return path;
}
