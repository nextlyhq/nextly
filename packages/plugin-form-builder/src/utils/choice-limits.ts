/**
 * How many choices a set of checkboxes (a dropdown taking several) asks
 * for, and the words that say so: under the field before anything is
 * ticked, and as the reason a count outside it is refused, by the server
 * and by the page's script alike.
 *
 * @module utils/choice-limits
 */
import type { AnyFormField } from "../types";

import { BUILT_IN_VISITOR_WORDS, type VisitorWords } from "./visitor-words";

/** A field's limits, each a whole number of at least one, `min` ≤ `max`. */
export interface PickLimits {
  readonly min?: number;
  readonly max?: number;
}

/** A whole number of at least one, or `undefined`. */
function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 1
    ? value
    : undefined;
}

/**
 * The limits a field asks for, or `undefined` where it asks for none: only a
 * dropdown taking several does, and only limits that can be met (a `max`
 * under its `min` is left out, as the form's own check refuses to save it).
 */
export function pickLimitsOf(field: AnyFormField): PickLimits | undefined {
  const raw = field as { allowMultiple?: unknown; choiceLimits?: unknown };
  if (field.type !== "select" || raw.allowMultiple !== true) return undefined;
  if (typeof raw.choiceLimits !== "object" || raw.choiceLimits === null) {
    return undefined;
  }
  const limits = raw.choiceLimits as { min?: unknown; max?: unknown };
  const min = count(limits.min);
  const max = count(limits.max);
  if (min === undefined && max === undefined) return undefined;
  if (min !== undefined && max !== undefined && max < min) return { min };
  return {
    ...(min === undefined ? {} : { min }),
    ...(max === undefined ? {} : { max }),
  };
}

/** `template` with its `{min}` and `{max}` filled. */
function filled(template: string, limits: PickLimits): string {
  return template
    .replaceAll("{min}", String(limits.min ?? ""))
    .replaceAll("{max}", String(limits.max ?? ""));
}

/** Which word says each shape of the rule, refused and as a hint. */
const RULE_WORDS: Readonly<
  Record<
    "refusal" | "hint",
    Record<"range" | "atLeast" | "atMost" | "exactly", keyof VisitorWords>
  >
> = {
  refusal: {
    range: "picksRange",
    atLeast: "picksAtLeast",
    atMost: "picksAtMost",
    exactly: "picksExactly",
  },
  hint: {
    range: "hintRange",
    atLeast: "hintAtLeast",
    atMost: "hintAtMost",
    exactly: "hintExactly",
  },
};

/**
 * The rule in words: `"refusal"` as a count outside it is refused
 * ("Please choose 2 to 3."), `"hint"` as it is said under the field
 * ("Choose 2 to 3.").
 */
export function pickRuleWords(
  limits: PickLimits,
  as: "refusal" | "hint",
  words: VisitorWords = BUILT_IN_VISITOR_WORDS.en
): string {
  const { min, max } = limits;
  const shape =
    min !== undefined && max !== undefined
      ? min === max
        ? "exactly"
        : "range"
      : min !== undefined
        ? "atLeast"
        : "atMost";
  return filled(words[RULE_WORDS[as][shape]], limits);
}

/**
 * Why `picked` choices are refused under `limits`, or `undefined` where the
 * count fits. None picked is left to whether the field is required.
 */
export function pickCountRefusal(
  picked: number,
  limits: PickLimits,
  words?: VisitorWords
): string | undefined {
  if (picked === 0) return undefined;
  const under = limits.min !== undefined && picked < limits.min;
  const over = limits.max !== undefined && picked > limits.max;
  return under || over ? pickRuleWords(limits, "refusal", words) : undefined;
}
