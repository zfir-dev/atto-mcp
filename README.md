# Atto

**See everything your AI agent did, and undo the bad part.**

Atto is an action log for AI agents. It sits between your MCP client (Claude Desktop, Cursor, any agent) and the MCP servers it uses, and records every tool call in a tamper-evident, hash-chained SQLite log. You can browse it in a small dashboard, block or hold risky tools with rules, and replay a recorded call.

```
agent (MCP client) ──stdio──▶ atto proxy ──stdio / streamable HTTP──▶ upstream MCP servers
                                  │
                                  └──▶ atto.db (hash-chained log) ◀── atto ui / verify / log / replay
```

## Features (MVP)

- **Transparent MCP proxy**: exposes the tools of one or more upstreams (stdio or streamable HTTP). With several upstreams, tools are namespaced as `<server>__<tool>`.
- **Every call recorded**: id, timestamp, session, agent (the MCP client's name), upstream, tool, arguments, result or error, status, duration.
- **Tamper-evident**: each entry stores `sha256(prev_hash + canonical JSON of the entry)`. `atto verify` walks the chain and reports the first edited, re-hashed or deleted entry.
- **Redaction**: values under secret-looking keys (`token`, `password`, `apiKey`, `authorization`, …, also as suffixes like `github_token`) and secret-looking strings (bearer tokens, `sk-…`, `ghp_…`, JWTs, AWS keys, private keys) are replaced with `[REDACTED]` before anything is stored. The real values are still forwarded upstream.
- **Rules**: `deny` or `require-approval` by tool-name glob (optionally scoped by server). Denied calls never reach the upstream and are logged as `blocked`; approval calls wait for a click in the dashboard and are logged as `ok`, `rejected` or `timeout`.
- **Replay**: `atto replay <id> --yes` or the dashboard's confirm-guarded button re-runs a recorded call and links the new entry to the original. Entries with redacted arguments and tools that are now denied cannot be replayed.
- **Dashboard**: `atto ui` serves a single page (Alpine.js + Pico CSS, no build step) with sessions, search and filters, entry details with JSON and chain status, replay and pending approvals.

## Quick start

Requires Node.js 22.13+ (uses the built-in `node:sqlite`).

```bash
npm install
npm run build
npm link            # optional: puts `atto` on your PATH

# try it with the made-up demo upstreams
node dist/cli.js -c examples/atto.config.json seed-demo
node dist/cli.js -c examples/atto.config.json ui     # http://127.0.0.1:4545
```

## Configure

Create `atto.config.json` (or pass `--config`, or set `ATTO_CONFIG`):

```json
{
  "db": "~/.atto/atto.db",
  "toolPrefix": "auto",
  "redact": { "keys": ["token", "password", "secret", "apiKey", "authorization"], "patterns": true },
  "rules": [
    { "match": "*delete*", "action": "deny", "reason": "agents may not delete" },
    { "match": "send_*", "action": "require-approval" },
    { "match": "*", "server": "prod-*", "action": "require-approval" }
  ],
  "approvalTimeoutMs": 120000,
  "upstreams": {
    "orbit-files": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@example/orbit-files-mcp", "/tmp/orbit"],
      "env": { "ORBIT_TOKEN": "${ORBIT_TOKEN}" }
    },
    "pinecrest-api": {
      "type": "http",
      "url": "https://mcp.pinecrest.example.com/mcp",
      "headers": { "Authorization": "Bearer ${PINECREST_TOKEN}" }
    }
  }
}
```

- Relative paths (`db`, stdio `cwd`) resolve against the config file's directory.
- `${VAR}` in `env` and `headers` is read from Atto's own environment, so secrets stay out of the file.
- An upstream that fails to start is reported on stderr and skipped.

## Point your agent at Atto

**Claude Desktop** (`claude_desktop_config.json`) or **Cursor** (`~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "atto": {
      "command": "atto",
      "args": ["proxy", "--config", "/home/you/.atto/atto.config.json"],
      "env": { "ORBIT_TOKEN": "…", "PINECREST_TOKEN": "…" }
    }
  }
}
```

Without `npm link`, use `"command": "node"` and `"args": ["/path/to/atto/dist/cli.js", "proxy", "--config", "…"]`. Replace your existing server entries with the single `atto` entry; the agent still sees the same tools.

## CLI

| Command | What it does |
| --- | --- |
| `atto proxy [--session id]` | Run the MCP proxy on stdio (this is what your client launches). |
| `atto ui [-p 4545] [--host 127.0.0.1]` | Serve the dashboard. Binds to localhost by default. |
| `atto verify` | Check the hash chain; exits 1 if the log was tampered with. |
| `atto replay <entryId> --yes` | Re-run a recorded call (real side effects). |
| `atto log [-n 20] [-f] [--json]` | Show or follow recent entries. |
| `atto seed-demo` | Record sample calls through the demo upstreams. |

All commands take `-c, --config <path>`.

## Notes and limits

- The chain detects edits, re-hashing a single row and deletions in the middle. Truncating the newest entries is only detectable if you keep the head hash somewhere else (e.g. note what `atto verify` prints); external anchoring is on the roadmap.
- Approvals live in a separate mutable table; only the outcome is chained.
- Replay is a re-run, not an undo. A real undo needs per-tool inverse actions (see roadmap).
- MVP proxies tools only (not resources or prompts), and the downstream side is stdio.

## Development

```bash
npm test          # vitest: chain, redaction, rules, proxy via an in-process fake upstream, replay, dashboard API
npm run typecheck
```

## Roadmap ideas

- Undo: per-tool inverse actions (e.g. `create_note` ↔ `delete_note`) and snapshots for file/DB tools.
- Head-hash anchoring (signed checkpoints, remote witness).
- Streamable HTTP downstream so remote agents can use a hosted Atto.
- Alerts (webhook/email) on blocked or risky calls; team accounts and retention for a hosted version.
