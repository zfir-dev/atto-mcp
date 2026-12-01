import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { LoadedConfig } from "../config.js";
import { replayEntry, ReplayError, type ReplayOptions } from "../replay.js";
import type { AttoStore } from "../store.js";
import { checkAnchor, readAnchor } from "../anchor.js";
import { planUndo, undoEntry, UndoError } from "../undo.js";
import { linkSecret, verifyLink } from "../links.js";

// Works from both src/ui (tests) and dist/ui (built CLI): public/ sits at the package root.
const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "public");

export interface UiOptions {
  store: AttoStore;
  config: LoadedConfig;
  host?: string;
  /** Extra Host header names to answer to (e.g. a tunnel hostname). The publicUrl host is always allowed. */
  allowedHosts?: string[];
  port?: number;
  connect?: ReplayOptions["connect"];
}

const MAX_BODY = 64 * 1024;

function send(res: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(text);
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new Error("body too large");
    chunks.push(chunk as Buffer);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function page(res: ServerResponse, status: number, title: string, body: string) {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "referrer-policy": "no-referrer",
    "x-frame-options": "DENY",
    "content-security-policy": "default-src 'none'; style-src https://cdn.jsdelivr.net; form-action 'self'; frame-ancestors 'none'",
  });
  res.end(`<!doctype html><html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Atto (atto-mcp)</title><link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@picocss/pico@2/css/pico.min.css"></head>
<body><main class="container"><article><header><strong>Atto</strong></header><h3>${esc(title)}</h3>${body}</article></main></body></html>`);
}

async function readText(req: IncomingMessage): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 16 * 1024) throw new Error("body too large");
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function createUiServer(opts: UiOptions) {
  const { store, config } = opts;
  const indexHtml = () => readFileSync(join(PUBLIC_DIR, "index.html"));
  const allowedHosts = new Set(["127.0.0.1", "localhost", "[::1]", opts.host ?? "127.0.0.1", new URL(config.publicUrl).hostname, ...(opts.allowedHosts ?? [])]);

  /**
   * State-changing requests must be same-origin JSON with an explicit confirmation header.
   * Browsers cannot send a custom header cross-site without a CORS preflight, which we never allow.
   */
  function guardMutation(req: IncomingMessage, res: ServerResponse, expected: string): boolean {
    const ct = req.headers["content-type"] ?? "";
    if (!ct.startsWith("application/json") || req.headers["x-atto-confirm"] !== expected) {
      send(res, 403, { error: `Missing confirmation. Send JSON with header X-Atto-Confirm: ${expected}.` });
      return false;
    }
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) {
      send(res, 403, { error: "Cross-origin request refused." });
      return false;
    }
    return true;
  }

  /** Approve/reject links from alerts: GET shows a confirm page (no side effects), POST acts. */
  async function handleApproveLink(req: IncomingMessage, res: ServerResponse, url: URL) {
    const secret = linkSecret(config.alertSecretEnv);
    let token = url.searchParams.get("t") ?? "";
    if (req.method === "POST") {
      const raw = await readText(req);
      token = new URLSearchParams(raw).get("t") ?? "";
    } else if (req.method !== "GET") {
      return page(res, 405, "Not allowed", "<p>Use the link from your alert.</p>");
    }
    if (!secret) return page(res, 503, "Links are off", `<p>Approve/reject links need <code>${esc(config.alertSecretEnv)}</code> set for the dashboard too.</p>`);
    const v = verifyLink(secret, token);
    if (!v.ok) return page(res, 400, "Link not valid", `<p>${esc(v.reason)}</p><p>You can still decide in the dashboard.</p>`);
    const approval = store.getApproval(v.payload.a);
    if (!approval) return page(res, 404, "Not found", "<p>This approval no longer exists.</p>");
    const verb = v.payload.d === "approved" ? "Approve" : "Reject";
    if (approval.decision) {
      return page(res, 409, "Already decided", `<p><strong>${esc(approval.tool)}</strong> was already ${esc(approval.decision)}${approval.decidedBy ? ` (${esc(approval.decidedBy)})` : ""}. This link can't be used again.</p>`);
    }
    if (req.method === "GET") {
      return page(
        res,
        200,
        `${verb} ${approval.tool}?`,
        `<p><strong>${esc(approval.agent ?? "An agent")}</strong> wants to run <code>${esc(approval.server)}/${esc(approval.tool)}</code> with:</p>
<pre><code>${esc(JSON.stringify(approval.args, null, 2))}</code></pre>
<form method="post" action="/approve">
  <input type="hidden" name="t" value="${esc(token)}">
  <button type="submit"${v.payload.d === "rejected" ? ' class="secondary"' : ""}>${verb}</button>
</form>
<p><small>Nothing happens until you press the button. The link works once and expires ${esc(new Date(v.payload.e).toISOString().replace("T", " ").slice(0, 16))} UTC.</small></p>`,
      );
    }
    const ok = store.decideApproval(approval.id, v.payload.d, "link");
    if (!ok) return page(res, 409, "Already decided", "<p>Someone decided this a moment ago.</p>");
    return page(res, 200, v.payload.d === "approved" ? "Approved" : "Rejected", `<p><code>${esc(approval.server)}/${esc(approval.tool)}</code> was ${esc(v.payload.d)}. You can close this page.</p>`);
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://atto.local");
      const path = url.pathname;
      const host = (req.headers.host ?? "").replace(/:\d+$/, "");
      // DNS-rebinding guard: only answer to the names we are bound to (plus publicUrl / --allow-host).
      const bound = opts.host ?? "127.0.0.1";
      if (bound !== "0.0.0.0" && !allowedHosts.has(host)) {
        return send(res, 421, { error: "Unexpected Host header" });
      }

      if (req.method === "GET" && (path === "/" || path === "/index.html")) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        return res.end(indexHtml());
      }

      if (path === "/approve") return handleApproveLink(req, res, url);

      if (req.method === "GET" && path === "/api/overview") {
        const verify = store.verify();
        return send(res, 200, {
          verify,
          anchor: checkAnchor(store, config.anchorPath ? readAnchor(config.anchorPath) : undefined),
          facets: store.facets(),
          sessions: store.sessions(),
          pendingApprovals: store.pendingApprovals(),
          upstreams: Object.keys(config.upstreams),
          rules: config.rules,
        });
      }

      if (req.method === "GET" && path === "/api/entries") {
        const q = url.searchParams;
        const entries = store.list({
          kind: q.get("kind") || undefined,
          tool: q.get("tool") || undefined,
          server: q.get("server") || undefined,
          status: q.get("status") || undefined,
          sessionId: q.get("session") || undefined,
          q: q.get("q") || undefined,
          limit: Number(q.get("limit") ?? 200),
          offset: Number(q.get("offset") ?? 0),
        });
        const verify = store.verify();
        return send(res, 200, { entries: entries.map((e) => ({ ...e, chain: store.chainStatus(e, verify) })) });
      }

      const entryMatch = path.match(/^\/api\/entries\/([0-9a-f-]{36})$/);
      if (req.method === "GET" && entryMatch) {
        const entry = store.get(entryMatch[1]);
        if (!entry) return send(res, 404, { error: "Not found" });
        const verify = store.verify();
        const replays = store.replaysOf(entry.id);
        return send(res, 200, {
          entry: { ...entry, chain: store.chainStatus(entry, verify) },
          replays,
          verify,
          undo: planUndo(store, config, entry),
          undoneBy: store.undoneBy(entry.id)?.id ?? null,
        });
      }

      const replayMatch = path.match(/^\/api\/entries\/([0-9a-f-]{36})\/replay$/);
      if (req.method === "POST" && replayMatch) {
        if (!guardMutation(req, res, "replay")) return;
        const body = await readJson(req);
        if (body.confirm !== true) return send(res, 400, { error: "Replay must be confirmed." });
        try {
          const entry = await replayEntry({ store, config, entryId: replayMatch[1], confirm: true, connect: opts.connect });
          return send(res, 200, { entry });
        } catch (err) {
          if (err instanceof ReplayError) return send(res, 409, { error: err.message });
          throw err;
        }
      }

      const undoMatch = path.match(/^\/api\/entries\/([0-9a-f-]{36})\/undo$/);
      if (req.method === "POST" && undoMatch) {
        if (!guardMutation(req, res, "undo")) return;
        const body = await readJson(req);
        if (body.confirm !== true) return send(res, 400, { error: "Undo must be confirmed." });
        try {
          const entry = await undoEntry({ store, config, entryId: undoMatch[1], confirm: true, force: body.force === true, connect: opts.connect });
          return send(res, entry.status === "ok" ? 200 : 502, entry.status === "ok" ? { entry } : { entry, error: entry.error ?? "The undo call failed." });
        } catch (err) {
          if (err instanceof UndoError) return send(res, 409, { error: err.message });
          throw err;
        }
      }

      const approvalMatch = path.match(/^\/api\/approvals\/([0-9a-f-]{36})$/);
      if (req.method === "POST" && approvalMatch) {
        if (!guardMutation(req, res, "decide")) return;
        const body = await readJson(req);
        if (body.decision !== "approved" && body.decision !== "rejected") return send(res, 400, { error: "decision must be approved or rejected" });
        const ok = store.decideApproval(approvalMatch[1], body.decision, "dashboard");
        return send(res, ok ? 200 : 409, ok ? { ok } : { error: "Already decided or expired." });
      }

      send(res, 404, { error: "Not found" });
    } catch (err) {
      process.stderr.write(`[atto-mcp ui] ${(err as Error).stack ?? err}\n`);
      send(res, 500, { error: "Internal error" });
    }
  });

  return server;
}

export function startUi(opts: UiOptions): Promise<{ url: string; close(): Promise<void> }> {
  const server = createUiServer(opts);
  const host = opts.host ?? "127.0.0.1";
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 4545, host, () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : opts.port;
      resolve({
        url: `http://${host === "0.0.0.0" ? "localhost" : host}:${port}/`,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}
