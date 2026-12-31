/**
 * What `content.list` and `content.get` are given, and what they answer: the collection or Single
 * by its slug, and the same options for every one of them.
 *
 * Field names, the filter and the order are judged by the run, which knows the collection and the
 * person; here they are only text.
 *
 * @module operations/core/content/input
 * @experimental
 */
import { z } from "zod";

import { LIST_PAGE_META } from "../list-page";

import { cursorRead, listFingerprint, PAGE_MOST } from "./cursor";

/** What a run is asked for beside the collection or Single, shared by both reads. */
const SHOWN = {
  status: z
    .enum(["published", "draft", "all"])
    .optional()
    .describe("published (unless given), draft, or all"),
  locale: z
    .string()
    .min(1)
    .max(35)
    .optional()
    .describe("One language, by its code"),
  fields: z
    .array(z.string().min(1).max(200))
    .min(1, { message: "names no field; name at least one" })
    .max(200)
    .optional()
    .describe("Return only these fields"),
  richText: z
    .enum(["markdown"])
    .optional()
    .describe("Return rich text as Markdown rather than as stored"),
};

/** What a list is asked for beside its collection. */
const LIST_OPTIONS = {
  ...SHOWN,
  where: z
    .string()
    .min(1)
    .max(10_000)
    .optional()
    .describe(
      'A filter as JSON, as the REST API takes it: {"title":{"contains":"menu"}}'
    ),
  sort: z
    .string()
    .min(1)
    .max(1_000)
    .optional()
    .describe(
      "A field to sort by, or several with commas between; - before one sorts it descending"
    ),
  limit: z.number().int().min(1).max(PAGE_MOST).optional(),
  after: z
    .string()
    .refine(given => cursorRead(given) !== undefined, {
      message: "is not a cursor `nextly content list` gave",
    })
    .optional(),
  all: z.boolean().optional(),
};

const SLUG = z.string().min(1).max(200);

/** An entry's ID, which each collection makes. */
const ENTRY_ID = z.string().min(1).max(200);

export const LIST_INPUT = z
  .object({
    collection: SLUG.describe("The collection, by its slug"),
    ...LIST_OPTIONS,
  })
  .strict()
  .superRefine((input, issues) => {
    const cursor =
      input.after === undefined ? undefined : cursorRead(input.after);
    if (cursor === undefined || cursor.f === listFingerprint(input)) return;
    issues.addIssue({
      code: "custom",
      path: ["after"],
      message:
        "belongs to a list of another collection, filter, order, status or language; give it with the options its page was listed with, or leave it out",
    });
  });

export type ListInput = z.infer<typeof LIST_INPUT>;

export const GET_INPUT = z
  .object({
    collection: SLUG.optional().describe("The collection, by its slug"),
    single: SLUG.optional().describe("The Single, by its slug"),
    id: ENTRY_ID.optional().describe("The entry's ID, for a collection"),
    ...SHOWN,
    draft: z
      .boolean()
      .optional()
      .describe(
        "Show the draft that waits to be published, where there is one"
      ),
  })
  .strict()
  .superRefine((input, issues) => {
    if (input.draft === true && input.status !== undefined) {
      issues.addIssue({
        code: "custom",
        path: ["status"],
        message:
          "can't be given with draft, which shows the waiting draft, or the entry as it is saved where none is waiting; leave one of the two out",
      });
    }
    // Which of the two is named, and that exactly one is, is judged with the permission.
    if (input.collection !== undefined && input.id === undefined) {
      issues.addIssue({
        code: "custom",
        path: ["id"],
        message: "is needed to read an entry of a collection",
      });
    }
    if (input.collection === undefined && input.id !== undefined) {
      issues.addIssue({
        code: "custom",
        path: ["id"],
        message:
          "names an entry of a collection; give the collection too, and no ID for a Single",
      });
    }
  });

export type GetInput = z.infer<typeof GET_INPUT>;

export const DESCRIBE_INPUT = z
  .object({
    collection: SLUG.optional().describe("The collection, by its slug"),
    single: SLUG.optional().describe("The Single, by its slug"),
    field: z
      .string()
      .min(1)
      .max(500)
      .optional()
      .describe("What is inside one field, by its path, such as seo"),
  })
  .strict();

export type DescribeInput = z.infer<typeof DESCRIBE_INPUT>;

/** What a description leaves out to keep to its size, in the order it does. */
export const SHORTENINGS = [
  "help",
  "more choices",
  "labels",
  "names inside",
  "choices",
  "marks",
] as const;

/** One field as a description shows it; a mark that isn't so is left out. */
const DESCRIBED_FIELD = z.object({
  name: z.string(),
  type: z.string(),
  label: z.string().optional(),
  help: z.string().optional().describe("Its help text in the admin"),
  required: z.literal(true).optional(),
  many: z.literal(true).optional().describe("It holds a list"),
  markdown: z.literal(true).optional().describe("Rich text, as Markdown"),
  translated: z
    .literal(true)
    .optional()
    .describe("It has a value for each language"),
  filter: z.literal(true).optional().describe("where may name it"),
  sort: z.literal(true).optional().describe("sort may name it"),
  choices: z
    .array(z.object({ value: z.string(), label: z.string().optional() }))
    .optional(),
  moreChoices: z
    .number()
    .optional()
    .describe("How many choices are not shown; ask for this field for all"),
  linksTo: z
    .array(z.string())
    .optional()
    .describe("The collections it links to"),
  holds: z
    .array(z.string())
    .optional()
    .describe("The fields inside it; ask for this field to see them"),
  accepts: z
    .array(z.string())
    .optional()
    .describe("The field groups an item may be; ask for one as field.group"),
});

export type DescribedOutputField = z.infer<typeof DESCRIBED_FIELD>;

export const DESCRIBE_OUTPUT = z.object({
  kind: z.enum(["collection", "single"]),
  slug: z.string(),
  label: z.string().optional(),
  publishes: z.boolean().describe("Its entries are draft or published"),
  keepsDrafts: z
    .boolean()
    .describe("A change of a published entry stays a draft until published"),
  languages: z.array(z.string()).describe("Its languages, the main one first"),
  system: z
    .array(z.string())
    .describe("What every entry has beside its fields"),
  field: z.string().optional(),
  fields: z.array(DESCRIBED_FIELD),
  shortened: z
    .array(z.enum(SHORTENINGS))
    .optional()
    .describe("What was left out for size; ask for one field to see it"),
  note: z.string(),
});

export type DescribeOutput = z.infer<typeof DESCRIBE_OUTPUT>;

/**
 * An entry or a Single's document: each field by its name, as the person may read it. Beside them
 * `_draft` and `_note` say where a draft is waiting that the person could read, and `_rev` is then
 * left out.
 */
export const CONTENT_ITEM = z.record(z.string(), z.unknown());

/** @experimental */
export type ContentItem = z.infer<typeof CONTENT_ITEM>;

export const LIST_OUTPUT = z.object({
  items: z.array(CONTENT_ITEM),
  meta: LIST_PAGE_META,
  _note: z
    .string()
    .optional()
    .describe("What to know of the entries that have a draft waiting"),
});

export type ListOutput = z.infer<typeof LIST_OUTPUT>;

// ============================================================
// Writes
// ============================================================

/** The most characters one input may have, as JSON. */
const INPUT_MOST = 1_000_000;

/** One rich text's change; that it is whole or in parts, never both, is judged with the fields. */
const RICH_TEXT_CHANGE = z
  .object({
    markdown: z.string().optional().describe("The whole new text"),
    edits: z
      .array(
        z
          .object({
            find: z
              .string()
              .describe("Markdown that stands in the text exactly once"),
            replace: z.string(),
          })
          .strict()
      )
      .max(100)
      .optional()
      .describe("Parts to change instead, in this order, all or none"),
    removeBlocks: z
      .array(z.number().int().min(1))
      .max(1_000)
      .optional()
      .describe(
        "The numbers of blocks to take out, as the text's Markdown gives them"
      ),
  })
  .strict();

const LOCALE = z
  .string()
  .min(1)
  .max(35)
  .optional()
  .describe("One language, by its code");

/** Refuses an input over the bound, which no entry's content comes near. */
const withinMost = (
  input: object,
  issues: { addIssue(issue: { code: "custom"; message: string }): void }
): void => {
  if (JSON.stringify(input).length <= INPUT_MOST) return;
  issues.addIssue({
    code: "custom",
    message: `is larger than ${INPUT_MOST.toLocaleString("en-US")} characters; save a part of it first`,
  });
};

export const CREATE_INPUT = z
  .object({
    collection: SLUG.describe("The collection, by its slug"),
    fields: z
      .record(z.string(), z.unknown())
      .describe(
        "The values, by field name; rich text as Markdown. content.describe says what each takes"
      ),
    locale: LOCALE,
  })
  .strict()
  .superRefine(withinMost);

export type CreateInput = z.infer<typeof CREATE_INPUT>;

export const UPDATE_INPUT = z
  .object({
    collection: SLUG.optional().describe("The collection, by its slug"),
    single: SLUG.optional().describe("The Single, by its slug"),
    id: ENTRY_ID.optional().describe("The entry's ID, for a collection"),
    rev: z
      .string()
      .min(1)
      .max(500)
      .optional()
      .describe(
        "The _rev of the read with draft this change is made from; new for a Single nobody has opened"
      ),
    fields: z
      .record(z.string(), z.unknown())
      .optional()
      .describe(
        "What changes, by field name: a group as its changed parts, a list as all its rows, one it has as its id and the changed parts; rich text as Markdown"
      ),
    richText: z
      .record(z.string(), RICH_TEXT_CHANGE)
      .optional()
      .describe(
        "Rich texts not among fields, by path, such as body or rows[0].text: whole, or in parts"
      ),
    replaceForGood: z
      .boolean()
      .optional()
      .describe(
        "Go on though nothing or little would be left of a text that no version keeps and that couldn't be had back; the run then counts as one that removes data for good"
      ),
    removeRows: z
      .array(z.string().min(1).max(200))
      .max(1_000)
      .optional()
      .describe(
        "The ids of rows to remove: a list left without one is refused"
      ),
    locale: LOCALE,
  })
  .strict()
  .superRefine((input, issues) => {
    withinMost(input, issues);
    if (input.collection !== undefined && input.id === undefined) {
      issues.addIssue({
        code: "custom",
        path: ["id"],
        message: "is needed to change an entry of a collection",
      });
    }
    if (input.collection === undefined && input.id !== undefined) {
      issues.addIssue({
        code: "custom",
        path: ["id"],
        message:
          "names an entry of a collection; give the collection too, and no ID for a Single",
      });
    }
    if (input.fields === undefined && input.richText === undefined) {
      issues.addIssue({
        code: "custom",
        path: ["fields"],
        message: "or richText is needed: neither says what to change",
      });
    }
  });

export type UpdateInput = z.infer<typeof UPDATE_INPUT>;

/** What a save answers. Every name in it is of a field the person may read. */
export const SAVED_OUTPUT = z.object({
  collection: z.string().optional(),
  single: z.string().optional(),
  id: z
    .string()
    .optional()
    .describe("Left out on a dry run of a new entry, which has none yet"),
  locale: z.string().optional(),
  saved: z
    .enum(["draft", "nothing", "not yet"])
    .describe(
      "nothing where the entry says all of it already; not yet on a dry run"
    ),
  _rev: z
    .string()
    .optional()
    .describe("The revision to make the next change from, as rev"),
  goesLiveAt: z
    .string()
    .optional()
    .describe(
      "When a planned release publishes this draft, where one that holds it is planned already"
    ),
  changed: z.array(z.string()).describe("The fields that are different now"),
  missing: z
    .array(z.string())
    .describe(
      "Paths of the required values still empty (`seo.title`, `rows[0].word`), needed before publishing"
    ),
  lost: z
    .array(
      z.object({
        field: z.string(),
        formatting: z.string(),
        count: z.number(),
        words: z.string().optional(),
        line: z.number().optional(),
      })
    )
    .describe("Formatting Markdown can't say, that a rewritten text lost"),
  removed: z.array(
    z.object({
      field: z.string(),
      number: z.number(),
      kind: z.string(),
      words: z.string(),
    })
  ),
  forGood: z
    .array(z.string())
    .describe(
      "The texts, by path, that couldn't be had back; a run needs replaceForGood for them"
    ),
  adminPath: z.string().describe("Where the admin shows it, to publish it"),
});

export type SavedOutput = z.infer<typeof SAVED_OUTPUT>;
