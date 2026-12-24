/**
 * How a native post's values for one field make its answer, as the
 * plugin's JSON address takes a submission's `data`: one rule, which the
 * provider's native post reads (`submittedData`) and the plugin's page
 * script carries as written (`condition-script`), so a page reads each
 * answer as the server does.
 *
 * @module form-provider/posted-answer
 */
import type { FormFieldDescription } from "@nextlyhq/plugin-sdk/blocks";

/**
 * How a field's posted values make its answer: a ticked box (`box`), every
 * value sent (`all`), or the last one sent (`last`).
 */
export type PostedShape = "box" | "all" | "last";

/**
 * {@link PostedShape} for a described field: a lone checkbox is a ticked
 * box, whatever it sends; a set of checkboxes, or a file field taking
 * several (the ids of every file the page's script uploaded), every value;
 * anything else its last, since a widget filling the answer writes after the
 * page's own empty input.
 */
export function postedShapeOf(field: FormFieldDescription): PostedShape {
  if (field.kind === "checkbox" && field.options === undefined) return "box";
  if (
    field.kind === "checkbox" ||
    (field.kind === "file" && field.maxFiles !== undefined)
  ) {
    return "all";
  }
  return "last";
}

/**
 * A field's answer from the values posted for it, none of them empty, by
 * its {@link PostedShape}. Reads nothing outside itself.
 */
export function postedAnswer(
  shape: string,
  values: readonly string[]
): unknown {
  if (shape === "box") return "on";
  if (shape === "all") return values;
  return values[values.length - 1];
}

/** The functions above that the page script carries as written. */
export const POSTED_ANSWER_RULES: readonly ((...args: never[]) => unknown)[] = [
  postedAnswer,
];
