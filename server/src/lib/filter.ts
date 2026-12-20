import { z } from "zod";

export const filterRuleSchema = z.object({
  path: z
    .string()
    .min(1)
    .max(200)
    .regex(/^(body|headers)(\.[^.\s]+)*$/, "Path must start with body or headers, e.g. body.type or headers.x-github-event"),
  op: z.enum(["eq", "neq", "exists", "contains", "in"]),
  value: z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number()]))]).optional(),
});

export const filterSchema = z.array(filterRuleSchema).max(20);
export type FilterRule = z.infer<typeof filterRuleSchema>;

export function getPath(target: unknown, path: string): unknown {
  let cur: unknown = target;
  for (const key of path.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = Array.isArray(cur) && /^\d+$/.test(key) ? cur[Number(key)] : (cur as Record<string, unknown>)[key];
  }
  return cur;
}

function loosely(a: unknown, b: unknown): boolean {
  if (typeof a === "number" || typeof b === "number") return Number(a) === Number(b);
  return String(a) === String(b);
}

/** Every rule must match (logical AND). An empty rule list matches everything. */
export function matchesFilter(rules: FilterRule[], ctx: { body: unknown; headers: Record<string, unknown> }): boolean {
  return rules.every((rule) => {
    const actual = getPath(ctx, rule.path);
    switch (rule.op) {
      case "exists":
        return actual !== undefined && actual !== null;
      case "eq":
        return actual !== undefined && loosely(actual, rule.value);
      case "neq":
        return actual === undefined || !loosely(actual, rule.value);
      case "contains":
        if (Array.isArray(actual)) return actual.some((v) => loosely(v, rule.value));
        return typeof actual === "string" && actual.includes(String(rule.value ?? ""));
      case "in":
        return Array.isArray(rule.value) && actual !== undefined && rule.value.some((v) => loosely(actual, v));
    }
  });
}
