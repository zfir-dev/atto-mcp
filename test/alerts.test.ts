import { createServer, type IncomingHttpHeaders } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { attachAlerts, formatWebhook, type AlertMessage } from "../src/alerts.js";
import { parseConfig } from "../src/config.js";
import { signLink, verifyLink, approvalLinks } from "../src/links.js";
import { createProxyServer } from "../src/proxy.js";
import { makeRedactor } from "../src/redact.js";
import { AttoStore } from "../src/store.js";
import { startUi } from "../src/ui/server.js";
import { undoEntry } from "../src/undo.js";
import { connectAgent, connectNotesUpstream } from "./helpers.js";

const SECRET = "test-alert-secret-0123456789abcdef-xyz";
const closers: Array<() => unknown> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
  delete process.env.ATTO_TEST_HOOK;
  delete process.env.ATTO_ALERT_SECRET;
});

type Got = { path: string; headers: IncomingHttpHeaders; body: string };

/** Fake webhook receiver; `plan` lists status codes to answer in order (then 200). */
async function receiver(plan: number[] = [], delayMs = 0) {
  const got: Got[] = [];
  const srv = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      got.push({ path: req.url ?? "", headers: req.headers, body });
      setTimeout(() => {
        res.statusCode = plan.shift() ?? 200;
        res.end("ok");
      }, delayMs);
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  closers.push(() => {
    srv.closeAllConnections();
    return new Promise((r) => srv.close(r));
  });
  return { url: `http://127.0.0.1:${(srv.address() as { port: number }).port}`, got };
}

function cfg(alerts: unknown[], extra: Record<string, unknown> = {}) {
  return parseConfig({
    db: ":memory:",
    rules: [{ match: "*delete*", action: "deny" }, { match: "share_*", action: "require-approval" }],
    undo: { inverses: { create_note: { tool: "delete_note", args: { id: "{{result.structuredContent.id}}" } } } },
    publicUrl: "https://atto.example.com",
    alerts,
    upstreams: {},
    ...extra,
  });
}

async function setup(config: ReturnType<typeof cfg>, alertOpts = { backoffMs: 10, timeoutMs: 1000 }) {
  const store = new AttoStore(":memory:");
  const alerts = attachAlerts(store, config, alertOpts);
  const up = await connectNotesUpstream();
  const proxy = createProxyServer({ upstreams: [up.handle], store, redact: makeRedactor(config.redact), rules: config.rules, approvalPollMs: 10, approvalTimeoutMs: config.approvalTimeoutMs });
  const agent = await connectAgent(proxy.server, "lumen-agent");
  closers.push(() => up.handle.close(), () => agent.close(), () => alerts.stop());
  return { store, alerts, agent, up };
}

describe("alerts", () => {
  it("sends blocked and risky alerts in the configured format, url from env", async () => {
    const hook = await receiver();
    process.env.ATTO_TEST_HOOK = `${hook.url}/hooks/T000/B000/secretpart`;
    const config = cfg([{ url: "${ATTO_TEST_HOOK}", format: "slack", events: ["blocked", "risky"], risky: ["*rename*"] }]);
    const { agent, alerts, store } = await setup(config);
    await agent.callTool({ name: "delete_note", arguments: { id: "n1" } });
    await agent.callTool({ name: "rename_note", arguments: { id: "n1", title: "x", token: "tok-should-not-leak" } });
    await agent.callTool({ name: "create_note", arguments: { title: "harmless" } });
    await alerts.flush();
    expect(hook.got).toHaveLength(2);
    expect(hook.got[0].path).toBe("/hooks/T000/B000/secretpart");
    const blocked = JSON.parse(hook.got[0].body);
    expect(blocked.text).toContain("Atto blocked delete_note");
    const risky = hook.got[1].body;
    expect(risky).toContain("Risky action: rename_note");
    expect(risky).not.toContain("tok-should-not-leak");
    expect(store.deliveries().map((d) => [d.alert, d.event, d.ok])).toEqual([
      ["slack-1", "risky", true],
      ["slack-1", "blocked", true],
    ]);
  });

  it("filters by event and server, and alerts on undo", async () => {
    const hook = await receiver();
    const config = cfg([
      { name: "undo-only", url: `${hook.url}/u`, format: "json", events: ["undo"] },
      { name: "other-server", url: `${hook.url}/o`, format: "json", events: ["blocked", "undo"], server: "pinecrest-*" },
    ]);
    const { agent, alerts, store } = await setup(config);
    await agent.callTool({ name: "delete_note", arguments: { id: "n1" } });
    await agent.callTool({ name: "create_note", arguments: { title: "Retro" } });
    const created = store.list()[0];
    await undoEntry({ store, config, entryId: created.id, confirm: true, connect: async () => ({ client: (await connectNotesUpstream()).handle.client, close: async () => {} }) });
    await alerts.flush();
    expect(hook.got.map((g) => g.path)).toEqual(["/u"]);
    const body = JSON.parse(hook.got[0].body);
    expect(body).toMatchObject({ event: "undo", data: { undoOf: created.id } });
  });

  it("retries with backoff and gives up on client errors", async () => {
    const flaky = await receiver([500, 503]);
    const bad = await receiver([404]);
    const config = cfg([
      { name: "flaky", url: flaky.url, format: "json", events: ["blocked"] },
      { name: "bad", url: bad.url, format: "json", events: ["blocked"] },
    ]);
    const { agent, alerts, store } = await setup(config);
    await agent.callTool({ name: "delete_note", arguments: { id: "n1" } });
    await alerts.flush();
    const byName = Object.fromEntries(store.deliveries().map((d) => [d.alert, d]));
    expect(byName.flaky).toMatchObject({ ok: true, attempts: 3, httpStatus: 200 });
    expect(byName.bad).toMatchObject({ ok: false, attempts: 1, httpStatus: 404 });
  });

  it("never blocks the tool call, even when the receiver hangs", async () => {
    const slow = await receiver([], 3000);
    const config = cfg([{ url: slow.url, format: "json", events: ["blocked"] }]);
    const { agent, alerts, store } = await setup(config, { backoffMs: 10, timeoutMs: 200 });
    const t0 = Date.now();
    await agent.callTool({ name: "delete_note", arguments: { id: "n1" } });
    expect(Date.now() - t0).toBeLessThan(150);
    await alerts.flush();
    const [d] = store.deliveries();
    expect(d.ok).toBe(false);
    expect(d.attempts).toBe(4);
  });

  it("does not leak the webhook URL in delivery errors", async () => {
    process.env.ATTO_TEST_HOOK = "http://127.0.0.1:1/hooks/very-secret-path";
    const config = cfg([{ url: "${ATTO_TEST_HOOK}", format: "discord", events: ["blocked"] }]);
    const { agent, alerts, store } = await setup(config, { backoffMs: 1, timeoutMs: 200 });
    await agent.callTool({ name: "delete_note", arguments: { id: "n1" } });
    await alerts.flush();
    const [d] = store.deliveries();
    expect(d.ok).toBe(false);
    expect(d.error ?? "").not.toContain("very-secret-path");
  });

  it("sends approval alerts with signed links; GET only confirms, POST decides once", async () => {
    process.env.ATTO_ALERT_SECRET = SECRET;
    const hook = await receiver();
    const config = cfg([{ url: hook.url, format: "ntfy", events: ["approval_pending", "approval_resolved"] }], { approvalTimeoutMs: 5000 });
    const { agent, alerts, store, up } = await setup(config);
    const ui = await startUi({ store, config, port: 0 });
    closers.push(ui.close);

    const pending = agent.callTool({ name: "share_note", arguments: { id: "n1", email: "maya@example.com" } });
    await expect.poll(() => hook.got.length).toBe(1);
    const actions = String(hook.got[0].headers.actions);
    expect(hook.got[0].headers.title).toBe("Approval needed: share_note");
    const approve = actions.match(/view, Approve, (\S+),/)![1];
    const reject = actions.match(/view, Reject, (\S+),/)![1];
    expect(approve.startsWith("https://atto.example.com/approve?t=")).toBe(true);

    const local = (link: string) => ui.url.replace(/\/$/, "") + new URL(link).pathname + new URL(link).search;
    const get = await fetch(local(approve));
    expect(get.status).toBe(200);
    expect(await get.text()).toContain('<form method="post" action="/approve">');
    expect(store.pendingApprovals()).toHaveLength(1); // GET changed nothing

    const token = new URL(approve).searchParams.get("t")!;
    const post = await fetch(ui.url + "approve", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `t=${token}` });
    expect(post.status).toBe(200);
    expect(await post.text()).toContain("was approved");
    await pending;
    expect(up.shares.size).toBe(1);

    const again = await fetch(ui.url + "approve", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: `t=${new URL(reject).searchParams.get("t")}` });
    expect(again.status).toBe(409); // single use: the reject link is dead too

    await alerts.flush();
    expect(hook.got.map((g) => g.headers.title)).toEqual(["Approval needed: share_note", "share_note: approved"]);
    expect(store.list()[0].status).toBe("ok");
  });

  it("omits links without a secret and reports timeouts as resolved", async () => {
    const hook = await receiver();
    const config = cfg([{ url: hook.url, format: "json", events: ["approval_pending", "approval_resolved"] }], { approvalTimeoutMs: 100 });
    const { agent, alerts } = await setup(config);
    await agent.callTool({ name: "share_note", arguments: { id: "n1", email: "devon@example.com" } });
    await alerts.flush();
    const [p, r] = hook.got.map((g) => JSON.parse(g.body));
    expect(p.links).toBeNull();
    expect(p.lines.join(" ")).toContain("Open the Atto dashboard");
    expect(r).toMatchObject({ event: "approval_resolved", data: { decidedBy: "timeout" } });
  });

  it("rejects expired, tampered and foreign links", () => {
    const t = signLink(SECRET, { a: "id-1", d: "approved", e: Date.now() + 60_000 });
    expect(verifyLink(SECRET, t).ok).toBe(true);
    expect(verifyLink(SECRET, signLink(SECRET, { a: "id-1", d: "approved", e: Date.now() - 1 }))).toMatchObject({ ok: false, reason: expect.stringMatching(/expired/) });
    const [body, sig] = t.split(".");
    const forged = Buffer.from(JSON.stringify({ a: "id-2", d: "approved", e: Date.now() + 60_000 })).toString("base64url");
    expect(verifyLink(SECRET, `${forged}.${sig}`).ok).toBe(false);
    expect(verifyLink("another-secret-0123456789abcdef-abc", t).ok).toBe(false);
    expect(verifyLink(SECRET, body).ok).toBe(false);
    expect(approvalLinks("https://atto.example.com/", SECRET, "id-9", 1).approve).toMatch(/^https:\/\/atto\.example\.com\/approve\?t=/);
  });

  it("formats slack, discord, ntfy and json payloads", () => {
    const msg: AlertMessage = { event: "approval_pending", title: "Approval needed: send_invoice", lines: ["a <b> & c"], links: { approve: "https://x/a", reject: "https://x/r" }, data: { k: 1 } };
    const slack = JSON.parse(formatWebhook("slack", msg).body);
    expect(slack.blocks[1].elements.map((e: { url: string }) => e.url)).toEqual(["https://x/a", "https://x/r"]);
    expect(slack.blocks[0].text.text).toContain("a &lt;b&gt; &amp; c");
    expect(JSON.parse(formatWebhook("discord", msg).body).content).toContain("[Approve](<https://x/a>)");
    const ntfy = formatWebhook("ntfy", msg);
    expect(ntfy.headers.Priority).toBe("high");
    expect(ntfy.headers.Actions).toContain("view, Reject, https://x/r");
    expect(JSON.parse(formatWebhook("json", msg).body)).toMatchObject({ event: "approval_pending", data: { k: 1 } });
  });

  it("alert test sends to every alert and reports results", async () => {
    const hook = await receiver([500, 500, 500, 500]);
    const ok = await receiver();
    const config = cfg([
      { name: "down", url: hook.url, format: "json", events: ["blocked"] },
      { name: "up", url: ok.url, format: "discord", events: ["undo"] },
    ]);
    const store = new AttoStore(":memory:");
    const alerts = attachAlerts(store, config, { backoffMs: 1, timeoutMs: 500 });
    const results = await alerts.test();
    expect(results.map((r) => [r.alert, r.ok, r.attempts])).toEqual([
      ["down", false, 4],
      ["up", true, 1],
    ]);
    expect((await alerts.test("up")).length).toBe(1);
  });
});
