import { interpolateEnv, interpolateRecord, type AlertConfig, type AlertEventName, type LoadedConfig } from "./config.js";
import { approvalLinks, linkSecret } from "./links.js";
import { makeRedactor, type Redactor } from "./redact.js";
import { globToRegExp } from "./rules.js";
import type { Approval, AttoStore, Entry } from "./store.js";
import { emailSender, smtpSecrets } from "./email.js";

export const DEFAULT_RISKY = ["*delete*", "*drop*", "*remove*", "*destroy*", "*truncate*"];

export type AlertEvent = AlertEventName | "test";

export interface AlertMessage {
  event: AlertEvent;
  title: string;
  lines: string[];
  server?: string;
  tool?: string;
  links?: { approve: string; reject: string };
  /** Machine-readable details for the json format (already redacted). */
  data: Record<string, unknown>;
}

export interface DeliveryResult {
  alert: string;
  ok: boolean;
  attempts: number;
  httpStatus: number | null;
  error: string | null;
}

export interface ResolvedAlert extends AlertConfig {
  name: string;
}

/** Sends one formatted message for one alert; throws on failure. Returns the HTTP status if any. */
export type Sender = (alert: ResolvedAlert, msg: AlertMessage, signal: AbortSignal) => Promise<number | null>;

export interface AlertOptions {
  timeoutMs?: number;
  retries?: number;
  backoffMs?: number;
  /** Extra senders by format (e.g. email); the built-in webhook formats are always available. */
  senders?: Record<string, Sender>;
}

// ---------- formatting ----------

const short = (v: unknown, max = 300) => {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
};
const slackEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const asciiHeader = (s: string) => s.replace(/[^\x20-\x7e]/g, "").slice(0, 200);

export function formatWebhook(format: Exclude<AlertConfig["format"], "email">, msg: AlertMessage): { body: string; headers: Record<string, string> } {
  const text = [msg.title, ...msg.lines].join("\n");
  if (format === "slack") {
    const blocks: unknown[] = [{ type: "section", text: { type: "mrkdwn", text: `*${slackEscape(msg.title)}*\n${msg.lines.map(slackEscape).join("\n")}` } }];
    if (msg.links) {
      blocks.push({
        type: "actions",
        elements: [
          { type: "button", text: { type: "plain_text", text: "Approve" }, style: "primary", url: msg.links.approve },
          { type: "button", text: { type: "plain_text", text: "Reject" }, style: "danger", url: msg.links.reject },
        ],
      });
    }
    return { body: JSON.stringify({ text: slackEscape(text), blocks }), headers: { "content-type": "application/json" } };
  }
  if (format === "discord") {
    let content = `**${msg.title.replace(/[*_`~|]/g, "")}**\n${msg.lines.join("\n").replace(/```/g, "'''")}`;
    if (msg.links) content += `\n[Approve](<${msg.links.approve}>) · [Reject](<${msg.links.reject}>)`;
    return { body: JSON.stringify({ content: content.slice(0, 1990), allowed_mentions: { parse: [] } }), headers: { "content-type": "application/json" } };
  }
  if (format === "ntfy") {
    const urgent = msg.event === "blocked" || msg.event === "approval_pending" || msg.event === "risky";
    const headers: Record<string, string> = {
      "content-type": "text/plain; charset=utf-8",
      Title: asciiHeader(msg.title),
      Tags: msg.event === "approval_pending" ? "raised_hand" : urgent ? "warning" : "robot",
      Priority: urgent ? "high" : "default",
    };
    if (msg.links) headers.Actions = `view, Approve, ${msg.links.approve}, clear=true; view, Reject, ${msg.links.reject}, clear=true`;
    return { body: msg.lines.join("\n") || msg.title, headers };
  }
  return {
    body: JSON.stringify({ event: msg.event, title: msg.title, lines: msg.lines, links: msg.links ?? null, data: msg.data }),
    headers: { "content-type": "application/json" },
  };
}

function entryLines(e: Entry): string[] {
  const lines = [`Agent: ${e.agent ?? "unknown"} · server: ${e.server}`, `Arguments: ${short(e.args)}`];
  if (e.error) lines.push(`Reason: ${short(e.error, 200)}`);
  return lines;
}

export function entryMessage(event: "blocked" | "undo" | "risky", e: Entry, original?: Entry): AlertMessage {
  const data = { entryId: e.id, ts: e.ts, server: e.server, tool: e.tool, status: e.status, agent: e.agent, args: e.args, undoOf: e.undoOf };
  if (event === "blocked") return { event, title: `Atto blocked ${e.tool}`, lines: entryLines(e), server: e.server, tool: e.tool, data };
  if (event === "undo") {
    const what = original ? `${original.server}/${original.tool}` : e.undoOf;
    return {
      event,
      title: e.status === "ok" ? `Undone: ${what}` : `Undo failed: ${what}`,
      lines: [`Undo action: ${e.server}/${e.tool} ${short(e.args, 200)}`, ...(e.error ? [`Error: ${short(e.error, 200)}`] : [])],
      server: original?.server ?? e.server,
      tool: original?.tool ?? e.tool,
      data,
    };
  }
  return { event, title: `Risky action: ${e.tool} (${e.status})`, lines: entryLines(e), server: e.server, tool: e.tool, data };
}

export function approvalMessage(a: Approval, links?: { approve: string; reject: string }, expiresAt?: number): AlertMessage {
  const data = { approvalId: a.id, server: a.server, tool: a.tool, agent: a.agent, args: a.args, decision: a.decision, decidedBy: a.decidedBy };
  if (!a.decision) {
    const lines = [`Agent: ${a.agent ?? "unknown"} · server: ${a.server}`, `Arguments: ${short(a.args)}`];
    if (expiresAt) lines.push(`Waiting until ${new Date(expiresAt).toISOString().replace("T", " ").slice(0, 16)} UTC.`);
    if (!links) lines.push("Open the Atto dashboard to approve or reject.");
    return { event: "approval_pending", title: `Approval needed: ${a.tool}`, lines, server: a.server, tool: a.tool, links, data };
  }
  const how = a.decidedBy === "timeout" ? "timed out (nobody answered)" : `${a.decision} via ${a.decidedBy ?? "dashboard"}`;
  return { event: "approval_resolved", title: `${a.tool}: ${a.decidedBy === "timeout" ? "timed out" : a.decision}`, lines: [`${a.server}/${a.tool} ${how}.`], server: a.server, tool: a.tool, data };
}

// ---------- delivery ----------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class HttpStatusError extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

export const webhookSender: Sender = async (alert, msg, signal) => {
  const url = interpolateEnv(alert.url ?? "");
  if (!/^https?:\/\//.test(url)) throw new Error("webhook URL is empty or not http(s) (is its ${VAR} set?)");
  const { body, headers } = formatWebhook(alert.format as Exclude<AlertConfig["format"], "email">, msg);
  const res = await fetch(url, { method: "POST", headers: { ...headers, ...(interpolateRecord(alert.headers) ?? {}) }, body, signal });
  await res.arrayBuffer().catch(() => undefined);
  if (!res.ok) throw new HttpStatusError(res.status);
  return res.status;
};

/** Values that must never appear in logs for this alert. */
function alertSecrets(alert: ResolvedAlert): string[] {
  const out: string[] = [];
  if (alert.url) out.push(interpolateEnv(alert.url));
  if (alert.format === "email") out.push(...smtpSecrets(process.env[alert.smtpUrlEnv]));
  return out.filter((s) => s.length >= 4);
}

/** Never throws, never waits on the caller: alerts are best-effort side channels. */
export function attachAlerts(store: AttoStore, config: LoadedConfig, opts: AlertOptions = {}) {
  const timeoutMs = opts.timeoutMs ?? 5000;
  const retries = opts.retries ?? 3;
  const backoffMs = opts.backoffMs ?? 500;
  const senders: Record<string, Sender> = {
    slack: webhookSender,
    discord: webhookSender,
    ntfy: webhookSender,
    json: webhookSender,
    email: emailSender(),
    ...opts.senders,
  };
  const redact: Redactor = makeRedactor(config.redact);
  const alerts: ResolvedAlert[] = config.alerts.map((a, i) => ({ ...a, name: a.name ?? `${a.format}-${i + 1}` }));
  const inflight = new Set<Promise<DeliveryResult>>();
  const secret = linkSecret(config.alertSecretEnv);
  if (alerts.some((a) => a.events.includes("approval_pending")) && !secret) {
    process.stderr.write(`[atto-mcp] alerts: $${config.alertSecretEnv} is not set (32+ characters), so approval alerts will not carry approve/reject links\n`);
  }

  /** Strip anything secret-looking, including the webhook URL or SMTP credentials, from error text. */
  const cleanError = (alert: ResolvedAlert, err: unknown) => {
    let text = err instanceof Error ? `${err.message}${err.cause instanceof Error ? `: ${err.cause.message}` : ""}` : String(err);
    for (const secret of alertSecrets(alert)) text = text.split(secret).join("[secret]");
    return String(redact(text)).slice(0, 300);
  };

  async function deliver(alert: ResolvedAlert, raw: AlertMessage): Promise<DeliveryResult> {
    const msg = redact(raw) as AlertMessage;
    // Links are signed capability URLs we created; keep them intact.
    if (raw.links) msg.links = raw.links;
    const send = senders[alert.format];
    let attempts = 0;
    let httpStatus: number | null = null;
    let error: string | null = null;
    while (attempts <= retries) {
      attempts++;
      try {
        httpStatus = send ? await send(alert, msg, AbortSignal.timeout(timeoutMs)) : null;
        if (!send) throw new Error(`no sender for format "${alert.format}"`);
        error = null;
        break;
      } catch (err) {
        httpStatus = err instanceof HttpStatusError ? err.status : null;
        error = cleanError(alert, err);
        // Client errors (bad URL, bad payload) won't fix themselves; 408/429 might.
        if (httpStatus && httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 && httpStatus !== 429) break;
        if (!send) break;
        if (attempts <= retries) await sleep(backoffMs * 2 ** (attempts - 1));
      }
    }
    const result = { alert: alert.name, ok: error === null, attempts, httpStatus, error };
    try {
      store.logDelivery({ ...result, event: raw.event });
    } catch {
      // store may already be closed during shutdown
    }
    if (!result.ok) process.stderr.write(`[atto-mcp] alert "${alert.name}" (${raw.event}) failed after ${attempts} attempt(s): ${error}\n`);
    return result;
  }

  const track = (p: Promise<DeliveryResult>) => {
    inflight.add(p);
    p.finally(() => inflight.delete(p));
    return p;
  };

  function dispatch(msg: AlertMessage) {
    for (const alert of alerts) {
      if (msg.event !== "test" && !alert.events.includes(msg.event)) continue;
      if (alert.server && msg.server && !globToRegExp(alert.server).test(msg.server)) continue;
      if (msg.event === "risky" && !(alert.risky ?? DEFAULT_RISKY).some((g) => globToRegExp(g).test(msg.tool ?? ""))) continue;
      void track(deliver(alert, msg));
    }
  }

  const unsubs: Array<() => void> = [];
  if (alerts.length) {
    unsubs.push(
      store.onAppend((entry) => {
        if (entry.status === "blocked") return dispatch(entryMessage("blocked", entry));
        if (entry.undoOf) return dispatch(entryMessage("undo", entry, store.get(entry.undoOf)));
        if (entry.kind === "tool") dispatch(entryMessage("risky", entry));
      }),
      store.onApproval((ev) => {
        if (ev.type === "created") {
          const expiresAt = Date.parse(ev.approval.createdAt) + config.approvalTimeoutMs;
          const links = secret ? approvalLinks(config.publicUrl, secret, ev.approval.id, expiresAt) : undefined;
          dispatch(approvalMessage(ev.approval, links, expiresAt));
        } else {
          dispatch(approvalMessage(ev.approval));
        }
      }),
    );
  }

  return {
    alerts,
    /** Sends a test message to every alert (or the named one) and waits for the results. */
    async test(name?: string): Promise<DeliveryResult[]> {
      const targets = alerts.filter((a) => !name || a.name === name);
      const msg: AlertMessage = {
        event: "test",
        title: "Atto test alert",
        lines: ["If you can read this, Atto can reach you here.", `Dashboard: ${config.publicUrl}`],
        data: { test: true },
      };
      return Promise.all(targets.map((a) => track(deliver(a, msg))));
    },
    async flush() {
      while (inflight.size) await Promise.all([...inflight]);
    },
    stop() {
      unsubs.forEach((u) => u());
    },
  };
}
