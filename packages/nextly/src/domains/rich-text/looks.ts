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
}

/** Counts lost looks by name. */
export class LossCount {
  readonly #counts = new Map<string, number>();

  add(looks: readonly string[], places = 1): void {
    for (const look of looks) {
      this.#counts.set(look, (this.#counts.get(look) ?? 0) + places);
    }
  }

  /** In the order they were met. */
  list(): FormattingLoss[] {
    return [...this.#counts].map(([formatting, count]) => ({
      formatting,
      count,
    }));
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

/** The looks of one text. */
export function textLooks(node: RichTextNode): string[] {
  const looks = new Set<string>();
  if (typeof node.style === "string") {
    for (const declaration of node.style.split(";")) {
      const property = declaration.split(":")[0]?.trim().toLowerCase();
      if (property) looks.add(STYLES[property] ?? "text style");
    }
  }
  if (Number(node.format ?? 0) & LETTER_CASE) looks.add("letter case");
  addState(node, looks);
  return [...looks];
}

/** The settings a node carries beside its own fields. */
function addState(node: RichTextNode, looks: Set<string>): void {
  if (!isPlainRecord(node.$)) return;
  for (const key of Object.keys(node.$)) {
    looks.add(key === "wordStyle" ? "word style" : "other settings");
  }
}

const isSet = (value: unknown): boolean =>
  value !== undefined && value !== null && value !== "" && value !== 0;

/** The looks of a block, an image or a link itself, without its content. */
export function blockLooks(node: RichTextNode): string[] {
  const looks = new Set<string>();
  addState(node, looks);
  switch (node.type) {
    case "image":
      if (isSet(node.width) || isSet(node.height)) looks.add("image size");
      break;
    case "link":
    case "autolink":
      if (isFollowedLink(node) && !isUrlSafe(node.url)) {
        looks.add("link address");
      } else if (isSet(node.target) || isSet(node.rel)) {
        looks.add("link target");
      }
      break;
    case "table":
      if (isSet(node.colWidths)) looks.add("column widths");
      break;
    case "tablerow":
      if (isSet(node.height)) looks.add("row height");
      break;
    case "tablecell":
      if (isSet(node.backgroundColor)) looks.add("cell colour");
      if (Number(node.headerState ?? 0) & 2) looks.add("header column");
      break;
    default:
      if (isSet(node.format)) looks.add("alignment");
      if (node.type !== "listitem" && isSet(node.indent)) looks.add("indent");
  }
  return [...looks];
}

/** The looks of any node, without its content. */
export function nodeLooks(node: RichTextNode): string[] {
  return typeof node.text === "string" ? textLooks(node) : blockLooks(node);
}
