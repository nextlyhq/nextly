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
 * `_draft` and `_note` say where a draft is waiting, and `_rev` is there only with the words it is
 * the revision of.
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
