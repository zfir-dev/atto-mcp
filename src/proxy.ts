import { randomUUID } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";
import type { Redactor } from "./redact.js";
import { evaluateRules, type Rule } from "./rules.js";
import type { AttoStore, Entry, EntryStatus } from "./store.js";
import type { UpstreamHandle } from "./upstreams.js";
import { VERSION } from "./version.js";

export interface ProxyOptions {
  upstreams: UpstreamHandle[];
  store: AttoStore;
  redact: Redactor;
  rules?: Rule[];
  toolPrefix?: "auto" | "always" | "never";
  /** Defaults to a fresh UUID per proxy process. */
  sessionId?: string;
  /** Defaults to the connected MCP client's name. */
  agent?: string;
  approvalTimeoutMs?: number;
  approvalPollMs?: number;
  onEntry?: (entry: Entry) => void;
}

interface ToolRoute {
  upstream: UpstreamHandle;
  tool: Tool;
}

export const PREFIX_SEPARATOR = "__";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const textResult = (text: string): CallToolResult => ({ isError: true, content: [{ type: "text", text }] });

export function createProxyServer(opts: ProxyOptions) {
  const sessionId = opts.sessionId ?? randomUUID();
  const rules = opts.rules ?? [];
  const approvalTimeoutMs = opts.approvalTimeoutMs ?? 120_000;
  const approvalPollMs = opts.approvalPollMs ?? 500;
  const prefixMode = opts.toolPrefix ?? "auto";
  const usePrefix = prefixMode === "always" || (prefixMode === "auto" && opts.upstreams.length > 1);

  const server = new Server({ name: "atto", version: VERSION }, { capabilities: { tools: {} } });
  let routes = new Map<string, ToolRoute>();

  async function refreshTools(): Promise<Map<string, ToolRoute>> {
    const next = new Map<string, ToolRoute>();
    for (const upstream of opts.upstreams) {
      let cursor: string | undefined;
      do {
        const page = await upstream.client.listTools(cursor ? { cursor } : undefined);
        for (const tool of page.tools) {
          const exposed = usePrefix ? `${upstream.name}${PREFIX_SEPARATOR}${tool.name}` : tool.name;
          if (next.has(exposed)) {
            process.stderr.write(`[atto] duplicate tool name "${exposed}" from "${upstream.name}" ignored; set "toolPrefix": "always"\n`);
            continue;
          }
          next.set(exposed, { upstream, tool });
        }
        cursor = page.nextCursor;
      } while (cursor);
    }
    routes = next;
    return next;
  }

  const agentName = () => opts.agent ?? server.getClientVersion()?.name ?? "unknown-agent";

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const current = await refreshTools();
    return { tools: [...current].map(([name, { tool }]) => ({ ...tool, name })) };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    let route = routes.get(name);
    if (!route) route = (await refreshTools()).get(name);
    if (!route) throw new McpError(ErrorCode.InvalidParams, `Unknown tool: ${name}`);

    const { upstream, tool } = route;
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;
    const safeArgs = opts.redact(args);
    const agent = agentName();
    const started = performance.now();

    const record = (status: EntryStatus, extra: { result?: unknown; error?: string }) => {
      const entry = opts.store.append({
        sessionId,
        agent,
        server: upstream.name,
        tool: tool.name,
        args: safeArgs,
        result: extra.result === undefined ? null : opts.redact(extra.result),
        error: extra.error ? String(opts.redact(extra.error)) : null,
        status,
        durationMs: performance.now() - started,
      });
      opts.onEntry?.(entry);
      return entry;
    };

    const decision = evaluateRules(rules, upstream.name, tool.name);
    if (decision.action === "deny") {
      const why = decision.rule.reason ?? `matches deny rule "${decision.rule.match}"`;
      record("blocked", { error: `Blocked by Atto: ${why}` });
      return textResult(`Atto blocked this call to ${tool.name}: ${why}.`);
    }

    if (decision.action === "require-approval") {
      const approval = opts.store.createApproval({ sessionId, agent, server: upstream.name, tool: tool.name, args: safeArgs });
      process.stderr.write(`[atto] ${tool.name} is waiting for approval in the dashboard (id ${approval.id})\n`);
      const deadline = Date.now() + approvalTimeoutMs;
      let outcome = opts.store.getApproval(approval.id)?.decision ?? null;
      while (!outcome && Date.now() < deadline) {
        await sleep(approvalPollMs);
        outcome = opts.store.getApproval(approval.id)?.decision ?? null;
      }
      if (!outcome) {
        // Close the request so a late click in the dashboard has no effect.
        opts.store.decideApproval(approval.id, "rejected");
        record("timeout", { error: `No approval within ${Math.round(approvalTimeoutMs / 1000)}s` });
        return textResult(`Atto: ${tool.name} needs approval and nobody approved it in time.`);
      }
      if (outcome === "rejected") {
        record("rejected", { error: "Rejected in the Atto dashboard" });
        return textResult(`Atto: a human rejected this call to ${tool.name}.`);
      }
    }

    try {
      const result = (await upstream.client.callTool({ name: tool.name, arguments: args })) as CallToolResult;
      record(result.isError ? "error" : "ok", { result });
      return result;
    } catch (err) {
      record("error", { error: (err as Error).message ?? String(err) });
      throw err;
    }
  });

  return { server, sessionId, refreshTools };
}
