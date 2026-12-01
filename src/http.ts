import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID, timingSafeEqual, createHash } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { createProxyServer, type ProxyOptions } from "./proxy.js";

export interface HttpProxyOptions extends Omit<ProxyOptions, "sessionId"> {
  /** Bearer token agents must send. Required; never logged. */
  token: string;
  host?: string;
  port?: number;
  /** URL path of the MCP endpoint (default /mcp). */
  path?: string;
  /** Extra hostnames accepted in the Host header (e.g. a tunnel hostname). */
  allowedHosts?: string[];
}

const MAX_BODY = 4 * 1024 * 1024;

/** Constant-time comparison that does not leak the token length. */
function tokenMatches(given: string, expected: string): boolean {
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

function jsonError(res: ServerResponse, status: number, message: string, extraHeaders: Record<string, string> = {}) {
  res.writeHead(status, { "content-type": "application/json", ...extraHeaders });
  res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }));
}

async function readBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new Error("body too large");
    chunks.push(c as Buffer);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : undefined;
}

/**
 * Streamable HTTP downstream: remote agents connect to http://host:port/mcp with
 * "Authorization: Bearer <token>". Each MCP session gets its own proxy server (its own
 * Atto session id = the MCP session id); upstream connections are shared.
 */
export function startHttpProxy(opts: HttpProxyOptions): Promise<{ url: string; sessions(): number; close(): Promise<void> }> {
  if (!opts.token || opts.token.length < 16) {
    return Promise.reject(new Error("The HTTP proxy needs a bearer token of at least 16 characters."));
  }
  const host = opts.host ?? "127.0.0.1";
  const path = opts.path ?? "/mcp";
  const allowedHosts = new Set(["127.0.0.1", "localhost", "[::1]", host, ...(opts.allowedHosts ?? [])]);
  const transports = new Map<string, StreamableHTTPServerTransport>();

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://atto.local");
      const hostname = (req.headers.host ?? "").replace(/:\d+$/, "");
      if (host !== "0.0.0.0" && !allowedHosts.has(hostname)) return jsonError(res, 421, "Unexpected Host header");
      if (url.pathname !== path) return jsonError(res, 404, "Not found");

      const auth = req.headers.authorization ?? "";
      const given = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      if (!given || !tokenMatches(given, opts.token)) {
        return jsonError(res, 401, "Missing or invalid bearer token", { "www-authenticate": 'Bearer realm="atto-mcp"' });
      }

      const sessionHeader = req.headers["mcp-session-id"];
      const sessionId = Array.isArray(sessionHeader) ? sessionHeader[0] : sessionHeader;
      const body = req.method === "POST" ? await readBody(req) : undefined;

      let transport = sessionId ? transports.get(sessionId) : undefined;
      if (!transport) {
        if (sessionId) return jsonError(res, 404, "Unknown or expired MCP session");
        if (req.method !== "POST" || !isInitializeRequest(body)) return jsonError(res, 400, "Start a session with an initialize request");
        const t: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (id) => {
            transports.set(id, t);
          },
        });
        t.onclose = () => {
          if (t.sessionId) transports.delete(t.sessionId);
        };
        const { server: mcp } = createProxyServer({ ...opts, sessionId: () => t.sessionId ?? "http-pending" });
        await mcp.connect(t);
        transport = t;
      }
      await transport.handleRequest(req, res, body);
    } catch (err) {
      process.stderr.write(`[atto-mcp http] ${(err as Error).message}\n`);
      if (!res.headersSent) jsonError(res, 400, "Bad request");
    }
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 4546, host, () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : opts.port;
      resolve({
        url: `http://${host === "0.0.0.0" ? "localhost" : host}:${port}${path}`,
        sessions: () => transports.size,
        close: async () => {
          await Promise.all([...transports.values()].map((t) => t.close().catch(() => {})));
          server.closeAllConnections?.();
          await new Promise<void>((r) => server.close(() => r()));
        },
      });
    });
  });
}
