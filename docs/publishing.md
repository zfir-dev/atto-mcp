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

## 3. Claude Desktop bundle (MCPB)

`atto-mcp.mcpb` is an [MCPB](https://github.com/modelcontextprotocol/mcpb) bundle: Claude Desktop (and other MCPB clients) install it in one click, with no Node.js setup or JSON editing. It carries its own `dist` and runtime `node_modules`, so it does not depend on what is on npm. Users download it from the [GitHub releases](https://github.com/zfir-dev/atto-mcp/releases) page.

`mcpb/manifest.json` runs `mcpb/server/index.js`, which starts `atto-mcp proxy` with the config file the user picks. The config is optional: left empty, it runs `atto-mcp proxy --demo` (a made-up notes server, state in `~/.atto-mcp/demo`), so a fresh install sees tools straight away.

Build and check it from a clean checkout of `main`:

```bash
npm ci
npm run bundle         # build, stage, mcpb validate, mcpb pack -> ./atto-mcp.mcpb (gitignored)
npm run bundle:check   # unpack into a temp dir, start it with no settings, print tools/list
```

To try it locally, open `atto-mcp.mcpb` with Claude Desktop (or drag it onto *Settings → Extensions*). For a new release, bump the version (step 1), rebuild the bundle and attach it to the GitHub release.

## 4. Other directories

Glama, PulseMCP and others read the official registry, and Glama also indexes the GitHub repo (`glama.json` lets `zfir` claim the listing). See the submission notes kept outside the repo for the rest.

## 5. Bundle on GitHub releases

The *Release bundle* workflow (`.github/workflows/release-bundle.yml`) builds the MCPB bundle (`npm run bundle` and `npm run bundle:check`) and attaches it to the release as `atto-mcp-<version>.mcpb`. It runs when a release is published; the tag must be `v<version>` matching `package.json`. To rebuild the asset for an existing release, run it from the Actions tab with that tag (it replaces the old file). It never creates releases or tags itself.

## 6. Docker image and Docker MCP Catalog

The root `Dockerfile` builds a stdio image (`node:22-slim`, multi-stage, runs as `node`). Its entry point is `docker/entrypoint.mjs`: with arguments it runs `atto-mcp <args>`; with none it runs `atto-mcp proxy` on `$ATTO_CONFIG` (default `/config/atto.config.json`) when that file exists, and the built-in demo otherwise (`$ATTO_DEMO_DIR`, default `/data/demo`). That way the catalog's tool listing works with no setup. The landing page in `site/` is deployed separately and does not use this file.

Smoke test it:

```bash
docker build -t atto-mcp:dev .
docker run -i --rm atto-mcp:dev   # then send initialize + tools/list on stdin: 6 demo tools
```

For the [Docker MCP Catalog](https://github.com/docker/mcp-registry), Docker builds and hosts the image itself (`mcp/atto-mcp`) from this Dockerfile at a pinned commit. The entry is a `servers/atto-mcp/server.yaml` in a PR to `docker/mcp-registry` with `source.commit` set to the full SHA of a `main` commit that has the Dockerfile. When the Dockerfile changes, open a follow-up PR there that bumps the commit.
