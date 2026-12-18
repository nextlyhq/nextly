/**
 * What a marked block's condition tab says on the canvas, and its glyph: who
 * sees the block, or, in a component's own view, that pages show it only
 * where they choose to.
 *
 * @module canvas-condition-words
 */
import { AlertCircle, CircleCheck, EyeOff, Split } from "lucide-react";
import * as React from "react";

/**
 * What a marked block's badge says about who sees it: conditional, conditions
 * the page can't check, shown for the previewed entry, or hidden by default,
 * a component's block a page shows only where it or its variant says so.
 */
export type ConditionMarkKind =
  | "conditional"
  | "unchecked"
  | "shown"
  | "hidden";

/** Whether a marked block's attribute names a kind its tab can say. */
export function isConditionMarkKind(
  value: string | null
): value is ConditionMarkKind {
  return (
    value === "conditional" ||
    value === "unchecked" ||
    value === "shown" ||
    value === "hidden"
  );
}

/** The words on a marked block's badge. */
export function conditionWords(
  condition: ConditionMarkKind,
  shownLabel: string
): string {
  if (condition === "unchecked") return "Can’t be checked";
  if (condition === "hidden") return "Hidden by default";
  return condition === "shown" ? shownLabel : "Conditional";
}

/** The glyph beside the words. */
const CONDITION_ICON = {
  conditional: Split,
  unchecked: AlertCircle,
  shown: CircleCheck,
  hidden: EyeOff,
} as const;

/** One block's condition tab: its glyph, then its words. */
export function ConditionTab({
  condition,
  shownLabel,
}: {
  condition: ConditionMarkKind;
  shownLabel: string;
}): React.JSX.Element {
  const Icon = CONDITION_ICON[condition];
  return (
    <span className="nx-canvas-mark__tab" data-tab={condition}>
      <Icon aria-hidden="true" size={12} />
      {conditionWords(condition, shownLabel)}
    </span>
  );
}
