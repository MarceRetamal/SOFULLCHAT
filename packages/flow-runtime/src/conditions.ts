import type { Channel } from "@sofullchat/core";
import type { Condition } from "./schema.ts";

export interface ConditionScope {
  fields: Record<string, string>;
  tags: string[];
  channel: Channel;
  now: Date;
}

function daysSince(iso: string, now: Date): number | null {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return (now.getTime() - t) / 86_400_000;
}

export function evaluate(c: Condition, s: ConditionScope): boolean {
  if ("all" in c) return c.all.every((x) => evaluate(x, s));
  if ("any" in c) return c.any.some((x) => evaluate(x, s));
  if ("not" in c) return !evaluate(c.not, s);
  if ("tag" in c) return s.tags.includes(c.tag);
  if ("channel" in c) return s.channel === c.channel;

  const v = s.fields[c.field];
  switch (c.op) {
    case "exists":
      return v !== undefined && v !== "";
    case "eq":
      return v === String(c.value);
    case "neq":
      return v !== String(c.value);
    case "contains":
      return v !== undefined && v.toLowerCase().includes(String(c.value).toLowerCase());
    case "gt":
    case "lt": {
      const a = Number(v);
      const b = Number(c.value);
      if (v === undefined || !Number.isFinite(a) || !Number.isFinite(b)) return false;
      return c.op === "gt" ? a > b : a < b;
    }
    case "days_since_gt":
    case "days_since_lt": {
      if (v === undefined) return false;
      const d = daysSince(v, s.now);
      if (d === null) return false;
      return c.op === "days_since_gt" ? d > Number(c.value) : d < Number(c.value);
    }
  }
}
