import { createHmac, timingSafeEqual } from "node:crypto";
import type { ApprovalDecision } from "./store.js";

/**
 * Approve/reject links for alerts.
 * Token = base64url(JSON payload) + "." + base64url(HMAC-SHA256(secret, payload)).
 * - Signed: can't be forged or edited without the secret.
 * - Expiring: carries its own expiry.
 * - Single-use: an approval can only be decided once, so after the first click
 *   both its approve and its reject links stop working.
 */
export interface LinkPayload {
  /** approval id */
  a: string;
  /** decision */
  d: ApprovalDecision;
  /** expiry, ms since epoch */
  e: number;
}

export const MIN_SECRET_LENGTH = 32;

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const mac = (secret: string, data: string) => createHmac("sha256", secret).update(data).digest();

export function signLink(secret: string, payload: LinkPayload): string {
  const body = b64(JSON.stringify(payload));
  return `${body}.${b64(mac(secret, body))}`;
}

export type VerifyLink = { ok: true; payload: LinkPayload } | { ok: false; reason: string };

export function verifyLink(secret: string, token: string, now = Date.now()): VerifyLink {
  const [body, sig, extra] = token.split(".");
  if (!body || !sig || extra !== undefined) return { ok: false, reason: "This link is malformed." };
  const expected = mac(secret, body);
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: "This link is not valid." };
  let payload: LinkPayload;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "This link is malformed." };
  }
  if (payload.d !== "approved" && payload.d !== "rejected") return { ok: false, reason: "This link is not valid." };
  if (typeof payload.e !== "number" || now > payload.e) return { ok: false, reason: "This link has expired." };
  return { ok: true, payload };
}

export function linkSecret(envName: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const s = env[envName];
  return s && s.length >= MIN_SECRET_LENGTH ? s : undefined;
}

export function approvalLinks(publicUrl: string, secret: string, approvalId: string, expiresAt: number) {
  const base = publicUrl.replace(/\/+$/, "");
  const url = (d: ApprovalDecision) => `${base}/approve?t=${signLink(secret, { a: approvalId, d, e: expiresAt })}`;
  return { approve: url("approved"), reject: url("rejected") };
}
