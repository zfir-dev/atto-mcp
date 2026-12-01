import { afterEach, describe, expect, it } from "vitest";
import { parseConfig } from "../src/config.js";
import { AttoStore } from "../src/store.js";
import { startUi } from "../src/ui/server.js";

let close: (() => Promise<void>) | undefined;
afterEach(async () => close?.());

async function start() {
  const store = new AttoStore(":memory:");
  const config = parseConfig({ db: ":memory:", upstreams: {} });
  const e = store.append({ sessionId: "s1", agent: "lumen-agent", server: "tinybank", tool: "get_balance", args: { account: "a" }, status: "ok", durationMs: 3 });
  const ui = await startUi({ store, config, port: 0 });
  close = ui.close;
  return { store, url: ui.url, entry: e };
}

describe("dashboard server", () => {
  it("serves the page and JSON APIs", async () => {
    const { url, entry } = await start();
    expect(await (await fetch(url)).text()).toContain("alpinejs");
    const overview = await (await fetch(url + "api/overview")).json();
    expect(overview.verify.ok).toBe(true);
    const list = await (await fetch(url + "api/entries?tool=get_balance")).json();
    expect(list.entries[0]).toMatchObject({ id: entry.id, chain: "valid" });
    const detail = await (await fetch(url + `api/entries/${entry.id}`)).json();
    expect(detail.entry.tool).toBe("get_balance");
  });

  it("reports why an entry cannot be undone and refuses undo without confirmation", async () => {
    const { url, entry } = await start();
    const detail = await (await fetch(url + `api/entries/${entry.id}`)).json();
    expect(detail.undo).toMatchObject({ ok: false, reason: expect.stringMatching(/No inverse/) });
    const noHeader = await fetch(url + `api/entries/${entry.id}/undo`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"confirm":true}' });
    expect(noHeader.status).toBe(403);
    const refused = await fetch(url + `api/entries/${entry.id}/undo`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-atto-confirm": "undo" },
      body: '{"confirm":true}',
    });
    expect(refused.status).toBe(409);
  });

  it("refuses replay without the confirmation header", async () => {
    const { url, entry } = await start();
    const res = await fetch(url + `api/entries/${entry.id}/replay`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"confirm":true}' });
    expect(res.status).toBe(403);
  });

  it("decides approvals once", async () => {
    const { url, store } = await start();
    const a = store.createApproval({ sessionId: "s1", server: "tinybank", tool: "transfer", args: {} });
    const post = () =>
      fetch(url + `api/approvals/${a.id}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-atto-confirm": "decide" },
        body: JSON.stringify({ decision: "approved" }),
      });
    expect((await post()).status).toBe(200);
    expect((await post()).status).toBe(409);
    expect(store.getApproval(a.id)?.decision).toBe("approved");
  });
});
