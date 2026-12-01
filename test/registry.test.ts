import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { VERSION } from "../src/version.js";

const read = (f: string) => JSON.parse(readFileSync(new URL(`../${f}`, import.meta.url), "utf8"));
const pkg = read("package.json");
const server = read("server.json");

describe("MCP Registry metadata", () => {
  it("server.json name matches package.json mcpName (registry ownership check)", () => {
    expect(server.name).toBe("io.github.zfir-dev/atto-mcp");
    expect(pkg.mcpName).toBe(server.name);
  });

  it("versions stay in sync across package.json, server.json and the CLI", () => {
    expect(server.version).toBe(pkg.version);
    expect(server.packages[0].version).toBe(pkg.version);
    expect(VERSION).toBe(pkg.version);
  });

  it("describes the npm stdio package the way clients should run it", () => {
    const p = server.packages[0];
    expect(p).toMatchObject({ registryType: "npm", identifier: pkg.name, transport: { type: "stdio" } });
    expect(p.packageArguments.map((a: { value?: string; name?: string }) => a.value ?? a.name)).toEqual(["proxy", "--config"]);
    expect(server.description.length).toBeLessThanOrEqual(100);
    for (const env of p.environmentVariables) expect(env.name).toMatch(/^ATTO_/);
  });
});
