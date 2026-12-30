/**
 * The names of the operations a coding tool builds pages with: their IDs, the words of their
 * commands and their tool names. In a module of its own that imports nothing, so naming one loads
 * none of the code that runs it.
 *
 * @module page-tools/names
 */

/** Each operation's ID, command and tool name. */
export const PAGE_OPERATIONS = {
  listBlocks: {
    id: "page-builder.list-blocks",
    command: ["page-builder", "blocks", "list"],
    toolName: "list_blocks",
  },
  describeBlocks: {
    id: "page-builder.describe-blocks",
    command: ["page-builder", "blocks", "describe"],
    toolName: "get_block_schema",
  },
  getPage: {
    id: "page-builder.get-page",
    command: ["page-builder", "pages", "get"],
    toolName: "get_page",
  },
  checkPage: {
    id: "page-builder.check-page",
    command: ["page-builder", "pages", "check"],
    toolName: "validate_page",
  },
  updatePage: {
    id: "page-builder.update-page",
    command: ["page-builder", "pages", "update"],
    toolName: "update_page",
  },
  siteContext: {
    id: "page-builder.context",
    command: ["page-builder", "info"],
    toolName: "get_site_context",
  },
} as const;
