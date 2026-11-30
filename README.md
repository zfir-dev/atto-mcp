# Atto

**Atto is like a security camera with a rewind button for your AI agent.**

AI agents get work done by using tools: create a note, write a file, delete a row. Atto sits in the middle, between your agent and its tools. It:

- **writes down every action** in a log that can't be quietly edited,
- **blocks risky actions**, or **holds them until you approve**,
- and lets you **undo** what the agent did.

Undo is the rewind button:

- The agent created a note → undo deletes it.
- The agent overwrote a file → undo puts back the old version (Atto saved a copy first).

You tell Atto once what the opposite of each tool is. Some things can't be undone, like an email that was sent or money that was moved, and Atto tells you so instead of pretending.

Undo is always done by a person. Block rules are for the agent, so they never stop you from undoing something.

## Why

Agents are useful because they can change real things. That's also what makes them scary: when something goes wrong, you want to know exactly what happened and put it back. Atto gives you a clear record, a way to stop the dangerous stuff before it happens, and a way to reverse the rest.

## Quick start

You need Node.js 22.13 or newer.

```bash
npm install
npm run build
npm link        # optional: lets you type `atto` instead of `node dist/cli.js`

# try it with the made-up demo tools
node dist/cli.js -c examples/atto.config.json seed-demo   # records some sample agent actions
node dist/cli.js -c examples/atto.config.json ui          # open http://127.0.0.1:4545
```

To use it with your own agent, point the agent at Atto instead of at its tools. For Claude Desktop or Cursor:

```json
{
  "mcpServers": {
    "atto": {
      "command": "node",
      "args": ["/path/to/atto/dist/cli.js", "proxy", "--config", "/path/to/atto.config.json"]
    }
  }
}
```

The agent still sees the same tools. It just goes through Atto now.

## A simple config

`atto.config.json`:

```json
{
  "db": "./atto.db",
  "upstreams": {
    "notes": { "type": "stdio", "command": "node", "args": ["./acme-notes-server.js"] },
    "files": { "type": "stdio", "command": "node", "args": ["./sandbox-files-server.js"] }
  },
  "rules": [
    { "match": "*delete*", "action": "deny" },
    { "match": "send_*", "action": "require-approval" }
  ],
  "undo": {
    "inverses": {
      "create_note": { "tool": "delete_note", "args": { "id": "{{result.structuredContent.id}}" } }
    },
    "fileGuard": { "roots": ["./workspace"] }
  }
}
```

- `upstreams` are the tools your agent uses (MCP servers).
- `rules` say what to block or hold for approval.
- `undo` says what the opposite of each tool is, and which folder's files to keep copies of.

## Blocking and approval

- `"action": "deny"`: the agent's action is stopped and logged as **blocked**. It never reaches the tool.
- `"action": "require-approval"`: the action waits until you click **Approve** or **Reject** in the dashboard. If nobody answers in time, it is stopped.

`match` is a name pattern, so `*delete*` covers `delete_note`, `bulk_delete_rows` and so on.

## Undo

```bash
atto undo <entry-id>          # shows what undo would do
atto undo <entry-id> --yes    # does it
```

Or click **Undo** on an action in the dashboard and confirm.

There are two kinds of undo:

- **Opposite tool.** You tell Atto that the opposite of `create_note` is `delete_note`, and where to find the note's id. Undo calls `delete_note` for you.
- **File copy.** For tools that write files, Atto saves the file before the agent changes it. Undo puts the old version back, or removes the file if the agent created it. This only works inside the folders you list.

Some important details:

- **Block rules never stop undo.** Rules control the agent; undo is you. With `deny *delete*` in place, you can still undo a `create_note`, even though that means calling `delete_note`.
- Each action can only be undone once, and the undo shows up in the log, linked to the original.
- Atto refuses to undo when it can't do it properly: no opposite was set up, the details it needs were hidden in the log (like a password), the action was blocked or failed, or the file has changed again since. It tells you which.
- Things outside Atto's reach (a sent email, a payment) can't be undone.

## Checking the log

```bash
atto log -f      # watch actions as they happen
atto verify      # check nothing in the log was edited or deleted
atto ui          # browse everything in the dashboard
```

Every entry is linked to the one before it with a fingerprint (a hash), so changing or removing an entry breaks the chain and `atto verify` points at it. Atto also keeps a copy of the latest fingerprint outside the log, so deleting the newest entries is caught too.

## More

- [docs/reference.md](docs/reference.md): every config option, the HTTP mode for remote agents, secret hiding, replay, the full CLI, and the limits.
- `npm test` runs the test suite.
