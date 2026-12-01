# Atto reference

The full technical reference. For the short introduction, see the [README](../README.md).

Atto is an action log for AI agents. It sits between your MCP client (Claude Desktop, Cursor, any agent) and the MCP servers it uses, and records every tool call in a tamper-evident, hash-chained SQLite log. You can browse it in a small dashboard, block or hold risky tools with rules, and replay a recorded call.

```
agent (MCP client) ──stdio or HTTP──▶ atto-mcp proxy ──stdio / streamable HTTP──▶ upstream MCP servers
                                          │
                                          ├──▶ atto.db (hash-chained log) ◀── atto-mcp ui / verify / log / replay
                                          └──▶ anchor file / webhook (latest head hash)
```

## Features (MVP)

- **Transparent MCP proxy**: exposes the tools, resources and prompts of one or more upstreams (stdio or streamable HTTP). With several upstreams, tools and prompts are namespaced as `<server>__<name>`.
- **Every call recorded**: id, timestamp, type (`tool`, `resource`, `prompt`), session, agent (the MCP client's name), upstream, tool name / resource URI / prompt name, arguments, result or error, status, duration. Big results are stored truncated (`maxStoredResultBytes`).
- **Local or remote agents**: stdio for desktop clients, or `atto-mcp proxy --http` (streamable HTTP, bearer token required) for agents on other machines.
- **Tamper-evident**: each entry stores `sha256(prev_hash + canonical JSON of the entry)`. `atto-mcp verify` walks the chain and reports the first edited, re-hashed or deleted entry, and compares the head with an **anchor** kept outside the database to catch deleted newest entries or a rebuilt log.
- **Redaction**: values under secret-looking keys (`token`, `password`, `apiKey`, `authorization`, …, also as suffixes like `github_token`) and secret-looking strings (bearer tokens, `sk-…`, `ghp_…`, JWTs, AWS keys, private keys) are replaced with `[REDACTED]` before anything is stored. The real values are still forwarded upstream.
- **Rules**: `deny` or `require-approval` by tool-name glob (optionally scoped by server, or applied to resource URIs / prompt names with `kind`). Denied calls never reach the upstream and are logged as `blocked`; approval calls wait for a click in the dashboard and are logged as `ok`, `rejected` or `timeout`.
- **Replay**: `atto-mcp replay <id> --yes` or the dashboard's confirm-guarded button re-runs a recorded call and links the new entry to the original. Entries with redacted arguments and tools that are now denied cannot be replayed.
- **Undo**: `atto-mcp undo <id> --yes` or the dashboard's Undo button reverses a call, either by running a configured **inverse tool** (e.g. `create_note` → `delete_note` with the new id taken from the result), an inverse **suggested by the upstream** in its result, or by restoring a **file snapshot** taken by the built-in filesystem guard. Undo entries link to the original, and an entry can only be undone once.
- **Dashboard**: `atto-mcp ui` serves a single page (Alpine.js + Pico CSS, no build step) with sessions, search and filters, entry details with JSON and chain status, replay and pending approvals.

## Quick start

Requires Node.js 22.13+ (uses the built-in `node:sqlite`).

```bash
npx -y atto-mcp init                                  # starter atto.config.json + MCP client snippet
npx -y atto-mcp ui --config ./atto.config.json        # http://127.0.0.1:4545
npm install -g atto-mcp                               # optional: puts `atto-mcp` (and the alias `atto`) on your PATH
```

From a clone (development, or the made-up demo upstreams):

```bash
npm install
npm run build
npm link            # optional: puts your local build on your PATH as `atto-mcp` / `atto`
node dist/cli.js -c examples/atto.config.json seed-demo
node dist/cli.js -c examples/atto.config.json ui     # http://127.0.0.1:4545
```

## Configure

`atto-mcp init` writes a starter `atto.config.json` in the current directory and prints the `mcpServers` entry for your MCP client:

- Contents: one example stdio upstream (`example-notes`, with its token read from `${NOTES_TOKEN}`), the default `redact` keys with `patterns: true`, a `deny` rule for `*delete*`, a `require-approval` rule for `send_*`, `approvalTimeoutMs`, empty `undo.inverses` and empty `alerts`. Everything else takes its schema default.
- JSON has no comments, so each section has a `"//<section>"` note key with an example; the schema ignores unknown keys, so the file loads as written. Delete the notes whenever you like.
- It refuses to overwrite an existing file (exit 1) unless `--force`. `-o, --out <file>` writes a different file name, relative to the current directory.
- The snippet it prints (stdout; the other messages go to stderr, so `atto-mcp init > snippet.json` works) uses `"command": "npx", "args": ["-y", "atto-mcp", "proxy", "--config", "<absolute path>"]`.

Or write `atto.config.json` yourself (or pass `--config`, or set `ATTO_CONFIG`):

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

`atto-mcp verify` reports `truncated` (the log ends before the anchored entry) or `mismatch` (the anchored entry's hash changed) and exits 1. Use `atto-mcp verify --anchor <copy>` to check against a copy kept elsewhere, `--require-anchor` to fail when none exists, and `atto-mcp anchor` to write and print the current head (e.g. from cron into another system).

## Undo

Undo is always an explicit human action: `atto-mcp undo <id>` shows the plan, `--yes` runs it, and the dashboard asks for confirmation. **Agent rules (`deny`, `require-approval`) never apply to undo.** They limit what the agent can do, not what you can do, so a `deny *delete*` rule does not stop you undoing a `create_note` with `delete_note`. This is intentional. The undo is logged as a new entry (session `atto-undo`) with `undoOf` pointing at the original.

### Inverse tools

```json
"undo": {
  "inverses": {
    "create_note": { "tool": "delete_note", "args": { "id": "{{result.structuredContent.id}}" } },
    "lumen-crm:add_tag": { "tool": "remove_tag", "args": { "contact": "{{args.contact}}", "tag": "{{args.tag}}" } },
    "create_ticket": { "tool": "close_ticket", "args": { "key": "{{result.content[0].text | match:created (\\w+-\\d+)}}" } },
    "create_event": { "tool": "delete_event", "server": "calendar", "args": { "id": "{{result.content[0].text | json:event.id}}" } }
  },
  "trustUpstreamHints": true
}
```

- Keys are a tool name, or `server:tool` to scope to one upstream. The inverse runs on the same upstream unless `server` is set.
- Templates read the original call's `args` and stored `result` with dot/bracket paths. A whole-value template keeps its type; `| match:<regex>` takes the first capture group and `| json:<path>` parses a JSON text and reads from it.
- **Upstream hints**: a server can put `_meta: { "atto/undo": { "tool": "...", "arguments": { ... } } }` in a tool result. Atto uses it when no inverse is configured, unless `trustUpstreamHints` is `false`.
- Undo is refused when there's no inverse, when the undo arguments would need values that were redacted in the log, when the stored result was truncated and the template needs it, for blocked, rejected or failed calls, and for entries that are already undone or are themselves undos. A failed undo can be retried.

### File snapshots (filesystem guard)

```json
"undo": {
  "fileGuard": {
    "roots": ["./workspace"],
    "tools": ["write_file", "edit_file", "create_file"],
    "pathArgs": ["path", "file_path"],
    "server": "orbit-files",
    "maxBytes": 1048576
  }
}
```

- Before a matching tool runs, Atto saves the file it's about to change (or notes that it doesn't exist yet). Undo puts the old content back, or deletes the file if the call created it.
- Only paths that resolve inside `roots` are touched, with symlinks and `..` resolved, both when snapshotting and when restoring. Relative paths are resolved against the first root, so give upstreams absolute paths or root them in the same directory.
- If the file changed again after the call, undo refuses rather than overwrite newer work; `atto-mcp undo <id> --yes --force` overrides that.
- Files over `maxBytes` aren't snapshotted. Snapshots live in the database (`snapshots` table) and aren't part of the hash chain; the undo itself is.

## Alerts

```json
"alerts": [
  {
    "name": "ops-slack",
    "url": "${SLACK_WEBHOOK_URL}",
    "format": "slack",
    "events": ["blocked", "approval_pending", "approval_resolved", "undo", "risky"],
    "risky": ["*delete*", "*drop*", "*transfer*"],
    "server": "pinecrest-*",
    "headers": { "X-Team": "lumen" }
  }
],
"publicUrl": "https://atto.example.com",
"alertSecretEnv": "ATTO_ALERT_SECRET"
```

| Field | Meaning |
| --- | --- |
| `name` | Label in the delivery log and for `atto-mcp alert test <name>` (default `<format>-<n>`). |
| `url` | Webhook URL (not used for email). `${VAR}` is read from the environment, so keep the secret URL out of the file. |
| `from`, `to`, `smtpUrlEnv` | Email only: sender, recipient(s), and the environment variable with the SMTP URL. |
| `format` | `email` (see below), `slack` (Block Kit message with URL buttons), `discord` (message with links, mentions disabled), `ntfy` (plain text with `Title`, `Priority`, `Tags` and `Actions` view buttons), `json` (`{event, title, lines, links, data}`). |
| `events` | Any of `blocked`, `approval_pending`, `approval_resolved` (approved, rejected, or timed out, with who decided: `dashboard`, `link`, `timeout`), `undo` (ok or failed), `risky`. |
| `risky` | Tool-name globs for the `risky` event (default `*delete*`, `*drop*`, `*remove*`, `*destroy*`, `*truncate*`). A blocked call sends `blocked`, not `risky`. |
| `server` | Optional glob on the upstream name. |
| `headers` | Extra request headers; values may use `${VAR}`. |

### Email alerts (your own SMTP)

```json
{
  "name": "ops-email",
  "format": "email",
  "from": "Atto <atto@example.com>",
  "to": ["ravi@example.com", "maya@example.com"],
  "smtpUrlEnv": "ATTO_SMTP_URL",
  "events": ["approval_pending", "approval_resolved", "blocked", "undo", "risky"]
}
```

- The SMTP server comes from the environment variable named by `smtpUrlEnv` (default `ATTO_SMTP_URL`), never from the config file: `smtps://user:password@host:465` for TLS from the start, or `smtp://user:password@host:587` for STARTTLS. URL-encode special characters in the user or password (`@` → `%40`).
- Gmail: `smtps://you%40gmail.com:<app password>@smtp.gmail.com:465` with an app password (needs 2-step verification). Other providers work the same way with their SMTP host and an app password or SMTP key.
- `from` and `to` are required (`to` may be a list). Messages have a plain-text part and a simple HTML part; approval emails carry the same signed Approve/Reject links as webhooks.
- Sent with nodemailer: 10 s connect timeout, plus the usual 5 s alert timeout, retries and backoff (the timeout stops Atto waiting; it can't cancel a message the server already accepted). The SMTP URL and its password are scrubbed out of delivery errors and never logged.

**When alerts fire.** Alerts are sent by whichever Atto process sees the event: the proxy (blocked, risky, approval requested, approval timed out), the dashboard (decisions made there or through links, undo from the dashboard) and the CLI (`atto-mcp undo`). Give each process the same config and environment.

**Delivery.** Every alert is sent in the background with a 5 s timeout and up to 3 retries (0.5 s, 1 s, 2 s backoff). 4xx answers other than 408/429 are not retried. A tool call never waits for an alert and never fails because of one. Results go to the `alert_deliveries` table (`atto-mcp alert log`): alert name, event, ok, attempts, HTTP status and a cleaned-up error. They are deliberately **not** part of the hash chain or logged as entries: they are notifications about entries that are already chained, they change while retrying, and mixing them in would flood the action log with non-actions.

**Content and secrets.** Alert text is built from the logged (already redacted) entry and passed through the redactor again, arguments are shortened to 300 characters, and webhook URLs are scrubbed out of delivery errors. Webhook URLs, tokens and the link secret are never written to the log.

### Approve/reject links

With `approval_pending` alerts and `ATTO_ALERT_SECRET` set (32+ characters), messages carry Approve and Reject links to `<publicUrl>/approve?t=<token>`.

- The token is `base64url(payload).base64url(HMAC-SHA256(secret, payload))` with the approval id, the decision and an expiry (when the approval would time out). Changed or forged tokens are refused.
- **GET never acts.** It shows a confirm page with the tool, server and (redacted) arguments; only the page's POST button decides.
- **Single use.** An approval can only be decided once, so after the first decision (by link, dashboard or timeout) both links stop working.
- The page is served by `atto-mcp ui`, which needs the same secret. It answers to `publicUrl`'s hostname automatically; add others with `atto-mcp ui --allow-host <name>`. The pages send `no-store`, `no-referrer`, `X-Frame-Options: DENY` and a strict CSP.
- For phone use, expose the dashboard through a tunnel (e.g. Cloudflare Tunnel to `127.0.0.1:4545`) and set `publicUrl` to the tunnel URL. Anyone holding a valid link can decide that one approval, so treat the messages like the approvals they are.
- Without the secret, approval alerts still go out, without links ("open the dashboard").

### Commands

- `atto-mcp alert test [name]`: sends a test message to every alert (or one) and prints the result of each; exits 1 if any failed.
- `atto-mcp alert log [-n 20]`: recent deliveries.

## Remote agents (HTTP)

```bash
export ATTO_PROXY_TOKEN=$(openssl rand -hex 32)   # at least 16 characters; never logged
atto-mcp proxy --http --port 4546                      # http://127.0.0.1:4546/mcp
```

- Every request needs `Authorization: Bearer $ATTO_PROXY_TOKEN`; others get 401. Use `--token-env NAME` to read the token from another variable.
- Binds to 127.0.0.1 by default and only answers to localhost Host headers. To expose it, keep it on localhost behind a tunnel (e.g. Cloudflare Tunnel) and add the public hostname with `--allow-host atto.example.com`.
- Each MCP session becomes an Atto session (the session id in the dashboard is the MCP session id).

Client config for an HTTP-capable client:

```json
{ "mcpServers": { "atto-mcp": { "url": "https://atto.example.com/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

## Point your agent at Atto

**Claude Desktop** (`claude_desktop_config.json`) or **Cursor** (`~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "atto-mcp": {
      "command": "npx",
      "args": ["-y", "atto-mcp", "proxy", "--config", "/home/you/.atto/atto.config.json"],
      "env": { "ORBIT_TOKEN": "…", "PINECREST_TOKEN": "…" }
    }
  }
}
```

If you installed it globally (`npm install -g atto-mcp`) or ran `npm link`, use `"command": "atto-mcp"` with `"args": ["proxy", "--config", "…"]`. To run straight from a clone, use `"command": "node"` and `"args": ["/path/to/atto-mcp/dist/cli.js", "proxy", "--config", "…"]`. Replace your existing server entries with the single `atto-mcp` entry; the agent still sees the same tools.


## Names

The npm package and the command are `atto-mcp` (the npm name `atto` is taken). The product is still called Atto, and a few short names stay as they were:

| Name | Value | Why it stays |
| --- | --- | --- |
| Command | `atto-mcp` (primary), `atto` (alias) | `atto` is a short alias installed by the same package; the npm package called `atto` installs no command, so they don't clash. Use `atto-mcp` in scripts and client configs. |
| Config file | `atto.config.json` (or `$ATTO_CONFIG`) | Short, and existing setups keep working. |
| Default files | `./atto.db`, `<db>.anchor.json` | Existing logs and anchors keep verifying. |
| Environment variables | `ATTO_*` (`ATTO_ALERT_SECRET`, `ATTO_PROXY_TOKEN`, `ATTO_SMTP_URL`, `ATTO_CONFIG`) | Short; renaming them would silently break running setups. |
| Logged names | sessions `atto-replay` / `atto-undo`, snapshot restores as server `atto` | They are stored in hash-chained entries, so changing them would split old and new logs. |
| Protocol names | result hint `_meta["atto/undo"]`, dashboard header `x-atto-confirm` | Upstream servers may already emit the hint. |
| MCP server name | `atto-mcp` (what the agent sees in `serverInfo`) | Renamed. |

## CLI

| Command | What it does |
| --- | --- |
| `atto-mcp init [-o file] [--force]` | Write a starter `atto.config.json` in the current directory and print the MCP client snippet. |
| `atto-mcp proxy [--session id]` | Run the MCP proxy on stdio (this is what your client launches). |
| `atto-mcp proxy --http [-p 4546] [--host 127.0.0.1] [--token-env ATTO_PROXY_TOKEN] [--allow-host h]` | Serve streamable HTTP for remote agents. |
| `atto-mcp ui [-p 4545] [--host 127.0.0.1] [--allow-host h]` | Serve the dashboard (and the approve/reject link pages). Binds to localhost by default. |
| `atto-mcp verify [--anchor file] [--require-anchor]` | Check the hash chain and the anchor; exits 1 if the log was tampered with or truncated. |
| `atto-mcp anchor` | Write the current head to the anchor file and print it. |
| `atto-mcp replay <entryId> --yes` | Re-run a recorded call (real side effects). |
| `atto-mcp undo <entryId> [--yes] [--force]` | Show the undo plan; with `--yes`, undo the call. |
| `atto-mcp alert test [name]` / `atto-mcp alert log` | Send a test alert / show recent alert deliveries. |
| `atto-mcp log [-n 20] [-f] [--json]` | Show or follow recent entries. |
| `atto-mcp seed-demo` | Record sample calls through the demo upstreams. |

All commands take `-c, --config <path>`.

## Notes and limits

- The anchor is only as trustworthy as where it lives: someone who can rewrite both the database and the anchor file can hide changes. Use the webhook or keep a copy elsewhere.
- Approvals live in a separate mutable table; only the outcome is chained.
- Replay is a re-run, not an undo. List calls are not replayable.
- Undo only reverses what it knows about: a configured or hinted inverse tool, or one file snapshot. It doesn't follow side effects inside the upstream (emails sent, money moved), and file snapshots cover single files written by matching tools, not shell commands or directory moves.
- Resource subscriptions, completions, sampling and elicitation are not proxied yet.
- The HTTP downstream has one shared token (no per-agent tokens or OAuth yet).
- Alerts are best effort: if every retry fails, the alert is dropped (and logged as failed); there is no persistent outbox yet. Each process sends its own alerts, so an event is only alerted by a process that has the alerts config.

## Development

```bash
npm test          # vitest: chain, anchor, redaction, rules, proxy (tools, resources, prompts) via in-process fake upstreams, HTTP downstream, replay, undo (inverses, hints, file guard), dashboard API
npm run typecheck
```

The landing page lives in `site/` with its own `package.json` (SvelteKit, Flowbite Svelte, Tailwind CSS, `adapter-static`). It is not in the root `files` list, so it never ships in the npm package.

```bash
cd site && npm install
npm run dev       # http://localhost:5173
npm run build     # static files in site/build/, ready for any static host
```

## Roadmap ideas

- Undo for databases (transaction log / row snapshots) and multi-step undo of a whole session.
- Signed checkpoints for the anchor.
- Per-agent tokens / OAuth for the HTTP downstream.
- Alerts (webhook/email) on blocked or risky calls; team accounts and retention for a hosted version.
