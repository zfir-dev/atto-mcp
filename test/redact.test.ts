import { describe, expect, it } from "vitest";
import { containsRedacted, makeRedactor, REDACTED } from "../src/redact.js";

describe("redaction", () => {
  const redact = makeRedactor();

  it("redacts secret-looking keys at any depth, case-insensitively", () => {
    const out = redact({
      city: "Lisbon",
      apiKey: "abc",
      headers: { Authorization: "whatever", "X-Request-Id": "r1" },
      users: [{ name: "maya", password: "hunter2", github_token: "t" }],
      db_password: "p",
    });
    expect(out).toEqual({
      city: "Lisbon",
      apiKey: REDACTED,
      headers: { Authorization: REDACTED, "X-Request-Id": "r1" },
      users: [{ name: "maya", password: REDACTED, github_token: REDACTED }],
      db_password: REDACTED,
    });
  });

  it("does not redact look-alike keys such as max_tokens", () => {
    expect(redact({ max_tokens: 100, tokenizer: "x" })).toEqual({ max_tokens: 100, tokenizer: "x" });
  });

  it("scrubs secret-looking values inside strings", () => {
    const out = redact({ cmd: "curl -H 'Authorization: Bearer abcdefghijklmnop' https://example.com", note: "key sk-live-abcdefghijklmnop1234 here" }) as Record<string, string>;
    expect(out.cmd).not.toContain("abcdefghijklmnop");
    expect(out.note).toBe(`key ${REDACTED} here`);
  });

  it("respects custom keys and can turn value patterns off", () => {
    const custom = makeRedactor({ keys: ["ssn"], patterns: false });
    expect(custom({ ssn: "123", password: "kept", s: "Bearer abcdefghijklmnop" })).toEqual({ ssn: REDACTED, password: "kept", s: "Bearer abcdefghijklmnop" });
  });

  it("does not mutate its input and reports redacted values", () => {
    const input = { token: "x" };
    const out = redact(input);
    expect(input.token).toBe("x");
    expect(containsRedacted(out)).toBe(true);
    expect(containsRedacted({ a: [1, "b"] })).toBe(false);
  });
});
