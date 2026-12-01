import { afterEach, describe, expect, it } from "vitest";
import { SMTPServer } from "smtp-server";
import { attachAlerts } from "../src/alerts.js";
import { parseConfig } from "../src/config.js";
import { emailContent } from "../src/email.js";
import { createProxyServer } from "../src/proxy.js";
import { makeRedactor } from "../src/redact.js";
import { AttoStore } from "../src/store.js";
import { connectAgent, connectNotesUpstream } from "./helpers.js";

const closers: Array<() => unknown> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
  delete process.env.ATTO_TEST_SMTP;
  delete process.env.ATTO_ALERT_SECRET;
});

type Mail = { from: string; to: string[]; raw: string; user?: string };

/** Fake SMTP server that accepts one user/password and keeps every message. */
async function fakeSmtp(user = "lumen", pass = "app-pass-1234") {
  const mails: Mail[] = [];
  const server = new SMTPServer({
    disabledCommands: ["STARTTLS"],
    allowInsecureAuth: true,
    onAuth(auth, _session, cb) {
      if (auth.username === user && auth.password === pass) return cb(null, { user });
      cb(new Error("Invalid username or password"));
    },
    onData(stream, session, cb) {
      let raw = "";
      stream.on("data", (c: Buffer) => (raw += c.toString("utf8")));
      stream.on("end", () => {
        mails.push({
          from: session.envelope.mailFrom ? session.envelope.mailFrom.address : "",
          to: session.envelope.rcptTo.map((r) => r.address),
          raw,
          user: session.user as string | undefined,
        });
        cb();
      });
    },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.server.address() as { port: number }).port;
  closers.push(() => new Promise<void>((r) => server.close(() => r())));
  return { mails, port, url: `smtp://${user}:${pass}@127.0.0.1:${port}` };
}

const config = (extra: Record<string, unknown> = {}) =>
  parseConfig({
    db: ":memory:",
    rules: [{ match: "*delete*", action: "deny" }, { match: "share_*", action: "require-approval" }],
    publicUrl: "https://atto.example.com",
    alerts: [{ name: "inbox", format: "email", from: "Atto <atto@example.com>", to: ["ravi@example.com", "maya@example.com"], smtpUrlEnv: "ATTO_TEST_SMTP", events: ["blocked", "approval_pending"] }],
    upstreams: {},
    ...extra,
  });

/** Decodes quoted-printable soft breaks so assertions can search the body. */
const body = (raw: string) => raw.replace(/=\r?\n/g, "").replace(/=3D/g, "=");

describe("email alerts", () => {
  it("sends a test email through the user's SMTP server with auth", async () => {
    const smtp = await fakeSmtp();
    process.env.ATTO_TEST_SMTP = smtp.url;
    const store = new AttoStore(":memory:");
    const alerts = attachAlerts(store, config(), { backoffMs: 1, timeoutMs: 5000 });
    const [r] = await alerts.test();
    expect(r).toMatchObject({ alert: "inbox", ok: true, attempts: 1 });
    expect(smtp.mails).toHaveLength(1);
    expect(smtp.mails[0]).toMatchObject({ from: "atto@example.com", to: ["ravi@example.com", "maya@example.com"], user: "lumen" });
    expect(smtp.mails[0].raw).toContain("Subject: [Atto] Atto test alert");
    expect(smtp.mails[0].raw).toContain("text/html");
  });

  it("emails approval requests with approve/reject links and blocked actions", async () => {
    const smtp = await fakeSmtp();
    process.env.ATTO_TEST_SMTP = smtp.url;
    process.env.ATTO_ALERT_SECRET = "email-test-secret-0123456789abcdefgh";
    const cfg = config({ approvalTimeoutMs: 200 });
    const store = new AttoStore(":memory:");
    const alerts = attachAlerts(store, cfg, { backoffMs: 1, timeoutMs: 5000 });
    const up = await connectNotesUpstream();
    const proxy = createProxyServer({ upstreams: [up.handle], store, redact: makeRedactor(), rules: cfg.rules, approvalPollMs: 10, approvalTimeoutMs: 200 });
    const agent = await connectAgent(proxy.server, "lumen-agent");
    closers.push(() => agent.close(), () => up.handle.close(), () => alerts.stop());

    await agent.callTool({ name: "share_note", arguments: { id: "n1", email: "devon@example.com", apiKey: "sk-live-abcdefghijklmnop1234" } });
    await agent.callTool({ name: "delete_note", arguments: { id: "n1" } });
    await alerts.flush();
    expect(smtp.mails).toHaveLength(2);
    const approval = body(smtp.mails[0].raw);
    expect(approval).toContain("Subject: [Atto] Approval needed: share_note");
    expect(approval).toMatch(/Approve: https:\/\/atto\.example\.com\/approve\?t=[\w-]+\.[\w-]+/);
    expect(approval).toContain("Reject:  https://atto.example.com/approve?t=");
    expect(approval).not.toContain("sk-live-abcdefghijklmnop1234");
    expect(body(smtp.mails[1].raw)).toContain("Subject: [Atto] Atto blocked delete_note");
  });

  it("logs failures without leaking SMTP credentials and never blocks", async () => {
    const smtp = await fakeSmtp("lumen", "right-pass-9876");
    process.env.ATTO_TEST_SMTP = `smtp://lumen:wrong-pass-5555@127.0.0.1:${smtp.port}`;
    const store = new AttoStore(":memory:");
    const alerts = attachAlerts(store, config(), { backoffMs: 1, timeoutMs: 5000, retries: 1 });
    const [r] = await alerts.test();
    expect(r.ok).toBe(false);
    expect(r.attempts).toBe(2);
    expect(r.error ?? "").not.toContain("wrong-pass-5555");
    expect(store.deliveries()[0].error ?? "").not.toContain("wrong-pass-5555");
    expect(smtp.mails).toHaveLength(0);
  });

  it("explains a missing SMTP setting and validates email alert config", async () => {
    const store = new AttoStore(":memory:");
    const [r] = await attachAlerts(store, config(), { backoffMs: 1, retries: 0 }).test();
    expect(r.error).toContain("$ATTO_TEST_SMTP is not set");
    expect(() => parseConfig({ alerts: [{ format: "email", events: ["undo"] }], upstreams: {} })).toThrow(/from address[\s\S]*to address/);
    expect(() => parseConfig({ alerts: [{ format: "slack", events: ["undo"] }], upstreams: {} })).toThrow(/need a url/);
  });

  it("builds plain text and escaped HTML", () => {
    const c = emailContent({ event: "blocked", title: "Atto blocked <drop_table>", lines: ["a & b"], links: { approve: "https://x/a?t=1", reject: "https://x/r" }, data: {} });
    expect(c.text).toContain("Approve: https://x/a?t=1");
    expect(c.html).toContain("Atto blocked &lt;drop_table&gt;");
    expect(c.html).toContain('href="https://x/a?t=1"');
    expect(c.subject).toBe("[Atto] Atto blocked <drop_table>");
  });
});
