/**
 * Where a hidden field's value is filled from, on the page the visitor sends
 * the form from: a parameter of the page's address (a campaign's
 * `utm_source`, say), the page's path, its title, its whole address, or the
 * site that sent the visitor there.
 *
 * Filled by the plugin's page script just before a send; the field's own
 * value (`defaultValue`) is sent where the source gives nothing, or where no
 * script runs. One reading of a stored setting for every reader: the form's
 * checks, its description for a page, and the builder.
 *
 * @module config/hidden-prefill
 */
import type { FormField, HiddenFieldPrefill } from "../types";

import type { FormValidationError } from "./validate-form";

/** Every place a hidden field's value can come from, in the order offered. */
export const HIDDEN_PREFILL_SOURCES: readonly HiddenFieldPrefill["source"][] = [
  "query",
  "path",
  "title",
  "url",
  "referrer",
];

/**
 * The most characters a filled value keeps, cut there by the page script and
 * again by the server: far past any campaign tag or page address.
 */
export const PREFILL_MOST_CHARACTERS = 2000;

/**
 * A parameter name a hidden field may read: letters, digits and `_ - . [ ]`,
 * up to 100 characters, which every analytics parameter (`utm_campaign`,
 * `gclid`, `fbclid`) fits.
 */
const PARAM_NAME = /^[A-Za-z0-9_.[\]-]{1,100}$/;

/** Whether `name` is a parameter name a hidden field may read. */
export function isPrefillParam(name: string): boolean {
  return PARAM_NAME.test(name);
}

/**
 * `value` kept to {@link PREFILL_MOST_CHARACTERS}, cut between whole
 * characters: an emoji is never split into half of one.
 */
export function cutPrefillValue(value: string): string {
  const characters = Array.from(value);
  return characters.length <= PREFILL_MOST_CHARACTERS
    ? value
    : characters.slice(0, PREFILL_MOST_CHARACTERS).join("");
}

/**
 * The value a stored hidden field sends of its own, as text: its stored
 * value where it has one (text or a number), `undefined` where it has none.
 * A fixed hidden field always sends it; one filled from the page sends it
 * where the page filled nothing.
 */
export function storedHiddenValue(field: unknown): string | undefined {
  if (typeof field !== "object" || field === null) return undefined;
  const { defaultValue } = field as { defaultValue?: unknown };
  return typeof defaultValue === "string" || typeof defaultValue === "number"
    ? String(defaultValue)
    : undefined;
}

/**
 * The prefill a stored field sets, read as the page and the builder read it;
 * `undefined` for a field that isn't hidden, sets none, or sets one that
 * can't be read (the form's checks refuse that on save:
 * {@link hiddenPrefillProblems}).
 */
export function hiddenPrefillOf(
  field: unknown
): HiddenFieldPrefill | undefined {
  if (typeof field !== "object" || field === null) return undefined;
  const { type, prefill } = field as { type?: unknown; prefill?: unknown };
  if (type !== "hidden" || typeof prefill !== "object" || prefill === null) {
    return undefined;
  }
  const { source, param } = prefill as { source?: unknown; param?: unknown };
  const known = HIDDEN_PREFILL_SOURCES.find(each => each === source);
  if (known === undefined) return undefined;
  if (known !== "query") return { source: known };
  return typeof param === "string" && isPrefillParam(param)
    ? { source: known, param }
    : undefined;
}

/**
 * Why a field's prefill can't be saved, if it can't: a source not among
 * {@link HIDDEN_PREFILL_SOURCES}, or an address parameter with no usable
 * name. Read on a hidden field only; another type keeps one, unread, so a
 * type change never makes a form unsavable. One rule for a form in code
 * (`validateFormConfig`) and one saved from the admin (the forms
 * collection's writes).
 */
export function hiddenPrefillProblems(
  field: FormField,
  path: string
): FormValidationError[] {
  const prefill = (field as { prefill?: unknown }).prefill;
  if (prefill === undefined || prefill === null || field.type !== "hidden") {
    return [];
  }
  if (hiddenPrefillOf(field) !== undefined) return [];
  const source =
    typeof prefill === "object" ? (prefill as { source?: unknown }).source : "";
  return [
    source === "query"
      ? {
          path: `${path}.prefill.param`,
          message:
            "An address parameter's name holds 1 to 100 letters, digits or _ - . [ ]",
          code: "PREFILL_PARAM_INVALID",
        }
      : {
          path: `${path}.prefill.source`,
          message: `A hidden field's value comes from one of: ${HIDDEN_PREFILL_SOURCES.join(", ")}`,
          code: "PREFILL_SOURCE_INVALID",
        },
  ];
}
