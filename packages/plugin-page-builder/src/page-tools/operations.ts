/**
 * The operations a coding tool on a person's own machine builds pages with, as `nextly mcp` serves
 * them there and through a saved site, each a command too: what a page is built from, how each block
 * is written, a page, what the site offers its pages, a check of a change, and the change of a draft.
 *
 * They are for coding tools alone (`codingTools`), and run on no door apps from outside come by.
 * Each acts as the person it runs for, on the plugin's own pages.
 *
 * Only the declarations are here: what each does is loaded when it first runs, so a site that is
 * never asked loads none of it.
 *
 * @module page-tools/operations
 */
import {
  defineOperation,
  type OperationDefinition,
} from "@nextlyhq/plugin-sdk";

import { PAGES_SLUG } from "../collections/pages";
import type { Definition } from "../plugin-definition/state";

import {
  CHECK_PAGE_INPUT,
  CHECK_PAGE_OUTPUT,
  UPDATE_PAGE_INPUT,
  UPDATE_PAGE_OUTPUT,
} from "./change-shapes";
import { PAGE_OPERATIONS } from "./names";
import {
  DESCRIBE_BLOCKS_INPUT,
  DESCRIBE_BLOCKS_OUTPUT,
  GET_PAGE_INPUT,
  LIST_BLOCKS_INPUT,
  LIST_BLOCKS_OUTPUT,
  PAGE_OUTPUT,
  SITE_CONTEXT_INPUT,
  SITE_CONTEXT_OUTPUT,
} from "./reading-shapes";

/** What only looks. */
const READS: OperationDefinition["effects"] = {
  destroys: false,
  idempotent: true,
  outside: false,
  spendsAi: false,
};

/**
 * A save writes over what the draft said, and sends the page's event, which webhooks subscribed to
 * it receive. Nothing visitors see is changed.
 */
const SAVES_A_DRAFT: OperationDefinition["effects"] = {
  destroys: true,
  idempotent: false,
  outside: true,
  spendsAi: false,
};

/** Reading the pages, under the name the site gave them, which core fills in. */
const READS_PAGES = {
  kind: "permission",
  name: `read-${PAGES_SLUG}`,
} as const;

/** What every one of them that only reads declares alike. */
const READING = {
  version: 1,
  aliases: [],
  level: "read",
  showsSiteData: true,
  effects: READS,
  doors: ["local", "site"],
  codingTools: true,
  permission: READS_PAGES,
  dryRun: false,
  long: false,
  exitCodes: [],
  stability: "experimental",
} as const;

/** Changing them, asked for a check of a change too: it says what the person could save. */
const CHANGES_PAGES = {
  kind: "permission",
  name: `update-${PAGES_SLUG}`,
} as const;

const AN_ID = "0193c2b4-7c1e-7a10-9d3f-2b8c4e6a1f20";

/** The operations, over the page builder `def` is of. */
export function pageOperations(def: Definition): OperationDefinition[] {
  const listBlocks = defineOperation({
    ...READING,
    ...PAGE_OPERATIONS.listBlocks,
    summary: "List the blocks and patterns pages are built from",
    description:
      "Lists what a page can be built from: the site's blocks, by type, then its published patterns, which are saved sections, by ID. search looks in the names, and for blocks in the descriptions; kind takes one of the two alone. Says for each block which slots it takes other blocks in, and where it may sit if not everywhere. Reads only, as you: patterns you may not read are left out, and said to be. Call page-builder.describe-blocks for how a block is written.",
    input: LIST_BLOCKS_INPUT,
    output: LIST_BLOCKS_OUTPUT,
    examples: [
      { summary: "What there is to build with", input: {} },
      {
        summary: "Patterns with prices",
        input: { kind: "pattern", search: "pricing" },
      },
    ],
    run: async (context, input) => {
      const { listBlocks: list } = await import("./list-blocks");
      return list(context, def, input);
    },
  });

  const describeBlocks = defineOperation({
    ...READING,
    ...PAGE_OPERATIONS.describeBlocks,
    // Of the blocks' code, not of what the site holds.
    showsSiteData: false,
    summary: "Show how blocks are written: their settings and slots",
    description:
      "Says how each of the blocks named is written: what its props take, with the choices, limits and defaults; the slots it takes other blocks in, and which; and an example. Several at once. A name no block of this site has is answered as unknown. Reads only, and shows no content. Call page-builder.list-blocks for the names.",
    input: DESCRIBE_BLOCKS_INPUT,
    output: DESCRIBE_BLOCKS_OUTPUT,
    examples: [
      {
        summary: "Two blocks",
        input: { names: ["core/heading", "core/button"] },
      },
    ],
    run: async (_context, input) => {
      const { describeBlocks: describe } = await import("./describe-blocks");
      return describe(def, input);
    },
  });

  const getPage = defineOperation({
    ...READING,
    ...PAGE_OPERATIONS.getPage,
    summary: "Show a page's blocks",
    description:
      "Reads one page of the Page Builder by its ID: its blocks, in order and each with those inside it, and the revision a change is made from. The draft that waits to be published is shown where you may see it. A page too large for one answer says in leftOut where it goes on: ask again with from; cut names what of a block was too long to show. perLanguage names the fields with a value for each language. Custom CSS and the page's own code are not shown, only where there is any. A page that doesn't exist and one you may not read are answered alike. Reads only, as you. Call content.list on the pages collection to find an ID.",
    input: GET_PAGE_INPUT,
    output: PAGE_OUTPUT,
    content: "read",
    examples: [{ summary: "One page", input: { id: AN_ID } }],
    run: async (context, input) => {
      const { getPage: get } = await import("./get-page");
      return get(context, def, input);
    },
  });

  const siteContext = defineOperation({
    ...READING,
    ...PAGE_OPERATIONS.siteContext,
    summary:
      "Show the design, languages, collections and Layouts pages can use",
    description:
      "Says what the site offers its pages: design tokens and shared styles, by the IDs a block names them by; screen sizes; languages, and the fields of a page kept in each; the collections a list can show; and the Layouts, with the one pages use unless they say. The design is the published one. Collections and Layouts are only those you may read. Reads only, and shows no entry.",
    input: SITE_CONTEXT_INPUT,
    output: SITE_CONTEXT_OUTPUT,
    examples: [
      { summary: "All of it", input: {} },
      { summary: "The design tokens alone", input: { part: "tokens" } },
    ],
    run: async (context, input) => {
      const { siteContext: read } = await import("./site-context");
      return read(context, def, input);
    },
  });

  const checkPage = defineOperation({
    ...READING,
    ...PAGE_OPERATIONS.checkPage,
    permission: CHANGES_PAGES,
    summary: "Check a page, or a change of one, without saving it",
    description:
      "Says everything that is wrong with a page before it is saved: each problem with the block it is about, its place and what is needed. Takes a whole page, or changes of single blocks by their IDs, for the page id names; a whole page without id is checked by itself. Errors stop a save; warnings, such as a value a setting doesn't take, don't. Saves nothing. As you: needs the update permission on the pages, and says what you could save. It doesn't say whether somebody has the page open or changed it since: the save does.",
    input: CHECK_PAGE_INPUT,
    output: CHECK_PAGE_OUTPUT,
    content: "read",
    examples: [
      {
        summary: "A new heading at the end of a page",
        input: {
          id: AN_ID,
          changes: [
            {
              kind: "insert",
              block: { type: "core/heading", props: { text: "Desserts" } },
            },
          ],
        },
      },
      {
        summary: "A whole page by itself",
        input: {
          page: {
            nodes: [{ type: "core/heading", props: { text: "Our menu" } }],
          },
        },
      },
    ],
    run: async (context, input) => {
      const { checkPage: check } = await import("./check-page");
      return check(context, def, input);
    },
  });

  const updatePage = defineOperation({
    ...PAGE_OPERATIONS.updatePage,
    version: 1,
    aliases: [],
    summary: "Change a page's draft",
    description:
      "Changes one page of the Page Builder as a draft: what is published stays as it is until a person publishes the change, which this never does, or a release that is planned already does; the answer's goesLiveAt says when. Read it with page-builder.get-page first, and give its _rev as rev. changes makes single changes, by the blocks' IDs: insert, insertPattern, update, move and remove; page takes the whole page instead, where a block left out is refused unless removeBlocks names it. Everything wrong is told at once, each with its block, and nothing is saved then. Refused where the page changed since rev, and where somebody has it open in the editor. Never changes custom CSS, the page's own code or a block's lock: what the page has stays, and a block with a lock or custom CSS keeps its type. locale is taken only where the pages' blocks are kept per language. A separate save that one of the site's own hooks makes, and a release that is already planned, are not held back by this. As you: needs the update permission on the pages.",
    input: UPDATE_PAGE_INPUT,
    output: UPDATE_PAGE_OUTPUT,
    level: "draft",
    effects: SAVES_A_DRAFT,
    doors: ["local", "site"],
    // For coding tools alone. Whether apps from outside may build pages is for a person to decide.
    codingTools: true,
    permission: CHANGES_PAGES,
    dryRun: true,
    long: false,
    content: "write",
    savesDraftsOnly: true,
    examples: [
      {
        summary: "A new heading, and other words in one there is",
        input: {
          id: AN_ID,
          rev: "7.en:3",
          changes: [
            {
              kind: "insert",
              block: { type: "core/heading", props: { text: "Desserts" } },
            },
            {
              kind: "update",
              id: "b1f0c2d4",
              props: { text: "Our summer menu" },
            },
          ],
        },
      },
    ],
    exitCodes: [
      {
        code: 2,
        meaning:
          "the revision is out of date, somebody is editing the page, or the change would go live",
      },
    ],
    stability: "experimental",
    plan: async (context, input) => {
      const { planPageUpdate } = await import("./update-page");
      return planPageUpdate(context, def, input);
    },
    run: async (context, input) => {
      const { updatePage: update } = await import("./update-page");
      return update(context, def, input);
    },
  });

  return [
    listBlocks,
    describeBlocks,
    getPage,
    checkPage,
    updatePage,
    siteContext,
  ];
}
