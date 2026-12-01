# Releasing atto-mcp

## 1. npm

1. Bump the version in `package.json`, `package-lock.json`, `src/version.ts` both `version` fields in `server.json` and `mcpb/manifest.json` (`test/registry.test.ts` and `test/bundle.test.ts` fail if they drift).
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

## 3. Smithery (MCPB bundle)

Smithery lists local stdio servers as an [MCPB](https://github.com/modelcontextprotocol/mcpb) bundle (`smithery.yaml` is no longer used). The bundle carries its own `dist` and runtime `node_modules`, so it does not depend on what is on npm.

`mcpb/manifest.json` runs `mcpb/server/index.js`, which starts `atto-mcp proxy` with the config file the user picks. The config is optional: left empty, it runs `atto-mcp proxy --demo` (a made-up notes server, state in `~/.atto-mcp/demo`), so Smithery and a fresh install see tools straight away.

Build and check it from a clean checkout of `main`:

```bash
npm ci
npm run bundle         # build, stage, mcpb validate, mcpb pack -> ./atto-mcp.mcpb (gitignored)
npm run bundle:check   # unpack into a temp dir, start it with no settings, print tools/list
```

Publish (needs a Smithery account; the server name is `zfir-dev/atto-mcp`):

```bash
npx -y @smithery/cli@latest auth login
npx -y @smithery/cli@latest mcp publish ./atto-mcp.mcpb -n zfir-dev/atto-mcp
```

Then finish the publishing flow on smithery.ai (server page, description, icon). For a new release, bump the version (step 1), rebuild the bundle and publish it again with the same command.

## 4. Other directories

Glama, PulseMCP and others read the official registry, and Glama also indexes the GitHub repo (`glama.json` lets `zfir` claim the listing). See the submission notes kept outside the repo for the rest.

## 5. Bundle on GitHub releases

The *Release bundle* workflow (`.github/workflows/release-bundle.yml`) builds the MCPB bundle (`npm run bundle` and `npm run bundle:check`) and attaches it to the release as `atto-mcp-<version>.mcpb`. It runs when a release is published; the tag must be `v<version>` matching `package.json`. To rebuild the asset for an existing release, run it from the Actions tab with that tag (it replaces the old file). It never creates releases or tags itself.
