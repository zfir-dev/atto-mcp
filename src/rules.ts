export type RuleAction = "deny" | "require-approval";

export interface Rule {
  /** Glob on the upstream tool name, e.g. "*delete*", "send_*". Case-insensitive. */
  match: string;
  action: RuleAction;
  /** Optional glob on the upstream server name. */
  server?: string;
  /**
   * What the rule applies to: "tool" (default), "resource" (match is a glob on the URI),
   * "prompt" (match is a glob on the prompt name), or "any".
   */
  kind?: "tool" | "resource" | "prompt" | "any";
  reason?: string;
}

export type RuleTargetKind = "tool" | "resource" | "prompt";

export type RuleDecision = { action: "allow" } | { action: RuleAction; rule: Rule };

export function globToRegExp(glob: string): RegExp {
  const escaped = glob.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${escaped}$`, "i");
}

export function ruleMatches(rule: Rule, server: string, tool: string, kind: RuleTargetKind = "tool"): boolean {
  const ruleKind = rule.kind ?? "tool";
  if (ruleKind !== "any" && ruleKind !== kind) return false;
  if (rule.server && !globToRegExp(rule.server).test(server)) return false;
  return globToRegExp(rule.match).test(tool);
}

/** Deny wins over require-approval; with no matching rule the call is allowed. */
export function evaluateRules(rules: Rule[], server: string, tool: string, kind: RuleTargetKind = "tool"): RuleDecision {
  const matching = rules.filter((r) => ruleMatches(r, server, tool, kind));
  const deny = matching.find((r) => r.action === "deny");
  if (deny) return { action: "deny", rule: deny };
  const approval = matching.find((r) => r.action === "require-approval");
  if (approval) return { action: "require-approval", rule: approval };
  return { action: "allow" };
}
