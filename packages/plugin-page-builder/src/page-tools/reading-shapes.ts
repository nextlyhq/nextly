/**
 * What the operations that read for a coding tool are given and answer: the blocks and saved
 * sections there are, how each block is written, a page, and what the site offers a page.
 *
 * @module page-tools/reading-shapes
 */
import { z } from "nextly/zod";

/** A page's ID, or a block's. */
export const ID: z.ZodString = z.string().min(1).max(200);

/** The language asked for, where one is. */
export const LOCALE: z.ZodOptional<z.ZodString> = z
  .string()
  .min(1)
  .max(35)
  .optional()
  .describe(
    "One language, by its code; only where a page's blocks are kept per language"
  );

/** The most items one page of a list holds, and how many it holds unless told. */
const PAGE_MOST = 100;
export const PAGE_DEFAULT = 20;

/** Named values whose names a block or the site decides. */
export type Named = Record<string, unknown>;

const NAMED_VALUES = z.record(z.string(), z.unknown());

// ============================================================
// list_blocks
// ============================================================

/** The two kinds of thing a page is built from. */
const LISTED_KINDS = ["block", "pattern"] as const;

export type ListedKind = (typeof LISTED_KINDS)[number];

export interface ListBlocksInput {
  kind?: ListedKind | undefined;
  search?: string | undefined;
  limit?: number | undefined;
  after?: string | undefined;
}

export const LIST_BLOCKS_INPUT: z.ZodType<ListBlocksInput> = z.strictObject({
  kind: z
    .enum(LISTED_KINDS)
    .optional()
    .describe("Only blocks, or only patterns; both unless given"),
  search: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .optional()
    .describe("Words in the name or, for a block, its description"),
  limit: z.number().int().min(1).max(PAGE_MOST).optional(),
  after: z.string().min(1).max(500).optional(),
});

/** One block, by its type, or one pattern, by its ID. */
export interface ListedThing {
  kind: ListedKind;
  name: string;
  label: string;
  description?: string | undefined;
  category?: string | undefined;
  holds?: string[] | undefined;
  onlyIn?: string[] | undefined;
}

export interface ListBlocksOutput {
  items: ListedThing[];
  note?: string | undefined;
  meta: {
    limit: number;
    next: string | null;
    total: number | null;
    truncated: boolean;
  };
}

export const LIST_BLOCKS_OUTPUT: z.ZodType<ListBlocksOutput> = z.object({
  items: z.array(
    z.object({
      kind: z.enum(LISTED_KINDS),
      name: z
        .string()
        .describe("A block's type, such as core/heading, or a pattern's ID"),
      label: z.string(),
      description: z.string().optional(),
      category: z.string().optional(),
      holds: z
        .array(z.string())
        .optional()
        .describe("The slots a block takes other blocks in"),
      onlyIn: z
        .array(z.string())
        .optional()
        .describe("The only blocks this one may sit in"),
    })
  ),
  note: z.string().optional(),
  meta: z.object({
    limit: z.number(),
    next: z.string().nullable(),
    total: z.number().nullable(),
    truncated: z.boolean(),
  }),
});

// ============================================================
// get_block_schema
// ============================================================

export interface DescribeBlocksInput {
  names: string[];
}

export const DESCRIBE_BLOCKS_INPUT: z.ZodType<DescribeBlocksInput> =
  z.strictObject({
    names: z
      .array(z.string().min(1).max(200))
      .min(1)
      .max(20)
      .describe("The blocks' types, as the list names them"),
  });

/** How one block is written. */
export interface DescribedBlock {
  name: string;
  label: string;
  description: string;
  version: number;
  settings: Named;
  slots: Named;
  onlyIn?: string[] | undefined;
  supports?: Named | undefined;
  example: Named;
}

export interface DescribeBlocksOutput {
  blocks: DescribedBlock[];
  unknown: string[];
  leftOut: string[];
}

export const DESCRIBE_BLOCKS_OUTPUT: z.ZodType<DescribeBlocksOutput> = z.object(
  {
    blocks: z.array(
      z.object({
        name: z.string(),
        label: z.string(),
        description: z.string(),
        version: z
          .number()
          .describe("Filled in where a block is sent without it"),
        settings: NAMED_VALUES.describe(
          "What props takes, by name: its type, label, choices, limits and default"
        ),
        slots: NAMED_VALUES.describe(
          "The slots it takes other blocks in, by name: which blocks, which it starts with, and whether they are fixed"
        ),
        onlyIn: z.array(z.string()).optional(),
        supports: NAMED_VALUES.optional().describe(
          "The kinds of style it takes"
        ),
        example: NAMED_VALUES.describe("Props that make a whole one"),
      })
    ),
    unknown: z
      .array(z.string())
      .describe("The names given that no block of this site has"),
    leftOut: z
      .array(z.string())
      .describe(
        "Blocks there was no room for in this answer: ask for them next"
      ),
  }
);

// ============================================================
// get_page
// ============================================================

/** Which of a page's fields are kept per language, as a page and the site's languages are told with. */
const PER_LANGUAGE = z
  .array(z.string())
  .describe(
    "The fields of a page with a value of their own in each language; content is its blocks. Any other is the same in all of them, and where content is, locale is not taken"
  );

export interface GetPageInput {
  id: string;
  from?: string | undefined;
  locale?: string | undefined;
}

export const GET_PAGE_INPUT: z.ZodType<GetPageInput> = z.strictObject({
  id: ID.describe("The page's ID"),
  from: ID.optional().describe(
    "A block's ID: shows that block, what is in it and the blocks after it, for the rest of a page too large for one answer"
  ),
  locale: LOCALE,
});

export interface PageOutput {
  id: string;
  title?: string | undefined;
  slug?: string | undefined;
  status?: string | undefined;
  locale?: string | undefined;
  _rev?: string | undefined;
  blocks: number;
  nodes: Named[];
  settings?: Named | undefined;
  leftOut: {
    from: string;
    in: string | null;
    slot?: string | undefined;
    blocks: number;
  }[];
  cut: { block: string; at: string }[];
  customCss: string[];
  perLanguage: string[];
  pageCode: boolean;
  adminPath: string;
}

export const PAGE_OUTPUT: z.ZodType<PageOutput> = z.object({
  id: z.string(),
  title: z.string().optional(),
  slug: z.string().optional(),
  status: z.string().optional(),
  locale: z.string().optional(),
  _rev: z
    .string()
    .optional()
    .describe("The revision to make a change from, as rev"),
  blocks: z.number().describe("How many blocks the whole page has"),
  nodes: z
    .array(NAMED_VALUES)
    .describe("The page's blocks, each with those in its slots"),
  settings: NAMED_VALUES.optional().describe(
    "What the page states as a whole: its styles and its metadata"
  ),
  leftOut: z
    .array(
      z.object({
        from: z.string().describe("Ask again with this as from"),
        in: z
          .string()
          .nullable()
          .describe("The block they are in; null for the page itself"),
        slot: z.string().optional(),
        blocks: z.number(),
      })
    )
    .describe("The blocks not shown here; none means that all of it is here"),
  cut: z
    .array(z.object({ block: z.string(), at: z.string() }))
    .describe(
      "What was too long to show whole, by its block (page for the page itself) and place: a text, shown by its start, or a part that isn't shown"
    ),
  customCss: z
    .array(z.string())
    .describe(
      "What of this part has custom CSS, which is not shown and stays as it is: blocks by ID, page for the page itself"
    ),
  perLanguage: PER_LANGUAGE,
  pageCode: z
    .boolean()
    .describe("Whether the page has code of its own, which is not shown"),
  adminPath: z.string(),
});

// ============================================================
// get_site_context
// ============================================================

/** The parts of what a site offers its pages. */
const CONTEXT_PARTS = [
  "tokens",
  "styles",
  "breakpoints",
  "languages",
  "collections",
  "layouts",
] as const;

export type ContextPart = (typeof CONTEXT_PARTS)[number];

export interface SiteContextInput {
  part?: ContextPart | undefined;
  after?: string | undefined;
}

export const SITE_CONTEXT_INPUT: z.ZodType<SiteContextInput> = z.strictObject({
  part: z
    .enum(CONTEXT_PARTS)
    .optional()
    .describe("One part alone, more of it at once; every part unless given"),
  after: ID.optional().describe(
    "With part: the ID of the last item you have, for those after it"
  ),
});

/** One part's items, and whether more follow. */
export interface Part<Item> {
  items: Item[];
  more: boolean;
  note?: string | undefined;
}

export interface TokenItem {
  id: string;
  name: string;
  kind: string;
  values: Named;
}

export interface StyleItem {
  id: string;
  name: string;
  block?: string | undefined;
}

export interface BreakpointItem {
  id: string;
  name: string;
  of: "viewport" | "container";
  maxWidth?: number | undefined;
}

export interface LanguageItem {
  id: string;
  isDefault: boolean;
}

/** The site's languages, and which fields of a page are kept in each. */
export interface LanguagePart extends Part<LanguageItem> {
  perLanguage: string[];
}

export interface NamedItem {
  id: string;
  name: string;
}

export interface LayoutItem extends NamedItem {
  isDefault: boolean;
}

export interface SiteContextOutput {
  tokens?: Part<TokenItem> | undefined;
  styles?: Part<StyleItem> | undefined;
  breakpoints?: Part<BreakpointItem> | undefined;
  languages?: LanguagePart | undefined;
  collections?: Part<NamedItem> | undefined;
  layouts?: Part<LayoutItem> | undefined;
}

const wholePartOf = <T extends z.ZodType>(item: T) =>
  z.object({
    items: z.array(item),
    more: z
      .boolean()
      .describe("More follow: ask for this part with after, the last item"),
    note: z.string().optional(),
  });

const partOf = <T extends z.ZodType>(item: T) => wholePartOf(item).optional();

const NAMED_ITEM = z.object({ id: z.string(), name: z.string() });

export const SITE_CONTEXT_OUTPUT: z.ZodType<SiteContextOutput> = z.object({
  tokens: partOf(NAMED_ITEM.extend({ kind: z.string(), values: NAMED_VALUES })),
  styles: partOf(
    NAMED_ITEM.extend({
      block: z
        .string()
        .optional()
        .describe("The one block type this is a look of"),
    })
  ),
  breakpoints: partOf(
    NAMED_ITEM.extend({
      of: z.enum(["viewport", "container"]),
      maxWidth: z.number().optional(),
    })
  ),
  languages: wholePartOf(z.object({ id: z.string(), isDefault: z.boolean() }))
    .extend({ perLanguage: PER_LANGUAGE })
    .optional(),
  collections: partOf(NAMED_ITEM),
  layouts: partOf(NAMED_ITEM.extend({ isDefault: z.boolean() })),
});
