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

/** The fields of `content.list`'s input beside the collection, which a collection's own command takes. */
export const LIST_OPTIONS = {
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

/** The fields of `content.get`'s input beside what it reads, which a Single's own command takes. */
export const GET_OPTIONS = SHOWN;

/** The entry's ID as a collection's own `get` takes it, always given. */
export const GET_ENTRY_ID = ENTRY_ID.describe("The entry's ID");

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
    ...GET_OPTIONS,
  })
  .strict()
  .superRefine((input, issues) => {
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

/** An entry or a Single's document: each field by its name, as the person may read it. */
export const CONTENT_ITEM = z.record(z.string(), z.unknown());

/** @experimental */
export type ContentItem = z.infer<typeof CONTENT_ITEM>;

export const LIST_OUTPUT = z.object({
  items: z.array(CONTENT_ITEM),
  meta: LIST_PAGE_META,
});

export type ListOutput = z.infer<typeof LIST_OUTPUT>;
