/**
 * The link text check: a link or button with no words, or with only vague
 * ones ("click here", "read more"), a linked icon with no label, and a
 * linked Box, Card or Column that only its address would name.
 *
 * Screen reader users often list a page's links and buttons on their own, so
 * each one's words must say where it goes or what it does without the text
 * around it. A screen reader label stands in for a button's words, and words
 * bound to a field are the entry's to give. The vague-text list is English,
 * the language the builder edits.
 *
 * @module page-checks/link-text-check
 */
import {
  getBlock,
  oneParagraphLines,
  walkNodes,
  type BlockNode,
  type NamedClass,
} from "@nextlyhq/blocks-engine";
import { drawsStretchedLink, writtenLinkName } from "@nextlyhq/blocks-react";

import { LINK_NAME_WORDS } from "../glossary/editor-words";
import { iconChosen } from "../inspector/style-inspector/icon-chosen";

import type { PageCheck, PageCheckResult } from "./page-checks";
import { eachRichTextNode, richTextWords } from "./rich-text-parts";

/** Words that say nothing of where a link goes, compared as normalized. */
const VAGUE_WORDS: ReadonlySet<string> = new Set([
  "click here",
  "click",
  "here",
  "read more",
  "more",
  "learn more",
  "more info",
  "more information",
  "find out more",
  "details",
  "link",
  "this link",
  "this",
  "go",
  "continue",
]);

/** Words as compared: lower case, spaces collapsed, edge punctuation gone. */
function normalized(words: string): string {
  return words
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, "");
}

/** Whether the words only say "click here" or the like. */
function isVague(words: string): boolean {
  return VAGUE_WORDS.has(normalized(words));
}

/** A prop's text, trimmed; anything that is not text reads as none. */
function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Whether a stored address has somewhere to go, as a link is drawn. */
function goesSomewhere(address: unknown): boolean {
  return textOf(address) !== "";
}

/** Whether a prop is bound to a field. */
function bound(node: BlockNode, prop: string): boolean {
  return node.bindings?.[prop] !== undefined;
}

/** Whether a block links somewhere: an address, an entry, or a bound one. */
function links(node: BlockNode): boolean {
  const { href, entryCollection, entryId } = node.props;
  return (
    textOf(href) !== "" ||
    bound(node, "href") ||
    (textOf(entryCollection) !== "" && textOf(entryId) !== "")
  );
}

const WHY_EMPTY =
  "Screen readers announce it as just “link” or “button”, so people can’t tell what it does.";
const WHY_VAGUE =
  "People who list a page’s links hear only these words, out of context, so they can’t tell where it goes.";

/**
 * What an icon with nothing to read in its place says, for an Icon that links
 * and for a Button that shows only an icon: the two are the same problem, so
 * they read the same.
 */
const ICON_UNLABELLED = {
  what: "Icon button has no label",
  why: "Screen readers can’t read a picture of an icon, so people can’t tell what it does.",
  todo: "Say what it does in Screen reader label, like “Open the menu”.",
} as const;

/** A Button with no words, or only vague ones. */
function buttonFindings(
  node: BlockNode,
  classes: readonly NamedClass[] | undefined
): PageCheckResult[] {
  if (bound(node, "ariaLabel")) return [];
  // A Screen reader label is what screen readers say in place of the words,
  // so it is the one judged where it is set.
  const ariaLabel = textOf(node.props.ariaLabel);
  if (ariaLabel !== "") {
    return isVague(ariaLabel)
      ? [
          {
            nodeId: node.id,
            what: "Screen reader label doesn’t say where it goes",
            why: WHY_VAGUE,
            todo: "Say where it goes in Screen reader label, like “See pricing”.",
            fix: { tab: "content", id: "ariaLabel" },
          },
        ]
      : [];
  }
  if (bound(node, "label")) return [];
  const label = textOf(node.props.label);
  const fix = { tab: "content", id: "label" } as const;
  // A Button showing only an icon, chosen or bound to a field: the icon is
  // hidden from screen readers, so only a Screen reader label can name it,
  // and that is where it opens.
  if (label === "" && iconChosen(node, classes)) {
    return [
      {
        nodeId: node.id,
        ...ICON_UNLABELLED,
        fix: { tab: "content", id: "ariaLabel" },
      },
    ];
  }
  if (label === "") {
    return [
      {
        nodeId: node.id,
        what: "Button has no text",
        why: WHY_EMPTY,
        todo: "Write what the button does in Label.",
        fix,
      },
    ];
  }
  if (!isVague(label)) return [];
  return [
    {
      nodeId: node.id,
      what: "Button text doesn’t say where it goes",
      why: WHY_VAGUE,
      todo: "Say where it goes in Label, like “See pricing”, or add a Screen reader label.",
      fix,
    },
  ];
}

/** An Icon that links somewhere with no label to read in its place. */
function iconFindings(node: BlockNode): PageCheckResult[] {
  if (!links(node) || textOf(node.props.label) !== "" || bound(node, "label")) {
    return [];
  }
  return [
    {
      nodeId: node.id,
      ...ICON_UNLABELLED,
      fix: { tab: "content", id: "label" },
    },
  ];
}

/** A link's words judged: none, vague, or fine. */
function linkWordsFinding(
  node: BlockNode,
  words: string,
  part: string,
  fix?: PageCheckResult["fix"]
): PageCheckResult | undefined {
  const at = { nodeId: node.id, part, ...(fix === undefined ? {} : { fix }) };
  if (words.trim() === "") {
    return {
      ...at,
      what: "Link has no text",
      why: WHY_EMPTY,
      todo: "Give the link words that say where it goes.",
    };
  }
  if (!isVague(words)) return undefined;
  return {
    ...at,
    what: `Link text doesn’t say where it goes: “${words.trim()}”`,
    why: WHY_VAGUE,
    todo: "Use words that say where it goes, like “Read our pricing”.",
  };
}

/** The buttons a rich text button node draws: one, or each of a group's. */
function richButtons(part: {
  readonly type: string;
  readonly buttons?: unknown;
}): Record<string, unknown>[] {
  if (part.type === "button-link") return [part];
  if (part.type !== "button-group" || !Array.isArray(part.buttons)) return [];
  return part.buttons.filter(
    (entry): entry is Record<string, unknown> =>
      typeof entry === "object" && entry !== null
  );
}

/** A rich text button with only vague words; one with none isn't drawn. */
function richButtonFinding(
  node: BlockNode,
  button: Record<string, unknown>,
  part: string
): PageCheckResult | undefined {
  const words = textOf(button.text);
  // Drawn only with somewhere to go: one with none isn't on the page.
  if (!goesSomewhere(button.url) || words === "" || !isVague(words)) {
    return undefined;
  }
  return {
    nodeId: node.id,
    part,
    what: `Button text doesn’t say where it goes: “${words}”`,
    why: WHY_VAGUE,
    todo: "Use words that say where it goes, like “See pricing”.",
  };
}

/** A Heading that links, judged by its words; the links in rich text. */
function linkFindings(node: BlockNode): PageCheckResult[] {
  const found: PageCheckResult[] = [];
  // A heading's words are read without their formatting, whether stored as
  // plain text or with bold, italic and links on some of them.
  const linkedHeading = node.type === "core/heading" && links(node);
  if (linkedHeading && !bound(node, "text")) {
    const words = oneParagraphLines(node.props.text).trim();
    const finding = linkWordsFinding(node, words, "heading", {
      tab: "content",
      id: "text",
    });
    if (finding !== undefined) found.push(finding);
  }
  let index = 0;
  eachRichTextNode(node, part => {
    if (part.type === "link") {
      // A link with nowhere to go is drawn as its plain words, and so is a
      // word's link inside a heading that links as a whole.
      if (linkedHeading || !goesSomewhere(part.url)) return;
      const finding = linkWordsFinding(
        node,
        richTextWords(part),
        `link-${String(index)}`
      );
      index += 1;
      if (finding !== undefined) found.push(finding);
      return;
    }
    for (const button of richButtons(part)) {
      const finding = richButtonFinding(
        node,
        button,
        `button-${String(index)}`
      );
      index += 1;
      if (finding !== undefined) found.push(finding);
    }
  });
  return found;
}

/**
 * What a linked container is called in its finding ("box"), where it draws a
 * stretched link: asked of its definition as the page's compile asks it
 * (`drawsStretchedLink`), so the blocks checked are the ones the page draws
 * that way. `undefined` for any other block, or a container with no link it
 * would draw.
 */
function linkedContainerName(node: BlockNode): string | undefined {
  const definition = getBlock(node.type);
  if (!drawsStretchedLink(definition, node.props)) return undefined;
  return (definition?.editor?.label ?? "block").toLowerCase();
}

/**
 * A linked Box, Card or Column that neither a "Screen reader label" nor a
 * heading inside names: a screen reader would read its entry's title or its
 * address. Judged by the order the page names it by (`writtenLinkName`), so
 * the block listed is the one the page names by its address.
 */
function containerFindings(node: BlockNode, block: string): PageCheckResult[] {
  if (bound(node, "linkLabel")) return [];
  if (writtenLinkName(node, node.props.linkLabel) !== undefined) return [];
  return [
    {
      nodeId: node.id,
      what: `Linked ${block} has no link text`,
      why: "Screen readers can only name it by its address or the linked page’s title, so people may not tell what it is.",
      todo: LINK_NAME_WORDS.addLinkText,
      fix: { tab: "content", id: "linkLabel" },
    },
  ];
}

/** Every link and button on the page with no words, or only vague ones. */
export const LINK_TEXT_CHECK: PageCheck = {
  id: "link-text",
  group: "accessibility",
  run: page => {
    const found: PageCheckResult[] = [];
    walkNodes(page.drawn as BlockNode[], node => {
      if (node.type === "core/button") {
        found.push(...buttonFindings(node, page.classes));
      } else if (node.type === "core/icon") found.push(...iconFindings(node));
      else {
        const container = linkedContainerName(node);
        found.push(
          ...(container === undefined
            ? linkFindings(node)
            : containerFindings(node, container))
        );
      }
    });
    return found;
  },
};
