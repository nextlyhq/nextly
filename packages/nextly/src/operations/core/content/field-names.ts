/**
 * Which of a collection's or a Single's fields a run may name, in `--fields`, `--where` and
 * `--sort`.
 *
 * The read services decide what a person may read; nothing here does. What is kept here is that
 * their refusals read alike: a name the collection doesn't have, a hidden field and one the
 * person's permissions withhold are answered in the same words, so a refusal never tells someone
 * that a field they may not read exists. For that the refusal lists every name given that could
 * be any of the three, never which of them it was.
 *
 * @module operations/core/content/field-names
 * @experimental
 */
import { queryRefusalProblems } from "../../../domains/collections/services/collection-query/refusals";
import type { SensitiveFieldSource } from "../../../domains/webhooks/sensitive-fields";
import { NextlyError } from "../../../errors/nextly-error";
import {
  expandedDeclaration,
  hiddenPathsOf,
  type SourceEntity,
} from "../../../runtime/routing/declared-fields";
import { addressableFields } from "../../../shared/addressable-fields";
import { getFieldFunctions } from "../../../shared/lib/field-level-registry";

import type { ContentItem } from "./input";

/** What a read answers beside the declared fields. */
const SYSTEM_FIELDS: ReadonlySet<string> = new Set([
  "id",
  "createdAt",
  "updatedAt",
  "firstPublishedAt",
  "status",
  "_rev",
]);

/** A name a field can have; anything else is no field's, and is never handed to a read. */
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The codes the read services refuse a name in a filter or an order with. */
const NAME_REFUSALS: ReadonlySet<string> = new Set([
  "FIELD_NOT_FILTERABLE",
  "FIELD_NOT_SORTABLE",
  "FILTER_UNKNOWN_FIELD",
  "FILTER_UNFILTERABLE_PATH",
]);

/** The fields a collection or a Single declares, as far as naming one needs them. */
export interface DeclaredNames {
  readonly source: SourceEntity;
  /** Its fields, each field group's own under it. */
  readonly fields: readonly SensitiveFieldSource[];
  /** Whether its entries carry when they were made, to list the newest first by. */
  readonly dated: boolean;
  /** Whether `name` is a declared field no declaration hides. */
  declares(name: string): boolean;
  /** Whether `name` is hidden, or a password. */
  hides(name: string): boolean;
  /** Whether `name` carries a read rule of its own, which may withhold it from a person. */
  mayWithhold(name: string): boolean;
}

/** The fields `source` declares, from the registry a started site keeps. */
export async function declaredNames(
  source: SourceEntity
): Promise<DeclaredNames> {
  const declaration = await expandedDeclaration(source);
  const fields = declaration?.fields ?? [];
  const names = new Set(
    addressableFields(fields).flatMap(field =>
      "name" in field && typeof field.name === "string" ? [field.name] : []
    )
  );
  const hidden = hiddenPathsOf(fields);
  const rules = getFieldFunctions(source.kind, source.slug) ?? {};
  return {
    source,
    fields,
    dated: declaration?.timestamps.includes("createdAt") ?? false,
    declares: name => names.has(name) && !hidden.has(name),
    hides: name => hidden.has(name),
    mayWithhold: name =>
      Object.hasOwn(rules, name) && rules[name].access?.read !== undefined,
  };
}

/**
 * The selection a read of `fields` asks for: each name that could be a field's. One that is hidden
 * is left out here too, though the read withholds it whatever is selected.
 */
export function selectionOf(
  names: DeclaredNames,
  fields: readonly string[] | undefined
): Record<string, true> | undefined {
  if (fields === undefined) return undefined;
  const asked = fields.filter(
    name =>
      FIELD_NAME.test(name) && !(name in Object.prototype) && !names.hides(name)
  );
  // The ID is always read, so a selection never comes out empty, which would select everything.
  return Object.fromEntries(["id", ...asked].map(name => [name, true]));
}

/** `item` with only `fields`, in the order they were named, where some are. */
export function pickedFields(
  item: ContentItem,
  fields: readonly string[] | undefined
): ContentItem {
  if (fields === undefined) return item;
  return Object.fromEntries(
    fields
      .filter(name => Object.hasOwn(item, name))
      .map(name => [name, item[name]])
  );
}

/**
 * The refusal of names that are no field the person may use. `given` are the names it may be
 * about: with several it says that not every one is a field, and not which.
 */
export function fieldsRefused(
  names: Pick<DeclaredNames, "source">,
  given: readonly string[]
): NextlyError {
  const quoted = [...new Set(given)].map(name => `\`${name}\``);
  const { kind, slug } = names.source;
  return NextlyError.invalidInput({
    message: `${
      quoted.length === 1
        ? `${quoted[0]} is not a field of \`${slug}\` you can use here.`
        : `Not every one of these is a field of \`${slug}\` you can use here: ${quoted.join(", ")}.`
    } A name the ${kind === "single" ? "Single" : "collection"} doesn't have, a hidden field and a field your permissions withhold are all refused alike.`,
    logContext: { reason: "content-field-not-usable", slug },
  });
}

/**
 * Refuses `fields` where one is no field the person may read, once the read has answered `items`.
 *
 * What the read handed over is the answer for a field an entry carries. One that no entry carries
 * is unknown, hidden, withheld from this person, or simply on no entry of the page; `withheld`
 * asks the read services which, for a field with a read rule, so an empty page refuses a withheld
 * field as it refuses an unknown one.
 *
 * With no entry to go by, the services answer for no one a field that has both a read rule and an
 * `afterRead` hook, so on an empty page naming one is refused to those who may read it too.
 */
export async function assertFieldsReadable(
  names: DeclaredNames,
  fields: readonly string[] | undefined,
  items: readonly ContentItem[],
  withheld: (name: string) => Promise<boolean>
): Promise<void> {
  const refused: string[] = [];
  for (const name of fields ?? []) {
    if (items.some(item => Object.hasOwn(item, name))) continue;
    if (SYSTEM_FIELDS.has(name) && items.length === 0) continue;
    const known =
      names.declares(name) &&
      (!names.mayWithhold(name) || !(await withheld(name)));
    if (!known) refused.push(name);
  }
  if (refused.length > 0) throw fieldsRefused(names, refused);
}

/** Whether a read refused a name in its filter or its order, whatever the reason. */
export function refusesAName(error: unknown): boolean {
  return (queryRefusalProblems(error) ?? []).some(problem =>
    NAME_REFUSALS.has(problem.code)
  );
}

/** Whether anyone who may read the entries may use `name`, so that naming it can't be the fault. */
function openToAll(names: DeclaredNames, name: string): boolean {
  if (SYSTEM_FIELDS.has(name)) return true;
  if (!names.declares(name) || names.mayWithhold(name)) return false;
  const field = addressableFields(names.fields).find(
    each => "name" in each && each.name === name
  ) as { fields?: unknown; blocks?: unknown } | undefined;
  // A container is judged with the fields inside it, which can be withheld apart from it.
  return field?.fields === undefined && field?.blocks === undefined;
}

/**
 * What a read's refusal of its filter or its order is answered with.
 *
 * - A name refused: the one refusal of a name, over every name given that could be at fault.
 * - Another fault, such as text given for a date: that fault, unless one of those names is refused
 *   too (`refuses` asks the read services with them alone). The services judge a withheld field
 *   before a fault like that and an unknown one after it, so the fault alone would tell them apart.
 * - Anything else, which is no refusal of the query: the error itself.
 */
export async function queryRefusal(
  names: DeclaredNames,
  error: unknown,
  given: readonly string[],
  refuses: (suspects: readonly string[]) => Promise<boolean>
): Promise<unknown> {
  const problems = queryRefusalProblems(error);
  if (problems === undefined) return error;
  const suspects = given.filter(name => !openToAll(names, name));
  if (refusesAName(error)) {
    return fieldsRefused(names, suspects.length > 0 ? suspects : given);
  }
  if (suspects.length > 0 && (await refuses(suspects))) {
    return fieldsRefused(names, suspects);
  }
  return filterRefused(problems);
}

/** The refusal of a filter or an order for what it says, in the read services' own words. */
export function filterRefused(
  problems: readonly { readonly message: string }[]
): NextlyError {
  return NextlyError.invalidInput({
    message: `The filter or the order can't be used. ${problems.map(problem => problem.message).join(" ")}`,
    logContext: { reason: "content-filter-refused" },
  });
}
