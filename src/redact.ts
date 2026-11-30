export const REDACTED = "[REDACTED]";

export const DEFAULT_REDACT_KEYS = [
  "token",
  "password",
  "passwd",
  "secret",
  "apiKey",
  "authorization",
  "cookie",
  "privateKey",
  "credential",
  "credentials",
];

export interface RedactOptions {
  /** Object keys whose values are replaced. Matched case/punctuation-insensitively, exact or as a suffix (e.g. githubToken, db_password). */
  keys: string[];
  /** Also scrub secret-looking values (bearer tokens, sk-..., ghp_..., JWTs, AWS keys) inside any string. */
  patterns: boolean;
}

const VALUE_PATTERNS: RegExp[] = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b(?:sk|pk|rk)[-_](?:live[-_]|test[-_])?[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
];

const normalise = (k: string) => k.toLowerCase().replace(/[^a-z0-9]/g, "");

export type Redactor = (value: unknown) => unknown;

export function makeRedactor(opts: Partial<RedactOptions> = {}): Redactor {
  const keys = (opts.keys ?? DEFAULT_REDACT_KEYS).map(normalise).filter(Boolean);
  const patterns = opts.patterns ?? true;

  const isSecretKey = (key: string) => {
    const n = normalise(key);
    return keys.some((k) => n === k || n.endsWith(k));
  };

  const scrubString = (s: string) => {
    if (!patterns) return s;
    let out = s;
    for (const re of VALUE_PATTERNS) out = out.replace(re, REDACTED);
    return out;
  };

  const walk = (value: unknown): unknown => {
    if (typeof value === "string") return scrubString(value);
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] = isSecretKey(k) && v !== null && v !== undefined && v !== "" ? REDACTED : walk(v);
      }
      return out;
    }
    return value;
  };

  return walk;
}

/** True if a value (recursively) contains a redaction marker, i.e. it cannot be replayed faithfully. */
export function containsRedacted(value: unknown): boolean {
  if (typeof value === "string") return value.includes(REDACTED);
  if (Array.isArray(value)) return value.some(containsRedacted);
  if (value && typeof value === "object") return Object.values(value as Record<string, unknown>).some(containsRedacted);
  return false;
}
