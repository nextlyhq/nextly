/**
 * What a stored rich text has that its Markdown does not say, in words a
 * person reads: a look that a change could not keep is named with these.
 *
 * @module domains/rich-text/looks
 */

import type { RichTextNode } from "@nextlyhq/blocks-engine";
import { isFollowedLink, isPlainRecord } from "@nextlyhq/blocks-engine/format";

import { isUrlSafe } from "../../shared/lib/rich-text-address";
import { TEXT_FORMAT } from "../../shared/lib/rich-text-markdown-inline";

/** A look that was in the stored text and is not in the new one. */
export interface FormattingLoss {
  readonly formatting: string;
  /** In how many places. */
  readonly count: number;
  /**
   * Where the words that had it are still in the text: those words, cut short when they are many,
   * and the line of the new Markdown they stand on. Left out where the words went too.
   */
  readonly words?: string;
  readonly line?: number;
}

/** One look: its name, and the setting itself, so that two of one name can be told apart. */
export interface Look {
  readonly formatting: string;
  readonly setting: string;
}

/** What one change loses, as its parts are carried over. */
export class LossCount {
  readonly #lost: { node: unknown; formatting: string; places: number }[] = [];
  readonly #found = new Set<unknown>();
  /** Paragraphs whose alignment the new Markdown says, as a table's column can. */
  readonly saidAlignment = new Set<unknown>();

  /** Looks of a stored node that has nothing to give them to. */
  add(node: RichTextNode, looks: readonly Look[]): void {
    for (const formatting of new Set(looks.map(look => look.formatting))) {
      this.#lost.push({ node, formatting, places: 1 });
    }
  }

  /** Forgets what was lost of a stored node that has a place after all. */
  takeBack(node: RichTextNode): void {
    this.#found.add(node);
  }

  addPlaces(formatting: string, places: number): void {
    this.#lost.push({ node: undefined, formatting, places });
  }

  /** By name, in the order they were met, without those `isNamed` says are told of already. */
  list(
    isNamed: (node: unknown, formatting: string) => boolean
  ): FormattingLoss[] {
    const counts = new Map<string, number>();
    for (const { node, formatting, places } of this.#lost) {
      if (this.#found.has(node) || isNamed(node, formatting)) continue;
      counts.set(formatting, (counts.get(formatting) ?? 0) + places);
    }
    return [...counts].map(([formatting, count]) => ({ formatting, count }));
  }
}

const STYLES: Readonly<Record<string, string>> = {
  color: "text colour",
  "background-color": "background colour",
  "font-family": "font",
  "font-size": "text size",
};

/** Lowercase, uppercase and capitalize, which only change how a text shows. */
export const LETTER_CASE =
  TEXT_FORMAT.LOWERCASE | TEXT_FORMAT.UPPERCASE | TEXT_FORMAT.CAPITALIZE;

const look = (formatting: string, ...setting: unknown[]): Look => ({
  formatting,
  setting: JSON.stringify(setting),
});

/** The looks of one text. */
export function textLooks(node: RichTextNode): Look[] {
  const looks: Look[] = [];
  if (typeof node.style === "string") {
    for (const declaration of node.style.split(";")) {
      const [name = "", ...value] = declaration.split(":");
      const property = name.trim().toLowerCase();
      if (!property) continue;
      looks.push(
        look(STYLES[property] ?? "text style", property, value.join(":").trim())
      );
    }
  }
  const letterCase = Number(node.format ?? 0) & LETTER_CASE;
  if (letterCase) looks.push(look("letter case", letterCase));
  return [...looks, ...stateLooks(node)];
}

/** The settings a node carries beside its own fields. */
function stateLooks(node: RichTextNode): Look[] {
  if (!isPlainRecord(node.$)) return [];
  return Object.entries(node.$).map(([key, value]) =>
    look(key === "wordStyle" ? "word style" : "other settings", key, value)
  );
}

const isSet = (value: unknown): boolean =>
  value !== undefined && value !== null && value !== "" && value !== 0;

/** The look `formatting` where any of the settings that make it is set. */
const lookIfSet = (formatting: string, ...settings: unknown[]): Look[] =>
  settings.some(isSet) ? [look(formatting, ...settings)] : [];

function linkLooks(node: RichTextNode): Look[] {
  return isFollowedLink(node) && !isUrlSafe(node.url)
    ? [look("link address", node.url)]
    : lookIfSet("link target", node.target, node.rel);
}

/** The looks each kind has of its own; any other has those of a block of words. */
const OWN_LOOKS: Readonly<Record<string, (node: RichTextNode) => Look[]>> = {
  image: ({ width, height }) => lookIfSet("image size", width, height),
  link: linkLooks,
  autolink: linkLooks,
  table: ({ colWidths }) => lookIfSet("column widths", colWidths),
  tablerow: ({ height }) => lookIfSet("row height", height),
  tablecell: ({ backgroundColor, headerState }) => [
    ...lookIfSet("cell colour", backgroundColor),
    ...(Number(headerState ?? 0) & 2 ? [look("header column")] : []),
  ],
};

const wordBlockLooks = ({ type, format, indent }: RichTextNode): Look[] => [
  ...lookIfSet("alignment", format),
  ...(type === "listitem" ? [] : lookIfSet("indent", indent)),
];

/** The looks of a block, an image or a link itself, without its content. */
export function blockLooks(node: RichTextNode): Look[] {
  const own = Object.hasOwn(OWN_LOOKS, node.type)
    ? OWN_LOOKS[node.type]
    : undefined;
  return [...stateLooks(node), ...(own ?? wordBlockLooks)(node)];
}

/** The looks of any node, without its content. */
export function nodeLooks(node: RichTextNode): Look[] {
  return typeof node.text === "string" ? textLooks(node) : blockLooks(node);
}
