import nodemailer from "nodemailer";
import type { AlertMessage, ResolvedAlert, Sender } from "./alerts.js";

/**
 * Email alerts through the user's own SMTP server.
 * The server comes from an environment variable (default ATTO_SMTP_URL):
 *   smtps://user:app-password@smtp.example.com:465   (TLS from the start)
 *   smtp://user:app-password@smtp.example.com:587    (STARTTLS)
 */
export function smtpSecrets(url: string | undefined): string[] {
  if (!url) return [];
  const out = [url];
  try {
    const u = new URL(url);
    if (u.password) out.push(u.password, decodeURIComponent(u.password));
  } catch {
    // not a URL; the whole value is still scrubbed
  }
  return out;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function emailContent(msg: AlertMessage): { subject: string; text: string; html: string } {
  const subject = `[Atto] ${msg.title}`.replace(/[\r\n]+/g, " ").slice(0, 200);
  const text = [
    msg.title,
    "",
    ...msg.lines,
    ...(msg.links ? ["", `Approve: ${msg.links.approve}`, `Reject:  ${msg.links.reject}`, "", "Each link asks you to confirm, works once and expires."] : []),
    "",
    "-- ",
    "Sent by Atto",
  ].join("\n");
  const button = (href: string, label: string, color: string) =>
    `<a href="${esc(href)}" style="display:inline-block;padding:10px 18px;margin-right:8px;border-radius:6px;background:${color};color:#fff;text-decoration:none;font-weight:600">${label}</a>`;
  const html = `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#1f2937;max-width:560px">
<h2 style="font-size:18px;margin:0 0 12px">${esc(msg.title)}</h2>
${msg.lines.map((l) => `<p style="margin:4px 0;white-space:pre-wrap">${esc(l)}</p>`).join("\n")}
${msg.links ? `<p style="margin:18px 0 6px">${button(msg.links.approve, "Approve", "#0f766e")}${button(msg.links.reject, "Reject", "#b91c1c")}</p><p style="color:#6b7280;font-size:12px">Each link asks you to confirm, works once and expires.</p>` : ""}
<p style="color:#9ca3af;font-size:12px;margin-top:24px">Sent by Atto</p>
</body></html>`;
  return { subject, text, html };
}

type Transport = ReturnType<typeof nodemailer.createTransport>;

export function emailSender(env: NodeJS.ProcessEnv = process.env): Sender {
  const transports = new Map<string, Transport>();
  return async (alert: ResolvedAlert, msg: AlertMessage, signal: AbortSignal) => {
    const url = env[alert.smtpUrlEnv];
    if (!url) throw new Error(`$${alert.smtpUrlEnv} is not set`);
    if (!/^smtps?:\/\//.test(url)) throw new Error(`$${alert.smtpUrlEnv} must start with smtp:// or smtps://`);
    let transport = transports.get(url);
    if (!transport) {
      transport = nodemailer.createTransport({ url, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 15_000 } as never);
      transports.set(url, transport);
    }
    const { subject, text, html } = emailContent(msg);
    const send = transport.sendMail({ from: alert.from, to: alert.to, subject, text, html });
    const aborted = new Promise<never>((_, reject) => {
      if (signal.aborted) reject(new Error("timed out"));
      signal.addEventListener("abort", () => reject(new Error("timed out")), { once: true });
    });
    await Promise.race([send, aborted]);
    return null;
  };
}
