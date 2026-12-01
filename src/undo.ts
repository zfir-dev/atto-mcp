import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { LoadedConfig } from "./config.js";
import { FileGuard, GuardError } from "./guard.js";
import { containsRedacted, makeRedactor } from "./redact.js";
import type { AttoStore, Entry } from "./store.js";
import { renderTemplate, TemplateError } from "./template.js";
import { connectUpstream } from "./upstreams.js";

export const UNDO_SESSION = "atto-undo";
export const UPSTREAM_HINT_KEY = "atto/undo";

export type UndoPlan =
  | { type: "inverse"; source: "config" | "upstream-hint"; server: string; tool: string; args: Record<string, unknown> }
  | { type: "snapshot"; server: "atto"; tool: "restore_file"; path: string; action: "restore" | "delete" };

export type PlanResult = { ok: true; plan: UndoPlan } | { ok: false; reason: string; undoneBy?: string };

export class UndoError extends Error {}

/** Works out how an entry would be undone, without doing anything. */
export function planUndo(store: AttoStore, config: LoadedConfig, entry: Entry): PlanResult {
  if (entry.kind !== "tool") return { ok: false, reason: "Only tool calls can be undone." };
  if (entry.undoOf) return { ok: false, reason: "This entry is itself an undo." };
  const done = store.undoneBy(entry.id);
  if (done) return { ok: false, reason: "Already undone.", undoneBy: done.id };
  if (["blocked", "rejected", "timeout"].includes(entry.status)) return { ok: false, reason: `Nothing to undo: the call was ${entry.status}.` };

  const snap = store.getSnapshot(entry.id);
  if (snap) {
    if (snap.existed && snap.afterSha256 === snap.beforeSha256) return { ok: false, reason: "The call did not change the file." };
    if (!snap.existed && snap.afterSha256 === null) return { ok: false, reason: "The call did not create the file." };
    return { ok: true, plan: { type: "snapshot", server: "atto", tool: "restore_file", path: snap.path, action: snap.existed ? "restore" : "delete" } };
  }

  if (entry.status !== "ok") return { ok: false, reason: "The call failed, so there is nothing to reverse." };

  const inverses = config.undo.inverses;
  const inverse = inverses[`${entry.server}:${entry.tool}`] ?? inverses[entry.tool];
  let plan: UndoPlan | undefined;
  if (inverse) {
    try {
      const args = renderTemplate(inverse.args, { args: entry.args, result: entry.result }) as Record<string, unknown>;
      plan = { type: "inverse", source: "config", server: inverse.server ?? entry.server, tool: inverse.tool, args };
    } catch (err) {
      if (err instanceof TemplateError) return { ok: false, reason: `Inverse for ${entry.tool} could not be built: ${err.message}.` };
      throw err;
    }
  } else if (config.undo.trustUpstreamHints) {
    const hint = (entry.result as { _meta?: Record<string, unknown> } | null)?._meta?.[UPSTREAM_HINT_KEY] as
      | { tool?: unknown; arguments?: unknown }
      | undefined;
    if (hint && typeof hint.tool === "string") {
      plan = { type: "inverse", source: "upstream-hint", server: entry.server, tool: hint.tool, args: (hint.arguments ?? {}) as Record<string, unknown> };
    }
  }
  if (!plan) return { ok: false, reason: `No inverse defined for ${entry.tool}. Add one under "undo.inverses" in the config.` };
  if (plan.type === "inverse" && containsRedacted(plan.args)) return { ok: false, reason: "The undo arguments depend on values that were redacted in the log." };
  return { ok: true, plan };
}

export interface UndoOptions {
  store: AttoStore;
  config: LoadedConfig;
  entryId: string;
  /** Undo runs a real action, so it must be confirmed explicitly. */
  confirm: boolean;
  /** Snapshot undo: overwrite even if the file changed after the call. */
  force?: boolean;
  /** For tests: supply a client instead of connecting to the configured upstream. */
  connect?: (server: string) => Promise<{ client: Client; close(): Promise<void> }>;
}

/** Undoes an entry and logs the undo as a new entry linked with undoOf. */
export async function undoEntry(opts: UndoOptions): Promise<Entry> {
  const { store, config } = opts;
  const original = store.get(opts.entryId);
  if (!original) throw new UndoError(`No entry with id ${opts.entryId}`);
  const planned = planUndo(store, config, original);
  if (!planned.ok) throw new UndoError(planned.reason);
  if (!opts.confirm) throw new UndoError("Undo runs a real action. Confirm it explicitly (--yes).");
  if (!store.claimUndo(original.id)) throw new UndoError("This entry is already being undone or was undone.");

  const plan = planned.plan;
  const started = performance.now();
  const log = (p: { status: "ok" | "error"; args: unknown; result?: unknown; error?: string }) =>
    store.append({
      sessionId: UNDO_SESSION,
      agent: "atto-undo",
      server: plan.server,
      tool: plan.tool,
      args: p.args,
      result: p.result ?? null,
      error: p.error ?? null,
      status: p.status,
      durationMs: performance.now() - started,
      undoOf: original.id,
    });

  if (plan.type === "snapshot") {
    const snap = store.getSnapshot(original.id)!;
    const guardCfg = config.undo.fileGuard;
    const args = { path: plan.path, action: plan.action };
    try {
      if (!guardCfg) throw new GuardError("The file guard is no longer configured; refusing to touch files.");
      const out = new FileGuard(guardCfg, config.baseDir).restore(snap, { force: opts.force });
      return log({ status: "ok", args, result: out });
    } catch (err) {
      store.releaseUndo(original.id);
      if (err instanceof GuardError) throw new UndoError(err.message);
      log({ status: "error", args, error: (err as Error).message });
      throw err;
    }
  }

  const spec = config.upstreams[plan.server];
  if (!opts.connect && !spec) {
    store.releaseUndo(original.id);
    throw new UndoError(`Upstream "${plan.server}" is not in the config.`);
  }
  const redact = makeRedactor(config.redact);
  let conn: { client: Client; close(): Promise<void> } | undefined;
  try {
    conn = opts.connect ? await opts.connect(plan.server) : await connectUpstream(plan.server, spec!, config.baseDir);
    const result = (await conn.client.callTool({ name: plan.tool, arguments: plan.args })) as CallToolResult;
    const entry = log({ status: result.isError ? "error" : "ok", args: redact(plan.args), result: redact(result) });
    if (result.isError) store.releaseUndo(original.id);
    return entry;
  } catch (err) {
    store.releaseUndo(original.id);
    return log({ status: "error", args: redact(plan.args), error: String(redact((err as Error).message ?? String(err))) });
  } finally {
    await conn?.close().catch(() => {});
  }
}
