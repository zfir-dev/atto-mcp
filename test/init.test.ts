import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { clientSnippet, initConfig, InitError, starterConfig } from "../src/init.js";
import { loadConfig } from "../src/config.js";
import { evaluateRules } from "../src/rules.js";
import { makeRedactor, REDACTED } from "../src/redact.js";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "atto-init-"));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

describe("atto-mcp init", () => {
  it("writes a starter config that loads with the real schema", () => {
    const dir = tmp();
    const { path } = initConfig({ dir });
    expect(path).toBe(join(dir, "atto.config.json"));
    const config = loadConfig(path);
    expect(config.dbPath).toBe(join(dir, "atto.db"));
    expect(Object.keys(config.upstreams)).toEqual(["example-notes"]);
    expect(config.upstreams["example-notes"]).toMatchObject({ type: "stdio", command: "npx", env: { NOTES_TOKEN: "${NOTES_TOKEN}" } });
    expect(config.alerts).toEqual([]);
    expect(config.undo.inverses).toEqual({});
    // "//" note keys are kept in the file but ignored by the schema.
    const raw = JSON.parse(readFileSync(path, "utf8"));
    expect(Object.keys(raw).filter((k) => k.startsWith("//")).length).toBeGreaterThanOrEqual(5);
    expect(config).not.toHaveProperty("//");
  });

  it("ships working deny, approval and redaction defaults", () => {
    const config = loadConfig(initConfig({ dir: tmp() }).path);
    expect(evaluateRules(config.rules, "example-notes", "delete_note").action).toBe("deny");
    expect(evaluateRules(config.rules, "example-notes", "send_digest").action).toBe("require-approval");
    expect(evaluateRules(config.rules, "example-notes", "create_note").action).toBe("allow");
    const redact = makeRedactor(config.redact);
    expect(redact({ title: "Groceries", apiKey: "k-made-up-123", password: "hunter2" })).toEqual({ title: "Groceries", apiKey: REDACTED, password: REDACTED });
  });

  it("refuses to overwrite an existing file unless forced", () => {
    const dir = tmp();
    const path = join(dir, "atto.config.json");
    writeFileSync(path, '{"upstreams":{"maple-crm":{"type":"http","url":"https://crm.maple.example.com/mcp"}}}');
    expect(() => initConfig({ dir })).toThrow(InitError);
    expect(() => initConfig({ dir })).toThrow(/already exists; use --force/);
    expect(readFileSync(path, "utf8")).toContain("maple-crm");
    initConfig({ dir, force: true });
    expect(readFileSync(path, "utf8")).toContain("example-notes");
  });

  it("can write to another file name", () => {
    const dir = tmp();
    const { path } = initConfig({ dir, file: "atto.staging.json" });
    expect(path).toBe(join(dir, "atto.staging.json"));
    expect(loadConfig(path).rules).toHaveLength(2);
  });

  it("prints an mcpServers snippet that runs the proxy through npx", () => {
    const dir = tmp();
    const { path, snippet } = initConfig({ dir });
    expect(JSON.parse(snippet)).toEqual({ mcpServers: { "atto-mcp": { command: "npx", args: ["-y", "atto-mcp", "proxy", "--config", path] } } });
    expect(clientSnippet("/home/rowan/atto.config.json")).toContain('"/home/rowan/atto.config.json"');
    expect(JSON.stringify(starterConfig())).not.toMatch(/sk-|ghp_|xox[bp]-/);
  });
});
