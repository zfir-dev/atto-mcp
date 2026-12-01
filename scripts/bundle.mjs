#!/usr/bin/env node
// Builds atto-mcp.mcpb: dist + production node_modules + mcpb/manifest.json, packed with the MCPB CLI.
import { cpSync, mkdirSync, rmSync, statSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";

const MCPB = "@anthropic-ai/mcpb@2.1.2";
const root = resolve(import.meta.dirname, "..");
const stage = join(root, ".mcpb-stage");
const out = join(root, "atto-mcp.mcpb");

const run = (cmd, args, cwd = root) => {
  const r = spawnSync(cmd, args, { cwd, stdio: "inherit", shell: process.platform === "win32" });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed (${r.status ?? r.signal})`);
};

run("npm", ["run", "build"]);
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage);
for (const [from, to] of [
  ["dist", "dist"],
  ["public", "public"],
  ["package.json", "package.json"],
  ["package-lock.json", "package-lock.json"],
  ["LICENSE", "LICENSE"],
  ["README.md", "README.md"],
  ["mcpb/manifest.json", "manifest.json"],
  ["mcpb/icon.png", "icon.png"],
  ["mcpb/server", "server"],
]) {
  cpSync(join(root, from), join(stage, to), { recursive: true });
}
// Only runtime dependencies go in the bundle.
run("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], stage);
rmSync(join(stage, "package-lock.json"));
run("npx", ["-y", MCPB, "validate", join(stage, "manifest.json")]);
rmSync(out, { force: true });
run("npx", ["-y", MCPB, "pack", stage, out]);
console.log(`\n${out} (${(statSync(out).size / 1024 / 1024).toFixed(2)} MB)`);
