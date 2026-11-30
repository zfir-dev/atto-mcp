import { randomUUID } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ListToolsRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  type CallToolResult,
  type Prompt,
  type Resource,
  type ServerCapabilities,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import type { Redactor } from "./redact.js";
import { evaluateRules, type Rule } from "./rules.js";
import type { AttoStore, Entry, EntryKind, EntryStatus } from "./store.js";
import type { UpstreamHandle } from "./upstreams.js";
import { VERSION } from "./version.js";

export interface ProxyOptions {
  upstreams: UpstreamHandle[];
  store: AttoStore;
  redact: Redactor;
  rules?: Rule[];
  toolPrefix?: "auto" | "always" | "never";
  /** Defaults to a fresh UUID per proxy. A function is evaluated per entry (HTTP sessions get their id late). */
  sessionId?: string | (() => string);
  /** Defaults to the connected MCP client's name. */
  agent?: string;
  approvalTimeoutMs?: number;
  approvalPollMs?: number;
  /** Record list calls for resources and prompts (default true). */
  logLists?: boolean;
  /** Results larger than this many bytes of JSON are stored truncated (default 64 KiB). */
  maxStoredResultBytes?: number;
  onEntry?: (entry: Entry) => void;
  /**
   * Called before a tool call reaches the upstream (after rules allowed it).
   * May return a callback that receives the logged entry (used by the file guard).
   */
  beforeTool?: (ctx: { server: string; tool: string; args: Record<string, unknown> }) => ((entry: Entry) => void) | void;
}

interface Route<T> {
  upstream: UpstreamHandle;
  item: T;
}

export const PREFIX_SEPARATOR = "__";

/** Thrown inside a gated call when a rule stops it; carries the agent-facing message. */
class Stopped extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const textResult = (text: string): CallToolResult => ({ isError: true, content: [{ type: "text", text }] });

/** Keeps stored results bounded; the agent still receives the full result. */
export function boundResult(result: unknown, maxBytes: number): unknown {
  if (result === undefined || result === null) return null;
  const json = JSON.stringify(result);
  const bytes = Buffer.byteLength(json);
  if (bytes <= maxBytes) return result;
  return { truncated: true, bytes, preview: json.slice(0, Math.min(2048, maxBytes)) };
}

const caps = (u: UpstreamHandle): ServerCapabilities => u.client.getServerCapabilities() ?? {};

export function createProxyServer(opts: ProxyOptions) {
  const fixedSession = typeof opts.sessionId === "string" ? opts.sessionId : randomUUID();
  const currentSession = () => (typeof opts.sessionId === "function" ? opts.sessionId() : fixedSession);
  const rules = opts.rules ?? [];
  const approvalTimeoutMs = opts.approvalTimeoutMs ?? 120_000;
  const approvalPollMs = opts.approvalPollMs ?? 500;
  const logLists = opts.logLists ?? true;
  const maxBytes = opts.maxStoredResultBytes ?? 64 * 1024;
  const prefixMode = opts.toolPrefix ?? "auto";
  const usePrefix = prefixMode === "always" || (prefixMode === "auto" && opts.upstreams.length > 1);
  const exposedName = (upstream: UpstreamHandle, name: string) => (usePrefix ? `${upstream.name}${PREFIX_SEPARATOR}${name}` : name);

  const withResources = opts.upstreams.filter((u) => caps(u).resources);
  const withPrompts = opts.upstreams.filter((u) => caps(u).prompts);

  const capabilities: ServerCapabilities = { tools: {} };
  if (withResources.length) capabilities.resources = {};
  if (withPrompts.length) capabilities.prompts = {};
  const server = new Server({ name: "atto-mcp", version: VERSION }, { capabilities });

  let toolRoutes = new Map<string, Route<Tool>>();
  let promptRoutes = new Map<string, Route<Prompt>>();
  const resourceRoutes = new Map<string, UpstreamHandle>();

  const agentName = () => opts.agent ?? server.getClientVersion()?.name ?? "unknown-agent";

  /** Paginates an upstream list method. */
  async function collect<T>(fetchPage: (cursor?: string) => Promise<{ nextCursor?: string } & Record<string, unknown>>, key: string): Promise<T[]> {
    const out: T[] = [];
    let cursor: string | undefined;
    do {
      const page = await fetchPage(cursor);
      out.push(...((page[key] as T[]) ?? []));
      cursor = page.nextCursor;
    } while (cursor);
    return out;
  }

  async function refreshTools() {
    const next = new Map<string, Route<Tool>>();
    for (const upstream of opts.upstreams) {
      const tools = await collect<Tool>((cursor) => upstream.client.listTools(cursor ? { cursor } : undefined), "tools");
      for (const tool of tools) {
        const name = exposedName(upstream, tool.name);
        if (next.has(name)) {
          process.stderr.write(`[atto-mcp] duplicate tool name "${name}" from "${upstream.name}" ignored; set "toolPrefix": "always"\n`);
          continue;
        }
        next.set(name, { upstream, item: tool });
      }
    }
    toolRoutes = next;
    return next;
  }

  async function refreshPrompts() {
    const next = new Map<string, Route<Prompt>>();
    for (const upstream of withPrompts) {
      const prompts = await collect<Prompt>((cursor) => upstream.client.listPrompts(cursor ? { cursor } : undefined), "prompts");
      for (const prompt of prompts) {
        const name = exposedName(upstream, prompt.name);
        if (!next.has(name)) next.set(name, { upstream, item: prompt });
      }
    }
    promptRoutes = next;
    return next;
  }

  async function listResources() {
    const all: Resource[] = [];
    for (const upstream of withResources) {
      const resources = await collect<Resource>((cursor) => upstream.client.listResources(cursor ? { cursor } : undefined), "resources");
      for (const r of resources) {
        if (!resourceRoutes.has(r.uri)) resourceRoutes.set(r.uri, upstream);
        all.push(r);
      }
    }
    return all;
  }

  /**
   * Runs one upstream call with rules, approval, timing, redaction and logging.
   * `target` is what rules match on (tool name, resource URI, prompt name).
   */
  async function gated<T>(p: {
    kind: EntryKind;
    /** Upstream name; "*" for list calls that span several upstreams. */
    server: string;
    target: string;
    args: unknown;
    run: () => Promise<T>;
    isError?: (r: T) => boolean;
    applyRules?: boolean;
    beforeRun?: () => ((entry: Entry) => void) | void;
  }): Promise<T> {
    const sessionId = currentSession();
    const agent = agentName();
    const safeArgs = opts.redact(p.args ?? {});
    const started = performance.now();
    const record = (status: EntryStatus, extra: { result?: unknown; error?: string }) => {
      const entry = opts.store.append({
        kind: p.kind,
        sessionId,
        agent,
        server: p.server,
        tool: p.target,
        args: safeArgs,
        result: extra.result === undefined ? null : boundResult(opts.redact(extra.result), maxBytes),
        error: extra.error ? String(opts.redact(extra.error)) : null,
        status,
        durationMs: performance.now() - started,
      });
      opts.onEntry?.(entry);
      return entry;
    };

    if (p.applyRules !== false) {
      const decision = evaluateRules(rules, p.server, p.target, p.kind);
      if (decision.action === "deny") {
        const why = decision.rule.reason ?? `matches deny rule "${decision.rule.match}"`;
        record("blocked", { error: `Blocked by Atto: ${why}` });
        throw new Stopped(`Atto blocked this ${p.kind === "tool" ? "call to" : `${p.kind}`} ${p.target}: ${why}.`);
      }
      if (decision.action === "require-approval") {
        const approval = opts.store.createApproval({ sessionId, agent, server: p.server, tool: p.target, args: safeArgs });
        process.stderr.write(`[atto-mcp] ${p.target} is waiting for approval in the dashboard (id ${approval.id})\n`);
        const deadline = Date.now() + approvalTimeoutMs;
        let outcome = opts.store.getApproval(approval.id)?.decision ?? null;
        while (!outcome && Date.now() < deadline) {
          await sleep(approvalPollMs);
          outcome = opts.store.getApproval(approval.id)?.decision ?? null;
        }
        if (!outcome) {
          // Close the request so a late click in the dashboard has no effect.
          opts.store.decideApproval(approval.id, "rejected", "timeout");
          record("timeout", { error: `No approval within ${Math.round(approvalTimeoutMs / 1000)}s` });
          throw new Stopped(`Atto: ${p.target} needs approval and nobody approved it in time.`);
        }
        if (outcome === "rejected") {
          record("rejected", { error: "Rejected in the Atto dashboard" });
          throw new Stopped(`Atto: a human rejected this call to ${p.target}.`);
        }
      }
    }

    let after: ((entry: Entry) => void) | void = undefined;
    try {
      after = p.beforeRun?.();
    } catch (err) {
      process.stderr.write(`[atto-mcp] before-call hook failed: ${(err as Error).message}\n`);
    }
    const finish = (entry: Entry) => {
      try {
        after?.(entry);
      } catch (err) {
        process.stderr.write(`[atto-mcp] after-call hook failed: ${(err as Error).message}\n`);
      }
    };
    try {
      const result = await p.run();
      finish(record(p.isError?.(result) ? "error" : "ok", { result }));
      return result;
    } catch (err) {
      finish(record("error", { error: (err as Error).message ?? String(err) }));
      throw err;
    }
  }

  /** For non-tool requests a stop becomes a JSON-RPC error (there is no isError result shape). */
  const asRpcError = (err: unknown): never => {
    if (err instanceof Stopped) throw new McpError(ErrorCode.InvalidRequest, err.message);
    throw err;
  };

  // ---- tools ----

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const current = await refreshTools();
    return { tools: [...current].map(([name, { item }]) => ({ ...item, name })) };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    const route = toolRoutes.get(name) ?? (await refreshTools()).get(name);
    if (!route) throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${name}`);
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    try {
      return await gated({
        kind: "tool",
        server: route.upstream.name,
        target: route.item.name,
        args,
        run: async () => (await route.upstream.client.callTool({ name: route.item.name, arguments: args })) as CallToolResult,
        isError: (r) => !!r.isError,
        beforeRun: opts.beforeTool ? () => opts.beforeTool!({ server: route.upstream.name, tool: route.item.name, args }) : undefined,
      });
    } catch (err) {
      if (err instanceof Stopped) return textResult(err.message);
      throw err;
    }
  });

  // ---- resources ----

  if (withResources.length) {
    const spanning = withResources.length === 1 ? withResources[0].name : "*";
    const logList = <T>(target: string, run: () => Promise<T>) =>
      logLists ? gated({ kind: "resource", server: spanning, target, args: {}, run, applyRules: false }) : run();

    server.setRequestHandler(ListResourcesRequestSchema, async () => ({
      resources: await logList("resources/list", listResources),
    }));

    server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({
      resourceTemplates: await logList("resources/templates/list", async () => {
        const all = [];
        for (const u of withResources) {
          all.push(...(await collect<Record<string, unknown>>((cursor) => u.client.listResourceTemplates(cursor ? { cursor } : undefined), "resourceTemplates")));
        }
        return all;
      }),
    }));

    server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
      const uri = request.params.uri;
      if (!resourceRoutes.has(uri)) await listResources().catch(() => []);
      const candidates = resourceRoutes.has(uri) ? [resourceRoutes.get(uri)!] : withResources;
      // Unknown URIs (e.g. from templates) are tried on each upstream in order.
      let lastErr: unknown;
      for (const upstream of candidates) {
        try {
          return await gated({ kind: "resource", server: upstream.name, target: uri, args: { uri }, run: () => upstream.client.readResource({ uri }) });
        } catch (err) {
          if (err instanceof Stopped) asRpcError(err);
          lastErr = err;
        }
      }
      throw lastErr ?? new McpError(ErrorCode.InvalidParams, `Unknown resource: ${uri}`);
    });
  }

  // ---- prompts ----

  if (withPrompts.length) {
    server.setRequestHandler(ListPromptsRequestSchema, async () => {
      const run = async () => [...(await refreshPrompts())].map(([name, { item }]) => ({ ...item, name }));
      const server = withPrompts.length === 1 ? withPrompts[0].name : "*";
      const prompts = logLists ? await gated({ kind: "prompt", server, target: "prompts/list", args: {}, run, applyRules: false }) : await run();
      return { prompts };
    });

    server.setRequestHandler(GetPromptRequestSchema, async (request) => {
      const name = request.params.name;
      const route = promptRoutes.get(name) ?? (await refreshPrompts()).get(name);
      if (!route) throw new McpError(ErrorCode.InvalidParams, `Unknown prompt: ${name}`);
      const args = request.params.arguments ?? {};
      return gated({
        kind: "prompt",
        server: route.upstream.name,
        target: route.item.name,
        args,
        run: () => route.upstream.client.getPrompt({ name: route.item.name, arguments: args }),
      }).catch(asRpcError);
    });
  }

  return { server, get sessionId() { return currentSession(); }, refreshTools };
}
