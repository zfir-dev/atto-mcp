import { describe, expect, it } from "vitest";
import { evaluateRules, globToRegExp, type Rule } from "../src/rules.js";

describe("rules", () => {
  const rules: Rule[] = [
    { match: "*delete*", action: "deny" },
    { match: "send_*", action: "require-approval" },
    { match: "*", action: "require-approval", server: "prod-*" },
    { match: "drop_table", action: "deny", server: "prod-db" },
  ];

  it("matches globs case-insensitively and escapes regex characters", () => {
    expect(globToRegExp("*delete*").test("bulk_DELETE_rows")).toBe(true);
    expect(globToRegExp("a.b").test("axb")).toBe(false);
    expect(globToRegExp("get_?").test("get_x")).toBe(true);
  });

  it("allows calls that match nothing", () => {
    expect(evaluateRules(rules, "notes", "list_notes")).toEqual({ action: "allow" });
  });

  it("denies, requires approval, and scopes by server", () => {
    expect(evaluateRules(rules, "notes", "delete_note").action).toBe("deny");
    expect(evaluateRules(rules, "mail", "send_email").action).toBe("require-approval");
    expect(evaluateRules(rules, "prod-api", "get_user").action).toBe("require-approval");
    expect(evaluateRules(rules, "dev-db", "drop_table").action).toBe("allow");
  });

  it("lets deny win over require-approval", () => {
    const d = evaluateRules(rules, "prod-db", "drop_table");
    expect(d).toMatchObject({ action: "deny", rule: { match: "drop_table" } });
  });
});

describe("rule kinds", () => {
  it("applies rules to tools by default and to other kinds only when asked", () => {
    const r: Rule[] = [{ match: "*secret*", action: "deny" }, { match: "docs://private/*", action: "deny", kind: "resource" }, { match: "*", action: "require-approval", kind: "any", server: "prod" }];
    expect(evaluateRules(r, "docs", "docs://secret", "resource").action).toBe("allow");
    expect(evaluateRules(r, "docs", "docs://private/x", "resource").action).toBe("deny");
    expect(evaluateRules(r, "prod", "onboard", "prompt").action).toBe("require-approval");
  });
});
