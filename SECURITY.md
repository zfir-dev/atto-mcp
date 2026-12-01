# Security policy

## Supported versions

Only the latest `0.1.x` release of `atto-mcp` gets security fixes. If you are on an older version, update first (`npm install -g atto-mcp@latest`, or `npx atto-mcp@latest`) and check whether the problem is still there.

| Version | Supported |
| ------- | --------- |
| latest 0.1.x | Yes |
| older 0.1.x, 0.0.x | No |

## Reporting a vulnerability

Please report security problems privately. Don't open a public issue or pull request.

1. Go to the [Security tab](https://github.com/zfir-dev/atto-mcp/security) of this repository.
2. Choose **Report a vulnerability**.
3. Describe what you found, the version you tested, and the steps to reproduce it.

If you can't use GitHub for some reason, email **izafirsk@gmail.com** with the same details.

Please don't include real secrets, tokens or personal data in a report. A made-up example is enough.

## What to expect

- **Acknowledgement:** within 3 days.
- **First assessment** (whether we can reproduce it, and how serious it is): within 7 days.
- **Fix or mitigation:** for confirmed issues, we aim to ship one within 30 days, sooner for serious ones. If it will take longer, we will tell you why.
- **Credit:** with your permission, we will credit you in the release notes once a fix is out.

Atto is maintained by one person, so these are goals rather than guarantees.

## What is in scope

Atto sits between an AI agent and its tools, so the most useful reports are about places where it fails to do that job:

- **Audit log integrity.** Ways to edit, remove, reorder or forge log entries without `atto-mcp verify` noticing, including deleting the newest entries or getting around the fingerprint kept outside the log.
- **Approval bypass.** Ways for a tool call to run without the approval or block that the config says it needs, including rules that match the wrong call or can be skipped with crafted arguments.
- **Undo.** Ways to make undo restore or change something it shouldn't, or to run an action the user never approved.
- **Proxy.** Problems in the proxy and the HTTP mode, such as requests that skip the guard, leaking secrets that should be hidden, or access without the right token.
- **Secret hiding.** Secrets that end up in the log, the dashboard or alerts even though redaction is turned on.

## What is out of scope

- Problems that need an attacker who already has full control of the machine, or who can already edit your Atto config file or read your tokens.
- Bugs in the upstream MCP servers or the agent that Atto is placed in front of.
- Vulnerabilities in dependencies that don't affect Atto. Please report those upstream.
- Missing hardening that has no practical attack, and denial of service against your own local setup.
