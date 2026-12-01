#!/usr/bin/env node
// Entry point of the MCPB bundle (Smithery, Claude Desktop and other MCPB clients).
// Runs `atto-mcp proxy` on the config the user picked, or `atto-mcp proxy --demo` when none was picked.
import { fileURLToPath } from "node:url";

// Clients may pass an unset optional field as "" or leave the `${user_config.*}` placeholder as is.
const unset = (v) => v === undefined || v.trim() === "" || v.includes("${");
for (const key of ["ATTO_CONFIG", "ATTO_ALERT_SECRET"]) {
  if (unset(process.env[key])) delete process.env[key];
}

const cli = fileURLToPath(new URL("../dist/cli.js", import.meta.url));
const config = process.env.ATTO_CONFIG?.trim();
process.argv = [process.argv[0], cli, "proxy", ...(config ? ["--config", config] : ["--demo"])];
await import("../dist/cli.js");
