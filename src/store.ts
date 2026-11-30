import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createHash, randomUUID } from "node:crypto";

export type EntryStatus = "ok" | "error" | "blocked" | "rejected" | "timeout";

/** What was called: a tool, a resource (list/read) or a prompt (list/get). */
export type EntryKind = "tool" | "resource" | "prompt";

export interface NewEntry {
  /** Defaults to "tool". */
  kind?: EntryKind;
  sessionId: string;
  agent?: string | null;
  server: string;
  tool: string;
  args: unknown;
  result?: unknown;
  error?: string | null;
  status: EntryStatus;
  durationMs: number;
  replayOf?: string | null;
  /** Set on entries that undo another entry. */
  undoOf?: string | null;
  /** Optional override, mostly for tests and seeding. */
  ts?: string;
}

export interface Entry {
  seq: number;
  id: string;
  ts: string;
  kind: EntryKind;
  sessionId: string;
  agent: string | null;
  server: string;
  /** Tool name, resource URI (or "resources/list"), or prompt name (or "prompts/list"). */
  tool: string;
  args: unknown;
  result: unknown;
  error: string | null;
  status: EntryStatus;
  durationMs: number;
  replayOf: string | null;
  undoOf: string | null;
  prevHash: string;
  hash: string;
}

/** File content captured by the filesystem guard before a tool changed it. */
export interface Snapshot {
  entryId: string;
  path: string;
  existed: boolean;
  content: Buffer | null;
  mode: number | null;
  beforeSha256: string | null;
  /** Hash of the file right after the call (null = file did not exist). */
  afterSha256: string | null;
  createdAt: string;
}

export interface EntryFilter {
  kind?: string;
  tool?: string;
  server?: string;
  status?: string;
  sessionId?: string;
  q?: string;
  limit?: number;
  offset?: number;
}

export interface SessionSummary {
  sessionId: string;
  agent: string | null;
  firstTs: string;
  lastTs: string;
  count: number;
  errors: number;
  blocked: number;
}

export interface VerifyResult {
  ok: boolean;
  count: number;
  headHash: string;
  /** First entry where the chain breaks, if any. */
  brokenAt?: { seq: number; id: string; reason: string };
}

export type ApprovalDecision = "approved" | "rejected";

export interface Approval {
  id: string;
  createdAt: string;
  sessionId: string;
  agent: string | null;
  server: string;
  tool: string;
  args: unknown;
  decision: ApprovalDecision | null;
  decidedAt: string | null;
  /** Who decided: "dashboard", "link" (alert link), "timeout", "cli", ... */
  decidedBy: string | null;
}

export type ApprovalEvent = { type: "created" | "decided"; approval: Approval };

/** One attempt-series to deliver an alert. Operational data: mutable, not hash-chained. */
export interface AlertDelivery {
  id: number;
  ts: string;
  alert: string;
  event: string;
  ok: boolean;
  attempts: number;
  httpStatus: number | null;
  error: string | null;
}

export const GENESIS_HASH = "0".repeat(64);

/** JSON with object keys sorted recursively, so hashing does not depend on key order. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[key];
      if (v !== undefined) out[key] = sortKeys(v);
    }
    return out;
  }
  return value;
}

type HashedContent = Omit<Entry, "seq" | "prevHash" | "hash">;

export function hashEntry(prevHash: string, content: HashedContent): string {
  // Optional fields are only hashed when set, so entries written before they existed still verify.
  const optional: Record<string, unknown> = {};
  if (content.kind && content.kind !== "tool") optional.kind = content.kind;
  if (content.undoOf) optional.undoOf = content.undoOf;
  const body = canonicalJson({
    ...optional,
    id: content.id,
    ts: content.ts,
    sessionId: content.sessionId,
    agent: content.agent ?? null,
    server: content.server,
    tool: content.tool,
    args: content.args ?? null,
    result: content.result ?? null,
    error: content.error ?? null,
    status: content.status,
    durationMs: content.durationMs,
    replayOf: content.replayOf ?? null,
  });
  return createHash("sha256").update(prevHash).update("\n").update(body).digest("hex");
}

interface EntryRow {
  seq: number;
  id: string;
  ts: string;
  kind: EntryKind | null;
  session_id: string;
  agent: string | null;
  server: string;
  tool: string;
  args: string | null;
  result: string | null;
  error: string | null;
  status: EntryStatus;
  duration_ms: number;
  replay_of: string | null;
  undo_of: string | null;
  prev_hash: string;
  hash: string;
}

const parse = (s: string | null): unknown => (s == null ? null : JSON.parse(s));

function rowToEntry(r: EntryRow): Entry {
  return {
    seq: r.seq,
    id: r.id,
    ts: r.ts,
    kind: r.kind ?? "tool",
    sessionId: r.session_id,
    agent: r.agent,
    server: r.server,
    tool: r.tool,
    args: parse(r.args),
    result: parse(r.result),
    error: r.error,
    status: r.status,
    durationMs: r.duration_ms,
    replayOf: r.replay_of,
    undoOf: r.undo_of ?? null,
    prevHash: r.prev_hash,
    hash: r.hash,
  };
}

/**
 * SQLite-backed, append-only, hash-chained log of tool calls.
 * Several proxy processes can share one database file (WAL + BEGIN IMMEDIATE).
 */
export class AttoStore {
  readonly db: DatabaseSync;
  private listeners: Array<(entry: Entry) => void> = [];
  private approvalListeners: Array<(event: ApprovalEvent) => void> = [];

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA busy_timeout = 5000");
    if (path !== ":memory:") this.db.exec("PRAGMA journal_mode = WAL");
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS entries (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        id TEXT NOT NULL UNIQUE,
        ts TEXT NOT NULL,
        session_id TEXT NOT NULL,
        agent TEXT,
        server TEXT NOT NULL,
        tool TEXT NOT NULL,
        args TEXT,
        result TEXT,
        error TEXT,
        status TEXT NOT NULL,
        duration_ms INTEGER NOT NULL,
        replay_of TEXT,
        prev_hash TEXT NOT NULL,
        hash TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS entries_session ON entries(session_id);
    `);
    const columns = (this.db.prepare("PRAGMA table_info(entries)").all() as Array<{ name: string }>).map((c) => c.name);
    if (!columns.includes("kind")) this.db.exec("ALTER TABLE entries ADD COLUMN kind TEXT NOT NULL DEFAULT 'tool'");
    if (!columns.includes("undo_of")) this.db.exec("ALTER TABLE entries ADD COLUMN undo_of TEXT");
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS entries_undo_of ON entries(undo_of);
      CREATE TABLE IF NOT EXISTS alert_deliveries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts TEXT NOT NULL,
        alert TEXT NOT NULL,
        event TEXT NOT NULL,
        ok INTEGER NOT NULL,
        attempts INTEGER NOT NULL,
        http_status INTEGER,
        error TEXT
      );
      CREATE TABLE IF NOT EXISTS undo_claims (entry_id TEXT PRIMARY KEY, claimed_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS snapshots (
        entry_id TEXT PRIMARY KEY,
        path TEXT NOT NULL,
        existed INTEGER NOT NULL,
        content BLOB,
        mode INTEGER,
        before_sha256 TEXT,
        after_sha256 TEXT,
        created_at TEXT NOT NULL
      );
    `);
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS entries_tool ON entries(tool);
      CREATE INDEX IF NOT EXISTS entries_server ON entries(server);
      CREATE TABLE IF NOT EXISTS approvals (
        id TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        session_id TEXT NOT NULL,
        agent TEXT,
        server TEXT NOT NULL,
        tool TEXT NOT NULL,
        args TEXT,
        decision TEXT,
        decided_at TEXT
      );
    `);
    const approvalCols = (this.db.prepare("PRAGMA table_info(approvals)").all() as Array<{ name: string }>).map((c) => c.name);
    if (!approvalCols.includes("decided_by")) this.db.exec("ALTER TABLE approvals ADD COLUMN decided_by TEXT");
  }

  close(): void {
    this.db.close();
  }

  /** Called after every successful append (used for anchoring). Returns an unsubscribe function. */
  onAppend(listener: (entry: Entry) => void): () => void {
    this.listeners.push(listener);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== listener);
    };
  }

  /** Called when an approval is created or decided in this process. Returns an unsubscribe function. */
  onApproval(listener: (event: ApprovalEvent) => void): () => void {
    this.approvalListeners.push(listener);
    return () => {
      this.approvalListeners = this.approvalListeners.filter((l) => l !== listener);
    };
  }

  private emitApproval(event: ApprovalEvent) {
    for (const l of this.approvalListeners) {
      try {
        l(event);
      } catch (err) {
        process.stderr.write(`[atto-mcp] approval listener failed: ${(err as Error).message}\n`);
      }
    }
  }

  logDelivery(d: Omit<AlertDelivery, "id" | "ts">): void {
    this.db
      .prepare("INSERT INTO alert_deliveries (ts, alert, event, ok, attempts, http_status, error) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(new Date().toISOString(), d.alert, d.event, d.ok ? 1 : 0, d.attempts, d.httpStatus, d.error);
  }

  deliveries(limit = 50): AlertDelivery[] {
    return (this.db.prepare("SELECT * FROM alert_deliveries ORDER BY id DESC LIMIT ?").all(limit) as Array<Record<string, unknown>>).map((r) => ({
      id: Number(r.id),
      ts: String(r.ts),
      alert: String(r.alert),
      event: String(r.event),
      ok: Number(r.ok) === 1,
      attempts: Number(r.attempts),
      httpStatus: r.http_status == null ? null : Number(r.http_status),
      error: (r.error as string | null) ?? null,
    }));
  }

  getBySeq(seq: number): Entry | undefined {
    const row = this.db.prepare("SELECT * FROM entries WHERE seq = ?").get(seq) as EntryRow | undefined;
    return row ? rowToEntry(row) : undefined;
  }

  /** The newest entry, or undefined for an empty log. */
  head(): Entry | undefined {
    const row = this.db.prepare("SELECT * FROM entries ORDER BY seq DESC LIMIT 1").get() as EntryRow | undefined;
    return row ? rowToEntry(row) : undefined;
  }

  append(input: NewEntry): Entry {
    const content: HashedContent = {
      id: randomUUID(),
      ts: input.ts ?? new Date().toISOString(),
      kind: input.kind ?? "tool",
      sessionId: input.sessionId,
      agent: input.agent ?? null,
      server: input.server,
      tool: input.tool,
      args: input.args ?? null,
      result: input.result ?? null,
      error: input.error ?? null,
      status: input.status,
      durationMs: Math.max(0, Math.round(input.durationMs)),
      replayOf: input.replayOf ?? null,
      undoOf: input.undoOf ?? null,
    };
    // Round-trip through JSON so the hash matches what we read back later.
    content.args = JSON.parse(JSON.stringify(content.args ?? null));
    content.result = JSON.parse(JSON.stringify(content.result ?? null));

    this.db.exec("BEGIN IMMEDIATE");
    try {
      const last = this.db
        .prepare("SELECT hash FROM entries ORDER BY seq DESC LIMIT 1")
        .get() as { hash: string } | undefined;
      const prevHash = last?.hash ?? GENESIS_HASH;
      const hash = hashEntry(prevHash, content);
      const info = this.db
        .prepare(
          `INSERT INTO entries (id, ts, kind, session_id, agent, server, tool, args, result, error, status, duration_ms, replay_of, undo_of, prev_hash, hash)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          content.id,
          content.ts,
          content.kind,
          content.sessionId,
          content.agent,
          content.server,
          content.tool,
          JSON.stringify(content.args),
          JSON.stringify(content.result),
          content.error,
          content.status,
          content.durationMs,
          content.replayOf,
          content.undoOf,
          prevHash,
          hash,
        );
      this.db.exec("COMMIT");
      const entry = { ...content, seq: Number(info.lastInsertRowid), prevHash, hash };
      for (const l of this.listeners) {
        try {
          l(entry);
        } catch (err) {
          process.stderr.write(`[atto-mcp] append listener failed: ${(err as Error).message}\n`);
        }
      }
      return entry;
    } catch (err) {
      if (this.db.isTransaction) this.db.exec("ROLLBACK");
      throw err;
    }
  }

  get(id: string): Entry | undefined {
    const row = this.db.prepare("SELECT * FROM entries WHERE id = ?").get(id) as EntryRow | undefined;
    return row ? rowToEntry(row) : undefined;
  }

  list(filter: EntryFilter = {}): Entry[] {
    const where: string[] = [];
    const params: (string | number)[] = [];
    if (filter.kind) (where.push("kind = ?"), params.push(filter.kind));
    if (filter.tool) (where.push("tool = ?"), params.push(filter.tool));
    if (filter.server) (where.push("server = ?"), params.push(filter.server));
    if (filter.status) (where.push("status = ?"), params.push(filter.status));
    if (filter.sessionId) (where.push("session_id = ?"), params.push(filter.sessionId));
    if (filter.q) {
      const like = `%${filter.q}%`;
      where.push("(tool LIKE ? OR server LIKE ? OR args LIKE ? OR result LIKE ? OR error LIKE ? OR id LIKE ?)");
      params.push(like, like, like, like, like, like);
    }
    const limit = Math.min(Math.max(filter.limit ?? 100, 1), 1000);
    const offset = Math.max(filter.offset ?? 0, 0);
    const sql = `SELECT * FROM entries ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY seq DESC LIMIT ? OFFSET ?`;
    const rows = this.db.prepare(sql).all(...params, limit, offset) as unknown as EntryRow[];
    return rows.map(rowToEntry);
  }

  /** Entries with seq greater than `afterSeq`, oldest first (for `atto-mcp log -f`). */
  since(afterSeq: number, limit = 500): Entry[] {
    const rows = this.db
      .prepare("SELECT * FROM entries WHERE seq > ? ORDER BY seq ASC LIMIT ?")
      .all(afterSeq, limit) as unknown as EntryRow[];
    return rows.map(rowToEntry);
  }

  replaysOf(id: string): Entry[] {
    const rows = this.db.prepare("SELECT * FROM entries WHERE replay_of = ? ORDER BY seq DESC").all(id) as unknown as EntryRow[];
    return rows.map(rowToEntry);
  }

  /** The successful undo of an entry, if any. */
  undoneBy(id: string): Entry | undefined {
    const row = this.db.prepare("SELECT * FROM entries WHERE undo_of = ? AND status = 'ok' ORDER BY seq LIMIT 1").get(id) as EntryRow | undefined;
    return row ? rowToEntry(row) : undefined;
  }

  /** Reserves an entry for undoing; false if it is already undone or being undone. */
  claimUndo(id: string): boolean {
    try {
      this.db.prepare("INSERT INTO undo_claims (entry_id, claimed_at) VALUES (?, ?)").run(id, new Date().toISOString());
      return true;
    } catch {
      return false;
    }
  }

  releaseUndo(id: string): void {
    this.db.prepare("DELETE FROM undo_claims WHERE entry_id = ?").run(id);
  }

  saveSnapshot(s: Omit<Snapshot, "createdAt">): void {
    this.db
      .prepare(
        "INSERT OR REPLACE INTO snapshots (entry_id, path, existed, content, mode, before_sha256, after_sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(s.entryId, s.path, s.existed ? 1 : 0, s.content, s.mode, s.beforeSha256, s.afterSha256, new Date().toISOString());
  }

  getSnapshot(entryId: string): Snapshot | undefined {
    const r = this.db.prepare("SELECT * FROM snapshots WHERE entry_id = ?").get(entryId) as Record<string, unknown> | undefined;
    if (!r) return undefined;
    return {
      entryId: String(r.entry_id),
      path: String(r.path),
      existed: Number(r.existed) === 1,
      content: r.content == null ? null : Buffer.from(r.content as Uint8Array),
      mode: r.mode == null ? null : Number(r.mode),
      beforeSha256: (r.before_sha256 as string | null) ?? null,
      afterSha256: (r.after_sha256 as string | null) ?? null,
      createdAt: String(r.created_at),
    };
  }

  latest(n: number): Entry[] {
    return this.list({ limit: n }).reverse();
  }

  sessions(): SessionSummary[] {
    const rows = this.db
      .prepare(
        `SELECT session_id, MAX(agent) AS agent, MIN(ts) AS first_ts, MAX(ts) AS last_ts, COUNT(*) AS count,
                SUM(status = 'error') AS errors, SUM(status IN ('blocked','rejected','timeout')) AS blocked
         FROM entries GROUP BY session_id ORDER BY last_ts DESC`,
      )
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      sessionId: String(r.session_id),
      agent: (r.agent as string | null) ?? null,
      firstTs: String(r.first_ts),
      lastTs: String(r.last_ts),
      count: Number(r.count),
      errors: Number(r.errors ?? 0),
      blocked: Number(r.blocked ?? 0),
    }));
  }

  facets(): { tools: string[]; servers: string[]; kinds: string[] } {
    const col = (c: "tool" | "server" | "kind") =>
      (this.db.prepare(`SELECT DISTINCT ${c} AS v FROM entries ORDER BY v`).all() as Array<{ v: string }>).map((r) => r.v);
    return { tools: col("tool"), servers: col("server"), kinds: col("kind") };
  }

  /** Walks the whole chain from the genesis hash and reports the first broken link. */
  verify(): VerifyResult {
    let prev = GENESIS_HASH;
    let count = 0;
    let lastSeq = 0;
    for (const raw of this.db.prepare("SELECT * FROM entries ORDER BY seq ASC").iterate()) {
      const row = raw as unknown as EntryRow;
      count++;
      let reason: string | undefined;
      let entry: Entry | undefined;
      try {
        entry = rowToEntry(row);
      } catch {
        reason = "stored JSON is unreadable";
      }
      if (!reason && row.seq !== lastSeq + 1) reason = `missing entries before seq ${row.seq}`;
      if (!reason && row.prev_hash !== prev) reason = "prev_hash does not match the previous entry";
      if (!reason && entry && hashEntry(prev, entry) !== row.hash) reason = "content does not match its hash";
      if (reason) return { ok: false, count, headHash: prev, brokenAt: { seq: row.seq, id: row.id, reason } };
      prev = row.hash;
      lastSeq = row.seq;
    }
    return { ok: true, count, headHash: prev };
  }

  /** Chain status of one entry: valid, the broken link itself, or after a break. */
  chainStatus(entry: Entry, result: VerifyResult = this.verify()): "valid" | "tampered" | "after-break" {
    if (result.ok || !result.brokenAt || entry.seq < result.brokenAt.seq) return "valid";
    return entry.seq === result.brokenAt.seq ? "tampered" : "after-break";
  }

  // ---- approvals (mutable, not part of the chain; the outcome is logged as an entry) ----

  createApproval(a: { sessionId: string; agent?: string | null; server: string; tool: string; args: unknown }): Approval {
    const approval: Approval = {
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      sessionId: a.sessionId,
      agent: a.agent ?? null,
      server: a.server,
      tool: a.tool,
      args: a.args ?? null,
      decision: null,
      decidedAt: null,
      decidedBy: null,
    };
    this.db
      .prepare("INSERT INTO approvals (id, created_at, session_id, agent, server, tool, args) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(approval.id, approval.createdAt, approval.sessionId, approval.agent, approval.server, approval.tool, JSON.stringify(approval.args));
    this.emitApproval({ type: "created", approval });
    return approval;
  }

  getApproval(id: string): Approval | undefined {
    const r = this.db.prepare("SELECT * FROM approvals WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? rowToApproval(r) : undefined;
  }

  pendingApprovals(): Approval[] {
    return (this.db.prepare("SELECT * FROM approvals WHERE decision IS NULL ORDER BY created_at ASC").all() as Array<Record<string, unknown>>).map(
      rowToApproval,
    );
  }

  /** Returns false if the approval does not exist or was already decided. */
  decideApproval(id: string, decision: ApprovalDecision, by = "dashboard"): boolean {
    const info = this.db
      .prepare("UPDATE approvals SET decision = ?, decided_at = ?, decided_by = ? WHERE id = ? AND decision IS NULL")
      .run(decision, new Date().toISOString(), by, id);
    const ok = Number(info.changes) > 0;
    if (ok) this.emitApproval({ type: "decided", approval: this.getApproval(id)! });
    return ok;
  }
}

function rowToApproval(r: Record<string, unknown>): Approval {
  return {
    id: String(r.id),
    createdAt: String(r.created_at),
    sessionId: String(r.session_id),
    agent: (r.agent as string | null) ?? null,
    server: String(r.server),
    tool: String(r.tool),
    args: parse(r.args as string | null),
    decision: (r.decision as ApprovalDecision | null) ?? null,
    decidedAt: (r.decided_at as string | null) ?? null,
    decidedBy: (r.decided_by as string | null) ?? null,
  };
}
