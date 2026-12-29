/**
 * What `content.describe` does: the description of a collection or a Single as the person may know
 * it, from the handle the run path gives; which of the fields shown a list can be filtered and
 * sorted by; and an answer kept to a size.
 *
 * Whether a list takes a name is asked of the list itself, with a filter no entry matches, so it
 * is the read's own answer for this person and never a second list of what can be filtered.
 *
 * Loaded when it runs, never with the command line.
 *
 * @module operations/core/content/describe
 * @experimental
 */
import { queryRefusalProblems } from "../../../domains/collections/services/collection-query/refusals";
import type { DescribedField } from "../../../domains/schema/describe/describe-source";
import { NextlyError } from "../../../errors/nextly-error";
import type { OperationContext, OperationSite } from "../../definition";

import { fieldsRefused } from "./field-names";
import {
  SHORTENINGS,
  type DescribedOutputField,
  type DescribeInput,
  type DescribeOutput,
} from "./input";

/** The size an answer is kept to, in characters of its JSON. */
export const DESCRIPTION_SIZE = 24_000;

/** How many of a field's choices a shortened answer shows. */
const CHOICES_SHOWN = 20;

/** How much of a help text is shown. */
const HELP_SHOWN = 300;

/** How many names one question to the list holds, so no query grows with the schema. */
const NAMES_ASKED = 50;

/** An ID no entry has: a question with it reads nothing. */
const NO_ENTRY = "00000000-0000-0000-0000-000000000000";

type Handle = OperationSite["nextly"];

/** The names of `names` the list refuses, as `ask` puts them to it, by where the refusal says they are. */
async function refusedOf(
  names: readonly string[],
  ask: (names: readonly string[]) => Promise<unknown>
): Promise<ReadonlySet<string>> {
  const refused = new Set<string>();
  let left = names;
  while (left.length > 0) {
    try {
      await ask(left);
      return refused;
    } catch (error) {
      const paths = queryRefusalProblems(error)?.map(({ path }) => path);
      if (paths === undefined) throw error;
      const named = left.filter(name =>
        paths.some(path => path === name || path.endsWith(`.${name}`))
      );
      // A refusal that names none of them: each is asked on its own, and one alone is the one.
      if (named.length === 0) {
        if (left.length === 1) return new Set([...refused, ...left]);
        for (const name of left) {
          for (const each of await refusedOf([name], ask)) refused.add(each);
        }
        return refused;
      }
      for (const name of named) refused.add(name);
      left = left.filter(name => !refused.has(name));
    }
  }
  return refused;
}

/** Which of `paths` a list of `collection` can be filtered by, and sorted by, for this person. */
async function listTakes(
  nextly: Handle,
  collection: string,
  paths: readonly string[]
): Promise<{ filter: ReadonlySet<string>; sort: ReadonlySet<string> }> {
  const filter = new Set<string>();
  const sort = new Set<string>();
  const nothing = { id: { equals: NO_ENTRY } };
  const read = {
    collection,
    limit: 1,
    select: { id: true },
    depth: 0,
  } as const;
  for (let from = 0; from < paths.length; from += NAMES_ASKED) {
    const names = paths.slice(from, from + NAMES_ASKED);
    const unfiltered = await refusedOf(names, asked =>
      nextly.find({
        ...read,
        where: {
          and: [nothing, ...asked.map(name => ({ [name]: { exists: true } }))],
        },
      })
    );
    const unsorted = await refusedOf(names, asked =>
      nextly.find({
        ...read,
        where: nothing,
        sort: asked.join(","),
        unknownSort: "refuse",
      })
    );
    for (const name of names) {
      if (!unfiltered.has(name)) filter.add(name);
      if (!unsorted.has(name)) sort.add(name);
    }
  }
  return { filter, sort };
}

/** `text` cut to `most` characters, marked where it was. */
const cutTo = (text: string, most: number): string =>
  text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text;

/** A field as the answer shows it, before anything is left out for size. */
function shownField(
  field: DescribedField,
  takes: { readonly filter: boolean; readonly sort: boolean }
): DescribedOutputField {
  const { help, choices, linksTo, holds, accepts, ...rest } = field;
  return {
    ...rest,
    ...(help === undefined ? {} : { help: cutTo(help, HELP_SHOWN) }),
    ...(takes.filter ? { filter: true as const } : {}),
    ...(takes.sort ? { sort: true as const } : {}),
    ...(choices === undefined
      ? {}
      : { choices: choices.map(choice => ({ ...choice })) }),
    ...(linksTo === undefined ? {} : { linksTo: [...linksTo] }),
    ...(holds === undefined ? {} : { holds: [...holds] }),
    ...(accepts === undefined ? {} : { accepts: [...accepts] }),
  };
}

/** `field` without the properties `names`. */
function without(
  field: DescribedOutputField,
  ...names: (keyof DescribedOutputField)[]
): DescribedOutputField {
  const left: readonly string[] = names;
  return Object.fromEntries(
    Object.entries(field).filter(([key]) => !left.includes(key))
  ) as DescribedOutputField;
}

/** `field` with at most `most` choices, saying how many it doesn't show. */
function fewerChoices(
  field: DescribedOutputField,
  most: number
): DescribedOutputField {
  const { choices, moreChoices = 0 } = field;
  if (choices === undefined || choices.length <= most) return field;
  const rest = without(field, "choices");
  return {
    ...rest,
    ...(most > 0 ? { choices: choices.slice(0, most) } : {}),
    moreChoices: moreChoices + choices.length - most,
  };
}

/** What each step leaves out of a field. What says how a field is found is never left out. */
const STEPS: Readonly<
  Record<
    (typeof SHORTENINGS)[number],
    (field: DescribedOutputField) => DescribedOutputField
  >
> = {
  help: field => without(field, "help"),
  "more choices": field => fewerChoices(field, CHOICES_SHOWN),
  labels: field => ({
    ...without(field, "label"),
    ...(field.choices === undefined
      ? {}
      : { choices: field.choices.map(({ value }) => ({ value })) }),
  }),
  "names inside": field => without(field, "holds", "accepts"),
  choices: field => fewerChoices(field, 0),
  marks: ({ name, type }) => ({ name, type }),
};

/**
 * `whole` within `size`: as it is where it fits, else with one kind of thing after another left
 * out of every field, each said in `shortened`. Every field stays, so a person can ask for one.
 */
export function withinSize(
  whole: DescribeOutput,
  size: number = DESCRIPTION_SIZE
): DescribeOutput {
  let shown = whole;
  const shortened: (typeof SHORTENINGS)[number][] = [];
  for (const step of SHORTENINGS) {
    if (JSON.stringify(shown).length <= size) break;
    const fields = shown.fields.map(STEPS[step]);
    // A step that leaves nothing out is not said.
    if (JSON.stringify(fields) === JSON.stringify(shown.fields)) continue;
    shortened.push(step);
    shown = { ...shown, fields, shortened: [...shortened] };
  }
  return shown;
}

/** Describes the collection or Single `input` names. */
export async function describeContent(
  context: OperationContext,
  input: DescribeInput
): Promise<DescribeOutput> {
  if (context.site === null) {
    throw NextlyError.internal({
      logContext: {
        reason: "content-operation-without-site",
        door: context.door,
      },
    });
  }
  const { nextly } = context.site;
  const { collection, single, field } = input;
  const slug = collection ?? single ?? "";
  const answer = await nextly.fields.describe({
    ...(collection === undefined ? { single: slug } : { collection: slug }),
    ...(field === undefined ? {} : { field }),
  });
  if (answer.kind === "no-such-field") {
    throw fieldsRefused(
      {
        source: {
          kind: collection === undefined ? "single" : "collection",
          slug,
        },
      },
      [field ?? ""]
    );
  }
  if (answer.kind === "no-such-source") {
    throw NextlyError.notFound({
      message: `\`${slug}\` has no fields that you may read.`,
      logContext: { reason: "content-describe-nothing" },
    });
  }
  const { MAY_LEAVE_OUT } = await import(
    "../../../domains/schema/describe/describe-source"
  );
  const { itself, ...source } = answer.source;
  const pathOf = (name: string): string => {
    if (field === undefined) return name;
    return itself === true ? field : `${field}.${name}`;
  };
  const values = source.fields.filter(
    each => each.holds === undefined && each.accepts === undefined
  );
  // A Single is read whole: there is no list of it to filter or sort.
  const takes =
    collection === undefined
      ? { filter: new Set<string>(), sort: new Set<string>() }
      : await listTakes(
          nextly,
          collection,
          values.map(each => pathOf(each.name))
        );
  return withinSize({
    ...source,
    languages: [...source.languages],
    system: [...source.system],
    fields: source.fields.map(each =>
      shownField(each, {
        filter: takes.filter.has(pathOf(each.name)),
        sort: takes.sort.has(pathOf(each.name)),
      })
    ),
    note: MAY_LEAVE_OUT,
  });
}
