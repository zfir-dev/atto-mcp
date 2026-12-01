import { existsSync, readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createNotesServer } from "../src/demo/notes-server.js";
import { VERSION } from "../src/version.js";

const file = (f: string) => new URL(`../${f}`, import.meta.url);
const manifest = JSON.parse(readFileSync(file("mcpb/manifest.json"), "utf8"));
const pkg = JSON.parse(readFileSync(file("package.json"), "utf8"));

describe("MCPB manifest (Claude Desktop bundle)", () => {
  it("matches the package name, version and licence", () => {
    expect(manifest.manifest_version).toBe("0.3");
    expect(manifest.name).toBe(pkg.name);
    expect(manifest.version).toBe(pkg.version);
    expect(manifest.version).toBe(VERSION);
    expect(manifest.license).toBe(pkg.license);
    expect(manifest.compatibility.runtimes.node).toBe(pkg.engines.node);
  });

  it("starts the bundled entry point and passes optional settings through env", () => {
    expect(manifest.server).toMatchObject({ type: "node", entry_point: "server/index.js" });
    expect(manifest.server.mcp_config.args).toEqual(["${__dirname}/server/index.js"]);
    expect(manifest.server.mcp_config.env).toEqual({
      ATTO_CONFIG: "${user_config.config_file}",
      ATTO_ALERT_SECRET: "${user_config.alert_secret}",
    });
    expect(existsSync(file("mcpb/server/index.js"))).toBe(true);
    expect(existsSync(file(`mcpb/${manifest.icon}`))).toBe(true);
    for (const [key, field] of Object.entries(manifest.user_config) as Array<[string, { required?: boolean }]>) {
      expect(field.required, key).toBe(false);
    }
  });

  it("lists the same tools the demo upstream serves", async () => {
    const server = createNotesServer();
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const client = new Client({ name: "lumen-check", version: "0" });
    await client.connect(b);
    const served = (await client.listTools()).tools.map((t) => t.name).sort();
    await client.close();
    expect(manifest.tools.map((t: { name: string }) => t.name).sort()).toEqual(served);
  });
});
