/**
 * What a problem with some input says: where it is, and what is needed there.
 *
 * @module domains/schema/describe/input-places
 */
import { currentFieldGroupTypeKey } from "../../field-groups/storage/field-group-type-key";

import type { DescribedField } from "./describe-source";

export type Item = Record<string, unknown>;

/** One thing wrong with what was given, and what is needed in its place. */
export interface InputProblem {
  /** Where, as `seo.title` or `rows[0].word`; `removeRows[0]` for a removal that was asked for. */
  readonly path: string;
  readonly code: string;
  readonly message: string;
  /** What to give there, where that can be said. */
  readonly needs?: string;
}

/** A place in what was given: the names and list positions that lead to it. */
export type Steps = readonly (string | number)[];

/** How many names an answer lists. */
const NAMES_SAID = 50;

export const isItem = (value: unknown): value is Item =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const rowId = (row: unknown): string | undefined =>
  isItem(row) && typeof row.id === "string" && row.id !== ""
    ? row.id
    : undefined;

/** `steps` as a refusal writes them: `rows[0].word`. */
export function pathOf(steps: Steps): string {
  return steps.reduce<string>((path, step) => {
    if (typeof step === "number") return `${path}[${step}]`;
    return path === "" ? step : `${path}.${step}`;
  }, "");
}

/** `path` and each place it is in, the innermost first; the whole, which has no path, last. */
export function* placesAround(path: string): Generator<string> {
  yield path;
  for (let at = path.length - 1; at > 0; at -= 1) {
    if (path[at] === "." || path[at] === "[") yield path.slice(0, at);
  }
  if (path !== "") yield "";
}

/** `names` as a sentence lists them, and that there are more. */
export function listed(names: readonly string[]): string {
  const said = names.slice(0, NAMES_SAID).join(", ");
  const more = names.length - NAMES_SAID;
  return more > 0 ? `${said} and ${more} more` : said;
}

/** `one` as what a list of them needs. */
export const listOf = (field: DescribedField, one: string): string =>
  field.many ? `a list, each ${one}` : one;

const PLAIN_NEEDS: Readonly<Record<string, string>> = {
  number: "a number",
  checkbox: "true or false",
  date: "a date as text, such as 2026-12-31 or 2026-12-31T09:00:00Z",
  email: "an email address as text",
  json: "any JSON value",
  richText:
    'Markdown, as text, or rich text as it is stored: {"root":{"type":"root","children":[...]}}',
};

/** What `field` takes, in words. */
export function needsOf(field: DescribedField): string {
  const { choices, linksTo, holds, accepts, type } = field;
  if (choices !== undefined) {
    const values = listed(choices.map(({ value }) => value));
    return listOf(field, `one of: ${values}`);
  }
  if (type === "relationship" || type === "upload") {
    const targets = linksTo ?? [];
    return listOf(
      field,
      targets.length === 0
        ? "the ID of an entry"
        : `the ID of an entry of ${targets.join(" or ")}`
    );
  }
  if (accepts !== undefined) {
    return listOf(
      field,
      `an object with ${currentFieldGroupTypeKey}, one of: ${listed(accepts)}`
    );
  }
  if (holds !== undefined) {
    return listOf(field, `an object with any of: ${listed(holds)}`);
  }
  return listOf(field, PLAIN_NEEDS[type] ?? "text");
}
