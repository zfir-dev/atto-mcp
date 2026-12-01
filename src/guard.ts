import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync, chmodSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { FileGuardConfig } from "./config.js";
import { globToRegExp } from "./rules.js";
import type { AttoStore, Entry, Snapshot } from "./store.js";

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

export class GuardError extends Error {}

/**
 * Filesystem guard: snapshots a file before a matching tool writes it, so the
 * change can be undone. Only paths that resolve (symlinks included) inside the
 * configured roots are touched, both when snapshotting and when restoring.
 */
export class FileGuard {
  readonly roots: string[];

  constructor(
    readonly cfg: FileGuardConfig,
    baseDir: string,
  ) {
    this.roots = cfg.roots.map((r) => {
      const abs = resolve(baseDir, r);
      return existsSync(abs) ? realpathSync(abs) : abs;
    });
  }

  matches(server: string, tool: string): boolean {
    if (this.cfg.server && !globToRegExp(this.cfg.server).test(server)) return false;
    return this.cfg.tools.some((t) => globToRegExp(t).test(tool));
  }

  pathFromArgs(args: Record<string, unknown>): string | undefined {
    for (const k of this.cfg.pathArgs) if (typeof args[k] === "string" && args[k]) return args[k] as string;
    return undefined;
  }

  /**
   * Resolves a path the way the guard sees it: absolute, or relative to the first root.
   * Returns undefined when it would land outside every root (after resolving symlinks).
   */
  resolveInside(raw: string): string | undefined {
    const candidate = isAbsolute(raw) ? resolve(raw) : resolve(this.roots[0], raw);
    // Resolve symlinks on the longest existing prefix so "root/link/../x" tricks don't escape.
    let existing = candidate;
    const rest: string[] = [];
    while (!existsSync(existing)) {
      rest.unshift(basename(existing));
      const parent = dirname(existing);
      if (parent === existing) return undefined;
      existing = parent;
    }
    const real = rest.length ? join(realpathSync(existing), ...rest) : realpathSync(existing);
    for (const root of this.roots) {
      const rel = relative(root, real);
      if (rel && !rel.startsWith("..") && !isAbsolute(rel) && !rel.split(sep).includes("..")) return real;
    }
    return undefined;
  }

  /** Captures the file before the call. Returns a function that stores the snapshot once the entry exists. */
  before(server: string, tool: string, args: Record<string, unknown>, store: AttoStore): ((entry: Entry) => void) | undefined {
    if (!this.matches(server, tool)) return undefined;
    const raw = this.pathFromArgs(args);
    if (!raw) return undefined;
    const path = this.resolveInside(raw);
    if (!path) {
      process.stderr.write(`[atto-mcp] file guard: ${raw} is outside the configured roots; not snapshotted\n`);
      return undefined;
    }
    let existed = false;
    let content: Buffer | null = null;
    let mode: number | null = null;
    if (existsSync(path)) {
      const st = lstatSync(path);
      if (!st.isFile()) return undefined;
      if (st.size > this.cfg.maxBytes) {
        process.stderr.write(`[atto-mcp] file guard: ${raw} is larger than maxBytes; not snapshotted\n`);
        return undefined;
      }
      existed = true;
      content = readFileSync(path);
      mode = st.mode & 0o777;
    }
    return (entry: Entry) => {
      store.saveSnapshot({
        entryId: entry.id,
        path,
        existed,
        content,
        mode,
        beforeSha256: content ? sha256(content) : null,
        afterSha256: currentHash(path),
      });
    };
  }

  /** Puts the file back as it was before the call (or deletes it if the call created it). */
  restore(snap: Snapshot, opts: { force?: boolean } = {}): { action: "restored" | "deleted" | "unchanged"; path: string } {
    const path = this.resolveInside(snap.path);
    if (!path || path !== snap.path) throw new GuardError(`${snap.path} is no longer inside the configured roots; refusing to touch it.`);
    const now = currentHash(path);
    if (!opts.force && now !== snap.afterSha256) {
      throw new GuardError(`${snap.path} changed after this call; undo would overwrite newer changes (use force to do it anyway).`);
    }
    if (!snap.existed) {
      if (existsSync(path)) unlinkSync(path);
      return { action: "deleted", path };
    }
    const tmp = join(dirname(path), `.${basename(path)}.atto-undo-${process.pid}`);
    writeFileSync(tmp, snap.content ?? Buffer.alloc(0), { mode: snap.mode ?? 0o644 });
    if (snap.mode != null) chmodSync(tmp, snap.mode);
    renameSync(tmp, path);
    return { action: "restored", path };
  }
}

export function currentHash(path: string): string | null {
  try {
    if (!statSync(path).isFile()) return null;
    return sha256(readFileSync(path));
  } catch {
    return null;
  }
}

/** The proxy's beforeTool hook for a config, or undefined when the guard is off. */
export function fileGuardHook(cfg: FileGuardConfig | undefined, baseDir: string, store: AttoStore) {
  if (!cfg) return undefined;
  const guard = new FileGuard(cfg, baseDir);
  return (ctx: { server: string; tool: string; args: Record<string, unknown> }) => guard.before(ctx.server, ctx.tool, ctx.args, store);
}
