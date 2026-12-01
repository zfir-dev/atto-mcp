import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { DEFAULT_REDACT_KEYS } from "./redact.js";

export const DEFAULT_CONFIG_FILE = "atto.config.json";

/**
 * Starter config for `atto-mcp init`. JSON has no comments, so notes live in "//" keys;
 * the config schema ignores unknown keys, so the file loads as written.
 */
export function starterConfig(): Record<string, unknown> {
  return {
    "//": "Atto config. Keys starting with // are notes and are ignored. Full reference: https://github.com/zfir-dev/atto-mcp/blob/main/docs/reference.md",
    db: "./atto.db",
    "//upstreams":
      'The MCP servers your agent uses. Replace "example-notes" with your own. Stdio: { "type": "stdio", "command", "args", "env" }. Remote: { "type": "http", "url": "https://mcp.example.com/mcp", "headers": { "Authorization": "Bearer ${MY_TOKEN}" } }. ${VAR} is read from the environment, so secrets stay out of this file.',
    upstreams: {
      "example-notes": {
        type: "stdio",
        command: "npx",
        args: ["-y", "@example/notes-mcp"],
        env: { NOTES_TOKEN: "${NOTES_TOKEN}" },
      },
    },
    "//redact": "Argument and result keys whose values are hidden before anything is stored. patterns: also hide values that look like keys or tokens.",
    redact: { keys: [...DEFAULT_REDACT_KEYS], patterns: true },
    "//rules": 'What to stop. "deny" blocks the call; "require-approval" waits for Approve/Reject in the dashboard (atto-mcp ui). match is a glob on the tool name. Rules never apply to undo.',
    rules: [
      { match: "*delete*", action: "deny", reason: "agents may not delete" },
      { match: "send_*", action: "require-approval" },
    ],
    approvalTimeoutMs: 120000,
    "//undo": 'Opposites of tools, e.g. "create_note": { "tool": "delete_note", "args": { "id": "{{result.structuredContent.id}}" } }. Add "fileGuard": { "roots": ["./workspace"] } to keep copies of files before the agent writes them.',
    undo: { inverses: {} },
    "//alerts": 'Pings when something is blocked or waits for approval, e.g. { "format": "ntfy", "url": "${NTFY_URL}", "events": ["blocked", "approval_pending"] }. Formats: slack, discord, ntfy, json, email.',
    alerts: [],
  };
}

/** The mcpServers entry to paste into Claude Desktop / Cursor. */
export function clientSnippet(configPath: string): string {
  return JSON.stringify(
    { mcpServers: { "atto-mcp": { command: "npx", args: ["-y", "atto-mcp", "proxy", "--config", configPath] } } },
    null,
    2,
  );
}

export class InitError extends Error {}

/** Writes the starter config; refuses to overwrite an existing file unless force is set. */
export function initConfig(opts: { dir?: string; file?: string; force?: boolean } = {}): { path: string; snippet: string } {
  const path = resolve(opts.dir ?? process.cwd(), opts.file ?? DEFAULT_CONFIG_FILE);
  const text = JSON.stringify(starterConfig(), null, 2) + "\n";
  try {
    // "wx" fails if the file exists, so there is no check-then-write race.
    writeFileSync(path, text, { flag: opts.force ? "w" : "wx" });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new InitError(`${path} already exists; use --force to overwrite it.`);
    throw err;
  }
  return { path, snippet: clientSnippet(path) };
}
