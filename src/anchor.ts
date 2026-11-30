import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { interpolateRecord } from "./config.js";
import type { AttoStore, Entry } from "./store.js";

/**
 * An anchor is a copy of the chain head (seq + hash) kept outside the database.
 * The hash chain alone catches edits and deletions in the middle; the anchor also
 * catches the newest entries being deleted (truncation) or the whole log being rebuilt.
 */
export interface Anchor {
  seq: number;
  headHash: string;
  count: number;
  updatedAt: string;
}

export interface AnchorCheck {
  status: "ok" | "truncated" | "mismatch" | "missing";
  message: string;
  anchor?: Anchor;
}

export function readAnchor(path: string): Anchor | undefined {
  try {
    const a = JSON.parse(readFileSync(path, "utf8")) as Anchor;
    if (typeof a.seq !== "number" || typeof a.headHash !== "string") return undefined;
    return a;
  } catch {
    return undefined;
  }
}

/** Atomic write; never moves the anchor backwards (several proxies may share one log). */
export function writeAnchor(path: string, anchor: Anchor): boolean {
  const current = readAnchor(path);
  if (current && current.seq >= anchor.seq) return false;
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(anchor, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, path);
  return true;
}

export const anchorFromEntry = (e: Entry): Anchor => ({ seq: e.seq, headHash: e.hash, count: e.seq, updatedAt: new Date().toISOString() });

/** Compares the database against an anchor. Entries newer than the anchor are fine (the anchor may lag). */
export function checkAnchor(store: AttoStore, anchor: Anchor | undefined): AnchorCheck {
  if (!anchor) return { status: "missing", message: "No anchor found; truncation of the newest entries cannot be detected." };
  const head = store.head();
  const headSeq = head?.seq ?? 0;
  if (headSeq < anchor.seq) {
    return {
      status: "truncated",
      anchor,
      message: `Log ends at #${headSeq} but the anchor recorded #${anchor.seq}: ${anchor.seq - headSeq} newest entr${anchor.seq - headSeq === 1 ? "y was" : "ies were"} removed.`,
    };
  }
  const atAnchor = store.getBySeq(anchor.seq);
  if (!atAnchor || atAnchor.hash !== anchor.headHash) {
    return { status: "mismatch", anchor, message: `Entry #${anchor.seq} does not match the anchored hash; the log was rewritten.` };
  }
  return { status: "ok", anchor, message: `Matches anchor at #${anchor.seq} (${anchor.updatedAt}).` };
}

export interface AnchorConfig {
  file?: string | false;
  webhook?: { url: string; headers?: Record<string, string>; minIntervalMs: number };
}

/**
 * Keeps the anchor file (and optional webhook) up to date as entries are appended.
 * The webhook receives {seq, headHash, count, updatedAt} as JSON, at most once per interval.
 */
export function attachAnchor(store: AttoStore, cfg: { filePath?: string; webhook?: AnchorConfig["webhook"] }) {
  let lastSent = 0;
  let pending: Anchor | undefined;
  let timer: NodeJS.Timeout | undefined;
  const inflight = new Set<Promise<unknown>>();

  const send = (a: Anchor) => {
    if (!cfg.webhook) return;
    lastSent = Date.now();
    const p = fetch(cfg.webhook.url, {
      method: "POST",
      headers: { "content-type": "application/json", ...(interpolateRecord(cfg.webhook.headers) ?? {}) },
      body: JSON.stringify(a),
      signal: AbortSignal.timeout(5000),
    })
      .then((r) => {
        if (!r.ok) process.stderr.write(`[atto-mcp] anchor webhook answered ${r.status}\n`);
      })
      .catch((err) => process.stderr.write(`[atto-mcp] anchor webhook failed: ${(err as Error).message}\n`))
      .finally(() => inflight.delete(p));
    inflight.add(p);
  };

  const unsubscribe = store.onAppend((entry) => {
    const a = anchorFromEntry(entry);
    if (cfg.filePath) writeAnchor(cfg.filePath, a);
    if (!cfg.webhook) return;
    const wait = cfg.webhook.minIntervalMs - (Date.now() - lastSent);
    if (wait <= 0) return send(a);
    pending = a;
    timer ??= setTimeout(() => {
      timer = undefined;
      if (pending) send(pending);
      pending = undefined;
    }, wait);
  });

  return {
    /** Sends any throttled anchor and waits for webhook requests to finish. */
    async flush() {
      if (timer) clearTimeout(timer);
      timer = undefined;
      if (pending) send(pending);
      pending = undefined;
      await Promise.all([...inflight]);
    },
    stop() {
      unsubscribe();
      if (timer) clearTimeout(timer);
    },
  };
}
