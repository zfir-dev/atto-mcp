#!/usr/bin/env node
// Entry point of the Docker image.
// With arguments it runs `atto-mcp <args>` (e.g. `proxy --demo`, `verify`, `log`).
// With none it runs `atto-mcp proxy` over stdio on $ATTO_CONFIG (default /config/atto.config.json) when that file
// exists, and otherwise the built-in demo (state in $ATTO_DEMO_DIR, default /data/demo), so the image lists tools
// without any setup.
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
let args = process.argv.slice(2);

if (args.length === 0) {
  const config = process.env.ATTO_CONFIG?.trim();
  if (config && existsSync(config)) {
    args = ["proxy", "--config", config];
  } else {
    if (config) process.stderr.write(`[atto-mcp] no config at ${config}; starting the built-in demo\n`);
    delete process.env.ATTO_CONFIG;
    args = ["proxy", "--demo"];
  }
}

process.argv = [process.argv[0], cli, ...args];
await import(cli);
