import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { LoadedConfig } from "./config.js";
import { containsRedacted, makeRedactor } from "./redact.js";
import { evaluateRules } from "./rules.js";
import type { AttoStore, Entry } from "./store.js";
import { connectUpstream } from "./upstreams.js";

export interface ReplayOptions {
  store: AttoStore;
  config: LoadedConfig;
  entryId: string;
  /** Replay re-runs a real tool call with real side effects, so it must be confirmed explicitly. */
  confirm: boolean;
  /** For tests: supply a client instead of connecting to the configured upstream. */
  connect?: (server: string) => Promise<{ client: Client; close(): Promise<void> }>;
}

export const REPLAY_SESSION = "atto-replay";

export class ReplayError extends Error {}

export async function replayEntry(opts: ReplayOptions): Promise<Entry> {
  const original = opts.store.get(opts.entryId);
  if (!original) throw new ReplayError(`No entry with id ${opts.entryId}`);
  if (!opts.confirm) throw new ReplayError("Replay re-runs a real tool call against the upstream. Confirm it explicitly (--yes).");
  if (containsRedacted(original.args)) {
    throw new ReplayError("This entry's arguments were redacted when logged, so it cannot be replayed faithfully.");
  }
  if (original.server === "*" || original.tool.endsWith("/list")) throw new ReplayError("List calls are not replayable.");
  const decision = evaluateRules(opts.config.rules, original.server, original.tool, original.kind);
  if (decision.action === "deny") {
    throw new ReplayError(`Replay refused: ${original.tool} matches deny rule "${decision.rule.match}".`);
  }
  // A require-approval rule is satisfied by the explicit confirmation above.

  const spec = opts.config.upstreams[original.server];
  if (!opts.connect && !spec) throw new ReplayError(`Upstream "${original.server}" is no longer in the config.`);
  const conn = opts.connect ? await opts.connect(original.server) : await connectUpstream(original.server, spec!, opts.config.baseDir);

  const redact = makeRedactor(opts.config.redact);
  const started = performance.now();
  try {
    const args = (original.args ?? {}) as Record<string, unknown>;
    let result: unknown;
    let isError = false;
    if (original.kind === "resource") {
      result = await conn.client.readResource({ uri: String(args.uri ?? original.tool) });
    } else if (original.kind === "prompt") {
      result = await conn.client.getPrompt({ name: original.tool, arguments: args as Record<string, string> });
    } else {
      const r = (await conn.client.callTool({ name: original.tool, arguments: args })) as CallToolResult;
      result = r;
      isError = !!r.isError;
    }
    return opts.store.append({
      kind: original.kind,
      sessionId: REPLAY_SESSION,
      agent: "atto-replay",
      server: original.server,
      tool: original.tool,
      args: original.args,
      result: redact(result),
      status: isError ? "error" : "ok",
      durationMs: performance.now() - started,
      replayOf: original.id,
    });
  } catch (err) {
    return opts.store.append({
      kind: original.kind,
      sessionId: REPLAY_SESSION,
      agent: "atto-replay",
      server: original.server,
      tool: original.tool,
      args: original.args,
      error: String(redact((err as Error).message ?? String(err))),
      status: "error",
      durationMs: performance.now() - started,
      replayOf: original.id,
    });
  } finally {
    await conn.close().catch(() => {});
  }
}
