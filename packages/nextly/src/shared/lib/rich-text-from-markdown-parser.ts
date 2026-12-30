/**
 * The Markdown parser, the one file of nextly that holds other people's code
 * for it.
 *
 * These packages are devDependencies, so the build puts them into the chunk
 * this module becomes, and a site installs none of them. That makes a fix in
 * one of them ours to release: a site can't take it by itself. Their versions
 * are exact, because `rich-text-from-markdown-parse.ts` bounds the parser from
 * inside, and their licences are published in `dist/THIRD-PARTY-NOTICES`.
 *
 * Only `rich-text-from-markdown-parse.ts` imports this, and only with
 * `import()`: a static import anywhere would load the parser with whatever
 * holds it.
 *
 * @module lib/rich-text-from-markdown-parser
 */
export { fromMarkdown } from "mdast-util-from-markdown";
export { gfmAutolinkLiteralFromMarkdown } from "mdast-util-gfm-autolink-literal";
export { gfmStrikethroughFromMarkdown } from "mdast-util-gfm-strikethrough";
export { gfmTableFromMarkdown } from "mdast-util-gfm-table";
export { gfmTaskListItemFromMarkdown } from "mdast-util-gfm-task-list-item";
export { gfmAutolinkLiteral } from "micromark-extension-gfm-autolink-literal";
export { gfmStrikethrough } from "micromark-extension-gfm-strikethrough";
export { gfmTable } from "micromark-extension-gfm-table";
export { gfmTaskListItem } from "micromark-extension-gfm-task-list-item";
