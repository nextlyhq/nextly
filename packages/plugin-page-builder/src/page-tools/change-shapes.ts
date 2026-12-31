/**
 * What the two operations that change a page for a coding tool are given and answer: a whole page or
 * changes of single blocks, named by their IDs, and everything that is wrong with them.
 *
 * @module page-tools/change-shapes
 */
import { z } from "nextly/zod";

import { ID, LOCALE, type Named } from "./reading-shapes";

/** Where a block goes: in a slot of another block, or on the page itself. */
export interface PlaceInput {
  in?: string | undefined;
  slot?: string | undefined;
  index?: number | undefined;
}

const PLACE = z.strictObject({
  in: ID.optional().describe(
    "The ID of the block it goes in; the page itself unless given"
  ),
  slot: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe("Which of that block's slots; its only one unless given"),
  index: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("How many blocks come before it there; the end unless given"),
});

/** The parts of a block besides its props that a change can write, each as a whole. */
const BLOCK_PARTS = [
  "bindings",
  "styles",
  "classes",
  "visibility",
  "name",
  "cssId",
  "cssClasses",
  "attributes",
  "nosnippet",
] as const;

type BlockPart = (typeof BLOCK_PARTS)[number];

/** One change of a page's blocks. */
export type ChangeInput =
  | { kind: "insert"; block: Named; at?: PlaceInput | undefined }
  | { kind: "insertPattern"; pattern: string; at?: PlaceInput | undefined }
  | {
      kind: "update";
      id: string;
      props?: Named | undefined;
      removeProps?: string[] | undefined;
      set?: { [Name in BlockPart]?: unknown } | undefined;
      unset?: BlockPart[] | undefined;
    }
  | { kind: "move"; id: string; to: PlaceInput }
  | { kind: "remove"; id: string };

const NAMED_VALUES = z.record(z.string(), z.unknown());

const CHANGE: z.ZodType<ChangeInput> = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("insert"),
    block: NAMED_VALUES.describe(
      "The new block: type, props and the blocks in its slots. Its id and version are made where they are left out"
    ),
    at: PLACE.optional(),
  }),
  z.strictObject({
    kind: z.literal("insertPattern"),
    pattern: ID.describe("A pattern's ID: its blocks are copied in"),
    at: PLACE.optional(),
  }),
  z.strictObject({
    kind: z.literal("update"),
    id: ID,
    props: NAMED_VALUES.optional().describe(
      "The props that change, each as a whole; the others stay"
    ),
    removeProps: z.array(z.string().min(1).max(200)).max(100).optional(),
    set: z
      .strictObject(
        Object.fromEntries(
          BLOCK_PARTS.map(name => [name, z.unknown().optional()])
        ) as Record<BlockPart, z.ZodOptional<z.ZodUnknown>>
      )
      .optional()
      .describe("Other parts of the block, each as a whole"),
    unset: z
      .array(z.enum(BLOCK_PARTS))
      .optional()
      .describe("Other parts of the block to take away"),
  }),
  z.strictObject({ kind: z.literal("move"), id: ID, to: PLACE }),
  z.strictObject({ kind: z.literal("remove"), id: ID }),
]);

/** What a page is to be: the whole of it, or what changes. */
export interface ChangeAsked {
  page?: { nodes: Named[]; settings?: Named | undefined } | undefined;
  changes?: ChangeInput[] | undefined;
  removeBlocks?: string[] | undefined;
}

const ASKED = {
  page: z
    .strictObject({
      nodes: z
        .array(NAMED_VALUES)
        .describe(
          "Every block of the page, one it has by its id and with all its props; any other part of it that is left out stays, and null takes it away. One given another type starts anew"
        ),
      settings: NAMED_VALUES.optional().describe(
        "What the page states as a whole: a part given takes the place of the one it has, null takes it away, and one left out stays"
      ),
    })
    .optional()
    .describe("The whole page as it should be. Give this or changes"),
  changes: z
    .array(CHANGE)
    .min(1)
    .max(500)
    .optional()
    .describe("Changes of single blocks, made in this order"),
  removeBlocks: z
    .array(ID)
    .max(5_000)
    .optional()
    .describe(
      "With page: the ids of the blocks to remove; one left out of page without this is refused"
    ),
};

/** Refuses a call that says both what the page is and what changes, or neither. */
function oneOfTheTwo(
  { page, changes, removeBlocks }: ChangeAsked,
  issues: {
    addIssue(issue: { code: "custom"; path: string[]; message: string }): void;
  }
): void {
  if ((page === undefined) === (changes === undefined)) {
    issues.addIssue({
      code: "custom",
      path: ["changes"],
      message:
        page === undefined
          ? "or page is needed: neither says what the page should be"
          : "can't be given with page: give the whole page, or what changes",
    });
  }
  if (changes !== undefined && removeBlocks !== undefined) {
    issues.addIssue({
      code: "custom",
      path: ["removeBlocks"],
      message:
        "goes with page alone: among changes, a block is removed by a change of the kind remove",
    });
  }
}

// ============================================================
// What is wrong
// ============================================================

/** One thing wrong with a page, or worth knowing of it. */
export interface PageProblem {
  /** The block it is about; null for the page itself. */
  block: string | null;
  path: string;
  code: string;
  message: string;
  severity: "error" | "warning";
  suggestion?: string | undefined;
}

const PROBLEM = z.object({
  block: z
    .string()
    .nullable()
    .describe("The block it is about, by its ID; null for the page itself"),
  path: z
    .string()
    .describe("Where in what was given, such as blocks[a].props.text"),
  code: z.string(),
  message: z.string(),
  severity: z
    .enum(["error", "warning"])
    .describe("Nothing is saved while there is an error"),
  suggestion: z.string().optional(),
});

/** The most problems one answer tells. */
export const PROBLEMS_TOLD = 100;

// ============================================================
// validate_page
// ============================================================

export interface CheckPageInput extends ChangeAsked {
  id?: string | undefined;
  locale?: string | undefined;
}

export const CHECK_PAGE_INPUT: z.ZodType<CheckPageInput> = z
  .strictObject({
    id: ID.optional().describe(
      "The page it is for. Without it, page is checked by itself: not against what the site stores, nor what you may change"
    ),
    ...ASKED,
    locale: LOCALE,
  })
  .superRefine((input, issues) => {
    oneOfTheTwo(input, issues);
    if (input.id === undefined && input.changes !== undefined) {
      issues.addIssue({
        code: "custom",
        path: ["id"],
        message: "is needed with changes: they are made to a page there is",
      });
    }
  });

export interface CheckPageOutput {
  valid: boolean;
  problems: PageProblem[];
  more: number;
  blocks: number;
}

export const CHECK_PAGE_OUTPUT: z.ZodType<CheckPageOutput> = z.object({
  valid: z.boolean().describe("Whether it could be saved: no error was found"),
  problems: z.array(PROBLEM),
  more: z.number().describe("How many problems there are beside these"),
  blocks: z.number().describe("How many blocks the page would have"),
});

// ============================================================
// update_page
// ============================================================

export interface UpdatePageInput extends ChangeAsked {
  id: string;
  rev: string;
  locale?: string | undefined;
}

export const UPDATE_PAGE_INPUT: z.ZodType<UpdatePageInput> = z
  .strictObject({
    id: ID.describe("The page's ID"),
    rev: z
      .string()
      .min(1)
      .max(500)
      .describe("The _rev of the read this change is made from"),
    ...ASKED,
    locale: LOCALE,
  })
  .superRefine(oneOfTheTwo);

export interface UpdatePageOutput {
  id: string;
  locale?: string | undefined;
  saved: "draft" | "nothing" | "not yet";
  _rev?: string | undefined;
  goesLiveAt?: string | undefined;
  added: { id: string; type: string }[];
  warnings: PageProblem[];
  adminPath: string;
}

export const UPDATE_PAGE_OUTPUT: z.ZodType<UpdatePageOutput> = z.object({
  id: z.string(),
  locale: z.string().optional(),
  saved: z
    .enum(["draft", "nothing", "not yet"])
    .describe(
      "nothing where the page says all of it already; not yet on a dry run"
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
  added: z
    .array(z.object({ id: z.string(), type: z.string() }))
    .describe(
      "The new blocks, without those inside them, by the IDs they have"
    ),
  warnings: z
    .array(PROBLEM)
    .describe("What is worth a look and didn't stop the save"),
  adminPath: z
    .string()
    .describe("Where the admin opens the draft, after a sign-in"),
});
