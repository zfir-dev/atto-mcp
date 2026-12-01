/**
 * Tiny templates for undo argument mappings.
 *
 *   "{{args.id}}"                                  -> value of args.id (type preserved)
 *   "note-{{result.structuredContent.id}}"         -> string interpolation
 *   "{{result.content[0].text | match:note (\\w+)}}" -> first capture group of a regex
 *   "{{result.content[0].text | json:id}}"          -> parse JSON text, then read a path
 *
 * Paths are dot/bracket paths into { args, result } of the original entry.
 */
export class TemplateError extends Error {}

const WHOLE = /^\{\{\s*([^}]+?)\s*\}\}$/;
const ANY = /\{\{\s*([^}]+?)\s*\}\}/g;

export function getPath(root: unknown, path: string): unknown {
  const parts = path.match(/[^.[\]]+|\[\d+\]/g) ?? [];
  let cur: unknown = root;
  for (const raw of parts) {
    const key = raw.startsWith("[") ? Number(raw.slice(1, -1)) : raw;
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined;
    cur = (cur as Record<string | number, unknown>)[key];
  }
  return cur;
}

function evaluate(expr: string, ctx: Record<string, unknown>): unknown {
  const [pathPart, ...filters] = expr.split(/\s*\|\s*/);
  let value = getPath(ctx, pathPart.trim());
  if (value === undefined) throw new TemplateError(`"${pathPart.trim()}" is not in the original call`);
  for (const f of filters) {
    const idx = f.indexOf(":");
    const name = idx === -1 ? f : f.slice(0, idx);
    const arg = idx === -1 ? "" : f.slice(idx + 1);
    if (name === "match") {
      const m = String(value).match(new RegExp(arg));
      if (!m) throw new TemplateError(`/${arg}/ did not match "${String(value).slice(0, 80)}"`);
      value = m[1] ?? m[0];
    } else if (name === "json") {
      try {
        value = JSON.parse(String(value));
      } catch {
        throw new TemplateError(`"${pathPart.trim()}" is not JSON`);
      }
      if (arg) value = getPath(value, arg);
      if (value === undefined) throw new TemplateError(`"${arg}" is not in the parsed JSON`);
    } else {
      throw new TemplateError(`unknown filter "${name}"`);
    }
  }
  return value;
}

export function renderTemplate(template: unknown, ctx: Record<string, unknown>): unknown {
  if (typeof template === "string") {
    const whole = template.match(WHOLE);
    if (whole) return evaluate(whole[1], ctx);
    return template.replace(ANY, (_, expr: string) => {
      const v = evaluate(expr, ctx);
      return typeof v === "string" ? v : JSON.stringify(v);
    });
  }
  if (Array.isArray(template)) return template.map((t) => renderTemplate(t, ctx));
  if (template && typeof template === "object") {
    return Object.fromEntries(Object.entries(template).map(([k, v]) => [k, renderTemplate(v, ctx)]));
  }
  return template;
}
