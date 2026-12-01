import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import type { LoadedConfig } from "../config.js";
import { replayEntry, ReplayError, type ReplayOptions } from "../replay.js";
import type { AttoStore } from "../store.js";
import { checkAnchor, readAnchor } from "../anchor.js";
import { planUndo, undoEntry, UndoError } from "../undo.js";

// Works from both src/ui (tests) and dist/ui (built CLI): public/ sits at the package root.
const PUBLIC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "public");

export interface UiOptions {
  store: AttoStore;
  config: LoadedConfig;
  host?: string;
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

export function createUiServer(opts: UiOptions) {
  const { store, config } = opts;
  const indexHtml = () => readFileSync(join(PUBLIC_DIR, "index.html"));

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

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://atto.local");
      const path = url.pathname;
      const host = (req.headers.host ?? "").split(":")[0];
      // DNS-rebinding guard: only answer to the names we are bound to.
      const bound = opts.host ?? "127.0.0.1";
      if (bound !== "0.0.0.0" && !["127.0.0.1", "localhost", "[::1]", bound].includes(host)) {
        return send(res, 421, { error: "Unexpected Host header" });
      }

      if (req.method === "GET" && (path === "/" || path === "/index.html")) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        return res.end(indexHtml());
      }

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
        const ok = store.decideApproval(approvalMatch[1], body.decision);
        return send(res, ok ? 200 : 409, ok ? { ok } : { error: "Already decided or expired." });
      }

      send(res, 404, { error: "Not found" });
    } catch (err) {
      process.stderr.write(`[atto ui] ${(err as Error).stack ?? err}\n`);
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
