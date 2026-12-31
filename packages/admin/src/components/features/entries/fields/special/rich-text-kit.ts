/**
 * The rich-text editor's node set and theme, in one place.
 *
 * Lifted out of `RichTextInput` so the field editor and the page builder read
 * the SAME list. Two lists agree on the day they are written; the day one gains
 * a node is the day a document written in the builder renders as an unknown
 * block in the field editor, or the reverse — and neither side raises anything,
 * because an unregistered node is a rendering outcome rather than an error.
 *
 * ## Why this module is only ever reached by dynamic import
 *
 * Importing it statically pulls Lexical — and PrismJS behind it — into whatever
 * bundle does so. Measured on this package: the editor lands in a 630KB lazy
 * chunk against a 777KB main bundle, and `FieldRenderer` loads it with
 * `lazy(() => import(...))` for exactly that reason, plus SSR. A static
 * re-export from the package index would make that eager for every consumer,
 * including those who never open a rich-text field.
 *
 * @module components/features/entries/fields/special/rich-text-kit
 */
import { CodeNode, CodeHighlightNode } from "@lexical/code-core";
// The rule's node from `@lexical/extension`, not the React subclass in
// `@lexical/react/LexicalHorizontalRuleNode`, which Lexical deprecated in its
// favour. Same `horizontalrule` type and the same JSON, so stored documents
// read unchanged; it draws its `<hr>` from `createDOM`, and the field editor's
// `HorizontalRuleExtension` adds the click-to-select the React one gave it.
import { HorizontalRuleNode } from "@lexical/extension";
import { LinkNode, AutoLinkNode } from "@lexical/link";
import { ListNode, ListItemNode } from "@lexical/list";
import { HeadingNode, QuoteNode } from "@lexical/rich-text";
import { TableCellNode, TableNode, TableRowNode } from "@lexical/table";
import type { Klass, LexicalNode } from "lexical";

import { codeClass } from "@admin/lib/code-palette";

import { ButtonGroupNode } from "./ButtonGroupNode";
import { ButtonLinkNode } from "./ButtonLinkNode";
import {
  CollapsibleContainerNode,
  CollapsibleContentNode,
  CollapsibleTitleNode,
} from "./CollapsibleNode";
import { GalleryNode } from "./GalleryNode";
import { ImageNode } from "./ImageNode";
import { VideoNode } from "./VideoNode";

const editorTheme = {
  // Root element
  root: "focus:outline-none",

  // Text formatting
  text: {
    bold: "font-bold",
    italic: "italic",
    underline: "underline",
    strikethrough: "line-through",
    code: "bg-primary/5 px-1.5 py-0.5 rounded-md font-mono text-sm",
    // Its own token rather than a status one: a marker drawn over text is not
    // a warning, and it carries its own foreground so the text stays readable
    // when the page's own flips to white.
    highlight: "bg-highlight text-highlight-foreground",
    subscript: "align-sub text-xs",
    superscript: "align-super text-xs",
  },

  // Headings
  heading: {
    h1: "text-3xl font-bold mt-6 mb-4 first:mt-0",
    h2: "text-2xl font-bold mt-5 mb-3 first:mt-0",
    h3: "text-xl font-bold mt-4 mb-2 first:mt-0",
    h4: "text-lg font-semibold mt-4 mb-2 first:mt-0",
    h5: "text-base font-semibold mt-3 mb-1 first:mt-0",
    h6: "text-sm font-semibold mt-3 mb-1 first:mt-0",
  },

  // Paragraphs
  paragraph: "mb-2 last:mb-0",

  // Lists
  list: {
    ul: "list-disc ml-6 mb-2",
    ol: "list-decimal ml-6 mb-2",
    listitem: "mb-1",
    listitemChecked:
      "line-through text-muted-foreground list-none relative pl-6 before:content-['✓'] before:absolute before:left-0 before:text-success-text",
    listitemUnchecked:
      "list-none relative pl-6 before:content-['○'] before:absolute before:left-0",
    nested: {
      listitem: "list-none",
    },
  },

  // Blockquote
  quote: "border-l-4 border-border pl-4 italic text-muted-foreground mb-2",

  // Links
  link: "text-primary underline hover-unified cursor-pointer",

  // Code blocks. The tokenizer names what each token is; the construct table
  // decides what that is worth, so a colour is never chosen here and cannot
  // disagree with the CodeMirror surfaces that read the same table.
  code: "block bg-code-bg text-code-fg p-4 rounded-md font-mono text-sm mb-2 overflow-x-auto",
  codeHighlight: {
    atrule: codeClass("keyword"),
    attr: codeClass("function"),
    boolean: codeClass("number"),
    builtin: codeClass("function"),
    cdata: codeClass("comment"),
    char: codeClass("string"),
    class: codeClass("variable"),
    "class-name": codeClass("variable"),
    comment: `${codeClass("comment")} italic`,
    constant: codeClass("number"),
    deleted: codeClass("deleted"),
    doctype: codeClass("comment"),
    entity: codeClass("tag"),
    function: codeClass("function"),
    important: `${codeClass("tag")} font-bold`,
    inserted: codeClass("inserted"),
    keyword: codeClass("keyword"),
    namespace: codeClass("comment"),
    number: codeClass("number"),
    operator: codeClass("operator"),
    prolog: codeClass("comment"),
    property: codeClass("function"),
    punctuation: codeClass("punctuation"),
    regex: codeClass("string"),
    selector: codeClass("tag"),
    string: codeClass("string"),
    symbol: codeClass("number"),
    tag: codeClass("tag"),
    url: `${codeClass("function")} underline`,
    variable: codeClass("variable"),
  },

  // Tables
  table: "border-collapse w-full my-4",
  tableCell: "border border-border px-3 py-2 text-left align-top min-w-[75px]",
  tableCellHeader:
    "border border-border px-3 py-2 text-left font-bold bg-primary/5 align-top",
  tableRow: "",
  tableRowStriping: "even:bg-primary/5",
};

/**
 * Every node class an editor must register to read this site's rich text.
 *
 * Order is Lexical's own concern, not ours — it fills in static methods as it
 * walks the list — so this stays in the order the field editor has always used
 * rather than being sorted for tidiness.
 */
export const RICH_TEXT_NODES: ReadonlyArray<Klass<LexicalNode>> = [
  HeadingNode,
  QuoteNode,
  ListNode,
  ListItemNode,
  LinkNode,
  AutoLinkNode,
  CodeNode,
  CodeHighlightNode,
  HorizontalRuleNode,
  TableNode,
  TableCellNode,
  TableRowNode,
  ImageNode,
  VideoNode,
  ButtonLinkNode,
  ButtonGroupNode,
  GalleryNode,
  CollapsibleContainerNode,
  CollapsibleTitleNode,
  CollapsibleContentNode,
];

/** The class names an editor's output is styled with. */
export const RICH_TEXT_THEME: {
  // Root element
  root: string;
  // Text formatting
  text: {
    bold: string;
    italic: string;
    underline: string;
    strikethrough: string;
    code: string;
    // Its own token rather than a status one: a marker drawn over text is not
    // a warning, and it carries its own foreground so the text stays readable
    // when the page's own flips to white.
    highlight: string;
    subscript: string;
    superscript: string;
  };
  // Headings
  heading: {
    h1: string;
    h2: string;
    h3: string;
    h4: string;
    h5: string;
    h6: string;
  };
  // Paragraphs
  paragraph: string;
  // Lists
  list: {
    ul: string;
    ol: string;
    listitem: string;
    listitemChecked: string;
    listitemUnchecked: string;
    nested: {
      listitem: string;
    };
  };
  // Blockquote
  quote: string;
  // Links
  link: string;
  // Code blocks. The tokenizer names what each token is; the construct table
  // decides what that is worth, so a colour is never chosen here and cannot
  // disagree with the CodeMirror surfaces that read the same table.
  code: string;
  codeHighlight: {
    atrule: string;
    attr: string;
    boolean: string;
    builtin: string;
    cdata: string;
    char: string;
    class: string;
    "class-name": string;
    comment: string;
    constant: string;
    deleted: string;
    doctype: string;
    entity: string;
    function: string;
    important: string;
    inserted: string;
    keyword: string;
    namespace: string;
    number: string;
    operator: string;
    prolog: string;
    property: string;
    punctuation: string;
    regex: string;
    selector: string;
    string: string;
    symbol: string;
    tag: string;
    url: string;
    variable: string;
  };
  // Tables
  table: string;
  tableCell: string;
  tableCellHeader: string;
  tableRow: string;
  tableRowStriping: string;
} = editorTheme;

/**
 * The class a word format is drawn from where the admin's own stylesheet does
 * not reach: the page builder's canvas, an iframe holding the site's sheet
 * and none of the admin's, which draws these classes itself. Spelled here and
 * in the canvas's sheet (`canvas-frame-sheet.ts` in `@nextlyhq/builder`), and
 * held to each other by a browser test that draws both.
 */
function inlineFormatClass(format: string): string {
  return `nx-rich-text-${format}`;
}

/**
 * The theme the shared inline editor draws a passage with, while an author
 * edits it in place: on the page builder's canvas, and in the builder's own
 * fields beside it.
 *
 * Derived from {@link RICH_TEXT_THEME} rather than written out again, and
 * different in two ways, both so a passage looks the same while it is edited
 * on the canvas as on the published page:
 *
 * - A word format the editor draws on an element whose tag says another one
 *   carries a class of its own beside the admin's. Words bold and italic are
 *   ONE `<strong>` here, where the page draws `<strong><em>`, so their
 *   italic is the class alone; the canvas has no admin utilities to read it
 *   from. Bold has none: the editor always draws it as `<strong>`, as the
 *   page does, so a class would only add a weight the page does not have.
 * - Lists, their items and quotes carry no classes, so the page's own styles
 *   draw their bullets, numbers and quote line on the canvas, exactly as on
 *   the page, rather than an admin utility a site's sheet may also define
 *   with another meaning. The builder's own fields draw them in its sheet.
 *   An item holding a nested list keeps a class, as the page draws it with
 *   no marker of its own.
 */
export const RICH_TEXT_INLINE_THEME: typeof RICH_TEXT_THEME = {
  ...RICH_TEXT_THEME,
  text: {
    ...RICH_TEXT_THEME.text,
    bold: "",
    italic: `${RICH_TEXT_THEME.text.italic} ${inlineFormatClass("italic")}`,
    underline: `${RICH_TEXT_THEME.text.underline} ${inlineFormatClass("underline")}`,
    strikethrough: `${RICH_TEXT_THEME.text.strikethrough} ${inlineFormatClass("strikethrough")}`,
  },
  list: {
    ...RICH_TEXT_THEME.list,
    ul: "",
    ol: "",
    listitem: "",
    // The item holding a nested list draws no marker of its own, as the page
    // draws it; the class says so where the admin's utility does not reach.
    nested: {
      listitem: `${RICH_TEXT_THEME.list.nested.listitem} ${inlineFormatClass("nested-item")}`,
    },
  },
  quote: "",
};

/** What a host needs to build an editor that reads this site's rich text. */
export interface RichTextEditorKit {
  readonly nodes: ReadonlyArray<Klass<LexicalNode>>;
  readonly theme: typeof RICH_TEXT_THEME;
}

/** The kit, as one value. */
export function richTextEditorKit(): RichTextEditorKit {
  return { nodes: RICH_TEXT_NODES, theme: RICH_TEXT_THEME };
}
