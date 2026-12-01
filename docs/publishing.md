# Releasing atto-mcp

## 1. npm

1. Bump the version in `package.json`, `package-lock.json`, `src/version.ts` and both `version` fields in `server.json` (`test/registry.test.ts` fails if they drift).
2. Merge to `main`, then from a clean checkout of `main`:

```bash
npm publish        # prepublishOnly runs typecheck, tests and build
npm view atto-mcp@<version> mcpName   # must print io.github.zfir-dev/atto-mcp
```

## 2. Official MCP Registry

The registry only stores `server.json`; it checks that the npm package's `mcpName` matches `server.json`'s `name`, so publish to npm first.

The name is in the `zfir-dev` organization namespace. `mcp-publisher login github` (the device-code flow) can't grant organization namespaces today ([registry#1468](https://github.com/modelcontextprotocol/registry/issues/1468)), so use one of these:

- **GitHub Actions (recommended):** Actions → *Publish to MCP Registry* → *Run workflow* on `main`. It logs in with GitHub OIDC, checks the npm `mcpName`, validates and publishes. No secrets.
- **Locally with a token:** a classic PAT with only the `read:org` scope (you must be an Owner of `zfir-dev`):

```bash
mcp-publisher validate server.json
mcp-publisher login github --token "$GITHUB_PAT"   # read the PAT from a secret store, don't paste it into shell history
mcp-publisher publish server.json
```

Check it's live:

```bash
curl "https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.zfir-dev/atto-mcp"
```

## 3. Other directories

Glama, PulseMCP and others read the official registry, and Glama also indexes the GitHub repo (`glama.json` lets `zfir` claim the listing). See the submission notes kept outside the repo for the rest.
