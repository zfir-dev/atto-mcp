import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { DEFAULT_REDACT_KEYS } from "./redact.js";

const StdioUpstreamSchema = z.object({
  type: z.literal("stdio"),
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  /** Extra environment variables. Values may reference the proxy's env as ${VAR} so secrets stay out of the file. */
  env: z.record(z.string(), z.string()).optional(),
  /** Working directory; defaults to the config file's directory. */
  cwd: z.string().optional(),
});

const HttpUpstreamSchema = z.object({
  type: z.literal("http"),
  url: z.string().url(),
  /** Extra request headers. Values may reference ${VAR}. */
  headers: z.record(z.string(), z.string()).optional(),
});

export const UpstreamSchema = z.discriminatedUnion("type", [StdioUpstreamSchema, HttpUpstreamSchema]);

const RuleSchema = z.object({
  match: z.string().min(1),
  action: z.enum(["deny", "require-approval"]),
  server: z.string().optional(),
  kind: z.enum(["tool", "resource", "prompt", "any"]).optional(),
  reason: z.string().optional(),
});

const AnchorSchema = z
  .object({
    /** Anchor file; default "<db>.anchor.json". Keep a copy somewhere else (or use the webhook) for real protection. false disables it. */
    file: z.union([z.string(), z.literal(false)]).optional(),
    /** Optional remote anchor: POSTs {seq, headHash, count, updatedAt}. Header values may use ${VAR}. */
    webhook: z
      .object({
        url: z.string().url(),
        headers: z.record(z.string(), z.string()).optional(),
        minIntervalMs: z.number().int().nonnegative().default(1000),
      })
      .optional(),
  })
  .prefault({});

const InverseSchema = z.object({
  /** Tool that reverses the call, on the same upstream unless `server` is set. */
  tool: z.string().min(1),
  server: z.string().optional(),
  /** Arguments; strings may use {{args.x}} / {{result.y}} templates (see src/template.ts). */
  args: z.record(z.string(), z.unknown()).default({}),
});

const FileGuardSchema = z.object({
  /** Only files inside these directories are snapshotted or restored (relative to the config file). */
  roots: z.array(z.string()).min(1),
  /** Tool-name globs that write files. */
  tools: z.array(z.string()).default(["write_file", "edit_file", "create_file"]),
  /** Argument names that hold the file path (first match wins). */
  pathArgs: z.array(z.string()).default(["path", "file_path", "filePath", "filename"]),
  /** Optional glob on the upstream name. */
  server: z.string().optional(),
  /** Files bigger than this are not snapshotted (and so cannot be undone). */
  maxBytes: z.number().int().positive().default(1024 * 1024),
});

const UndoSchema = z
  .object({
    /** Keyed by "tool" or "server:tool". */
    inverses: z.record(z.string(), InverseSchema).default({}),
    /** Accept undo hints that upstreams put in result._meta["atto/undo"] = { tool, arguments }. */
    trustUpstreamHints: z.boolean().default(true),
    fileGuard: FileGuardSchema.optional(),
  })
  .prefault({});

export const ALERT_EVENTS = ["blocked", "approval_pending", "approval_resolved", "undo", "risky"] as const;

const AlertSchema = z
  .object({
    /** Label used in the delivery log (default "<format>-<n>"). */
    name: z.string().optional(),
    /** Webhook URL (not used for email). Use ${VAR} so the secret URL stays out of the file. */
    url: z.string().min(1).optional(),
    format: z.enum(["slack", "discord", "ntfy", "json", "email"]),
    events: z.array(z.enum(ALERT_EVENTS)).min(1),
    /** Tool-name globs that count as "risky" (default: *delete*, *drop*, *remove*, *destroy*, *truncate*). */
    risky: z.array(z.string()).optional(),
    /** Optional glob on the upstream name. */
    server: z.string().optional(),
    /** Extra request headers; values may use ${VAR}. */
    headers: z.record(z.string(), z.string()).optional(),
    /** email: sender address, e.g. "Atto <atto@example.com>". */
    from: z.string().optional(),
    /** email: one or more recipients. */
    to: z.union([z.string(), z.array(z.string()).min(1)]).optional(),
    /** email: environment variable holding smtp(s)://user:pass@host:port (default ATTO_SMTP_URL). */
    smtpUrlEnv: z.string().default("ATTO_SMTP_URL"),
  })
  .superRefine((a, ctx) => {
    if (a.format === "email") {
      if (!a.from) ctx.addIssue({ code: "custom", path: ["from"], message: "email alerts need a from address" });
      if (!a.to) ctx.addIssue({ code: "custom", path: ["to"], message: "email alerts need at least one to address" });
    } else if (!a.url) {
      ctx.addIssue({ code: "custom", path: ["url"], message: `${a.format} alerts need a url` });
    }
  });

export const ConfigSchema = z.object({
  /** SQLite file, relative to the config file. */
  db: z.string().default("./atto.db"),
  /** Agent label for entries; defaults to the MCP client's name (e.g. "claude-ai", "cursor-vscode"). */
  agent: z.string().optional(),
  /** "auto" prefixes tool names with "<server>__" only when there is more than one upstream. */
  toolPrefix: z.enum(["auto", "always", "never"]).default("auto"),
  redact: z
    .object({
      keys: z.array(z.string()).default(DEFAULT_REDACT_KEYS),
      patterns: z.boolean().default(true),
    })
    .prefault({}),
  rules: z.array(RuleSchema).default([]),
  /** How long a require-approval call waits for a decision in the dashboard. */
  approvalTimeoutMs: z.number().int().positive().default(120_000),
  anchor: AnchorSchema,
  /** Also record resources/list, resources/templates/list and prompts/list calls. */
  logLists: z.boolean().default(true),
  undo: UndoSchema,
  alerts: z.array(AlertSchema).default([]),
  /** Where people reach the dashboard (used in approve/reject links). Use your tunnel URL for phone use. */
  publicUrl: z.string().url().default("http://127.0.0.1:4545"),
  /** Environment variable holding the secret that signs approve/reject links (32+ characters). */
  alertSecretEnv: z.string().default("ATTO_ALERT_SECRET"),
  /** Results bigger than this (as JSON) are stored truncated, with their size. */
  maxStoredResultBytes: z.number().int().positive().default(64 * 1024),
  upstreams: z.record(z.string().regex(/^[A-Za-z0-9_-]+$/, "upstream names may only use letters, digits, - and _"), UpstreamSchema),
});

export type AttoConfig = z.infer<typeof ConfigSchema>;
export type UpstreamConfig = z.infer<typeof UpstreamSchema>;
export type FileGuardConfig = z.infer<typeof FileGuardSchema>;
export type InverseConfig = z.infer<typeof InverseSchema>;
export type AlertConfig = z.infer<typeof AlertSchema>;
export type AlertEventName = (typeof ALERT_EVENTS)[number];

export interface LoadedConfig extends AttoConfig {
  /** Absolute path of the config file. */
  path: string;
  /** Directory of the config file; relative paths resolve against it. */
  baseDir: string;
  /** Absolute database path. */
  dbPath: string;
  /** Absolute anchor file path, or undefined when disabled. */
  anchorPath?: string;
}

export function defaultConfigPath(): string {
  return process.env.ATTO_CONFIG ?? "atto.config.json";
}

export function parseConfig(raw: unknown, path = resolve("atto.config.json")): LoadedConfig {
  const result = ConfigSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  - ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
    throw new Error(`Invalid Atto config at ${path}:\n${issues}`);
  }
  const baseDir = dirname(path);
  const cfg = result.data;
  const db = cfg.db.startsWith("~/") ? join(homedir(), cfg.db.slice(2)) : cfg.db;
  const dbPath = db === ":memory:" ? ":memory:" : isAbsolute(db) ? db : resolve(baseDir, db);
  const expand = (p: string) => (p.startsWith("~/") ? join(homedir(), p.slice(2)) : p);
  let anchorPath: string | undefined;
  if (cfg.anchor.file !== false && dbPath !== ":memory:") {
    const f = cfg.anchor.file ? expand(cfg.anchor.file) : `${dbPath}.anchor.json`;
    anchorPath = isAbsolute(f) ? f : resolve(baseDir, f);
  }
  return { ...cfg, path, baseDir, dbPath, anchorPath };
}

export function loadConfig(path = defaultConfigPath()): LoadedConfig {
  const abs = resolve(path);
  let text: string;
  try {
    text = readFileSync(abs, "utf8");
  } catch {
    throw new Error(`Could not read Atto config at ${abs}. Create one (see examples/atto.config.json) or pass --config.`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    throw new Error(`Atto config at ${abs} is not valid JSON: ${(err as Error).message}`);
  }
  return parseConfig(raw, abs);
}

/** Replaces ${VAR} with process.env.VAR (empty string if unset). */
export function interpolateEnv(value: string, env: NodeJS.ProcessEnv = process.env): string {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name: string) => env[name] ?? "");
}

export function interpolateRecord(rec: Record<string, string> | undefined, env: NodeJS.ProcessEnv = process.env) {
  if (!rec) return undefined;
  return Object.fromEntries(Object.entries(rec).map(([k, v]) => [k, interpolateEnv(v, env)]));
}
