# Atto

**See everything your AI agent did, and undo the bad part.**

Atto is an action log for AI agents. It sits between your MCP client (Claude Desktop, Cursor, any agent) and the MCP servers it uses, and records every tool call in a tamper-evident, hash-chained SQLite log. You can browse it in a small dashboard, block or hold risky tools with rules, and replay a recorded call.

```
agent (MCP client) ──stdio or HTTP──▶ atto proxy ──stdio / streamable HTTP──▶ upstream MCP servers
                                          │
                                          ├──▶ atto.db (hash-chained log) ◀── atto ui / verify / log / replay
                                          └──▶ anchor file / webhook (latest head hash)
```

## Features (MVP)

- **Transparent MCP proxy**: exposes the tools, resources and prompts of one or more upstreams (stdio or streamable HTTP). With several upstreams, tools and prompts are namespaced as `<server>__<name>`.
- **Every call recorded**: id, timestamp, type (`tool`, `resource`, `prompt`), session, agent (the MCP client's name), upstream, tool name / resource URI / prompt name, arguments, result or error, status, duration. Big results are stored truncated (`maxStoredResultBytes`).
- **Local or remote agents**: stdio for desktop clients, or `atto proxy --http` (streamable HTTP, bearer token required) for agents on other machines.
- **Tamper-evident**: each entry stores `sha256(prev_hash + canonical JSON of the entry)`. `atto verify` walks the chain and reports the first edited, re-hashed or deleted entry, and compares the head with an **anchor** kept outside the database to catch deleted newest entries or a rebuilt log.
- **Redaction**: values under secret-looking keys (`token`, `password`, `apiKey`, `authorization`, …, also as suffixes like `github_token`) and secret-looking strings (bearer tokens, `sk-…`, `ghp_…`, JWTs, AWS keys, private keys) are replaced with `[REDACTED]` before anything is stored. The real values are still forwarded upstream.
- **Rules**: `deny` or `require-approval` by tool-name glob (optionally scoped by server, or applied to resource URIs / prompt names with `kind`). Denied calls never reach the upstream and are logged as `blocked`; approval calls wait for a click in the dashboard and are logged as `ok`, `rejected` or `timeout`.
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
  "anchor": {
    "file": "~/.atto/atto.anchor.json",
    "webhook": { "url": "https://witness.example.com/atto", "headers": { "Authorization": "Bearer ${ATTO_WITNESS_TOKEN}" } }
  },
  "logLists": true,
  "maxStoredResultBytes": 65536,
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
- Rules apply to tools unless they set `"kind": "resource"` (glob on the URI), `"prompt"` (glob on the prompt name) or `"any"`, e.g. `{ "match": "docs://private/*", "kind": "resource", "action": "deny" }`.
- `logLists: false` stops recording `resources/list`, `resources/templates/list` and `prompts/list`.

## Anchoring (truncation detection)

The hash chain catches edits and deletions in the middle of the log, but not someone deleting the newest entries or replacing the whole file. Atto therefore copies the latest `{seq, headHash}` outside the database after every entry:

- **Anchor file** (default `<db>.anchor.json`, mode 0600, never moves backwards). For real protection point it somewhere the agent's machine user can't rewrite, or copy it off-box.
- **Webhook** (optional): POSTs `{seq, headHash, count, updatedAt}` as JSON at most once per `minIntervalMs` to a witness you control.

`atto verify` reports `truncated` (the log ends before the anchored entry) or `mismatch` (the anchored entry's hash changed) and exits 1. Use `atto verify --anchor <copy>` to check against a copy kept elsewhere, `--require-anchor` to fail when none exists, and `atto anchor` to write and print the current head (e.g. from cron into another system).

## Remote agents (HTTP)

```bash
export ATTO_PROXY_TOKEN=$(openssl rand -hex 32)   # at least 16 characters; never logged
atto proxy --http --port 4546                      # http://127.0.0.1:4546/mcp
```

- Every request needs `Authorization: Bearer $ATTO_PROXY_TOKEN`; others get 401. Use `--token-env NAME` to read the token from another variable.
- Binds to 127.0.0.1 by default and only answers to localhost Host headers. To expose it, keep it on localhost behind a tunnel (e.g. Cloudflare Tunnel) and add the public hostname with `--allow-host atto.example.com`.
- Each MCP session becomes an Atto session (the session id in the dashboard is the MCP session id).

Client config for an HTTP-capable client:

```json
{ "mcpServers": { "atto": { "url": "https://atto.example.com/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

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
| `atto proxy --http [-p 4546] [--host 127.0.0.1] [--token-env ATTO_PROXY_TOKEN] [--allow-host h]` | Serve streamable HTTP for remote agents. |
| `atto ui [-p 4545] [--host 127.0.0.1]` | Serve the dashboard. Binds to localhost by default. |
| `atto verify [--anchor file] [--require-anchor]` | Check the hash chain and the anchor; exits 1 if the log was tampered with or truncated. |
| `atto anchor` | Write the current head to the anchor file and print it. |
| `atto replay <entryId> --yes` | Re-run a recorded call (real side effects). |
| `atto log [-n 20] [-f] [--json]` | Show or follow recent entries. |
| `atto seed-demo` | Record sample calls through the demo upstreams. |

All commands take `-c, --config <path>`.

## Notes and limits

- The anchor is only as trustworthy as where it lives: someone who can rewrite both the database and the anchor file can hide changes. Use the webhook or keep a copy elsewhere.
- Approvals live in a separate mutable table; only the outcome is chained.
- Replay is a re-run, not an undo. List calls are not replayable.
- Resource subscriptions, completions, sampling and elicitation are not proxied yet.
- The HTTP downstream has one shared token (no per-agent tokens or OAuth yet).

## Development

```bash
npm test          # vitest: chain, anchor, redaction, rules, proxy (tools, resources, prompts) via in-process fake upstreams, HTTP downstream, replay, dashboard API
npm run typecheck
```

## Roadmap ideas

- Undo: per-tool inverse actions (e.g. `create_note` ↔ `delete_note`) and snapshots for file/DB tools.
- Signed checkpoints for the anchor.
- Per-agent tokens / OAuth for the HTTP downstream.
- Alerts (webhook/email) on blocked or risky calls; team accounts and retention for a hosted version.
