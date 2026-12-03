/**
 * A verdict reduced to what the per-database tables state: its severity, its rule and, for a
 * warning, what would be stored. Messages are asserted where they matter, in their own cases.
 */
import type { TargetColumn } from "../column-limits";
import { checkValue } from "../check-value";

export interface VerdictShape {
  severity: "error" | "warning";
  rule: string;
  stored?: string;
}

export function verdictShape(
  column: TargetColumn,
  value: unknown
): VerdictShape | null {
  const verdict = checkValue(column, value);
  if (verdict === null) return null;
  return {
    severity: verdict.severity,
    rule: verdict.rule,
    ...(verdict.stored !== undefined ? { stored: verdict.stored } : {}),
  };
}

export const error = (rule: string): VerdictShape => ({
  severity: "error",
  rule,
});

export const warning = (rule: string, stored: string): VerdictShape => ({
  severity: "warning",
  rule,
  stored,
});
